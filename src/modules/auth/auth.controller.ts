import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import { AuthenticatedUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { logger } from '../../common/logger';
import { DatabaseService } from '../../database/database.service';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

const INDIAN_PHONE_REGEX = /^\+91[6-9]\d{9}$/;
const RESEND_COOLDOWN_MS = 30_000;
const MAX_VERIFY_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60_000;

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `+${digits.slice(0, 2)}${'X'.repeat(Math.max(digits.length - 6, 0))}${digits.slice(-4)}`;
}

class SendOtpDto {
  @Matches(INDIAN_PHONE_REGEX, {
    message: 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9',
  })
  phone!: string;
}

class VerifyOtpDto {
  @Matches(INDIAN_PHONE_REGEX, {
    message: 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9',
  })
  phone!: string;

  @Matches(/^\d{4,6}$/, { message: 'OTP must be 4 to 6 numeric digits' })
  token!: string;
}

class EmailLoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(6)
  password!: string;
}

class RefreshTokenDto {
  @IsString()
  refreshToken!: string;
}

class OAuthTokenDto {
  @IsString()
  provider!: 'google' | 'apple';

  @IsString()
  idToken!: string;

  @IsOptional()
  @IsString()
  nonce?: string;
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  // In-memory rate-limit/cooldown trackers (single-instance safe; Redis recommended for multi-instance prod)
  private readonly lastOtpSentAt = new Map<string, number>();
  private readonly failedAttempts = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly supabase: SupabaseAdminService,
    private readonly db: DatabaseService,
  ) {}

  private get isDevOtpEnabled(): boolean {
    return process.env.NODE_ENV !== 'production' && process.env.DEV_OTP_ENABLED === 'true';
  }

  private get devOtpCode(): string {
    return process.env.DEV_OTP_CODE || '4321';
  }

  private requirePublicClient() {
    const client = this.supabase.getPublicClient();
    if (!client) throw new ServiceUnavailableException('Authentication service is not configured');
    return client;
  }

  private assertResendCooldown(phone: string) {
    const last = this.lastOtpSentAt.get(phone);
    if (!last) return;
    const elapsed = Date.now() - last;
    if (elapsed < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
      throw new HttpException(
        `Please wait ${waitSec} seconds before requesting another OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private assertNotBruteForced(phone: string) {
    const entry = this.failedAttempts.get(phone);
    if (!entry) return;
    if (Date.now() > entry.resetAt) {
      this.failedAttempts.delete(phone);
      return;
    }
    if (entry.count >= MAX_VERIFY_ATTEMPTS) {
      const waitMin = Math.ceil((entry.resetAt - Date.now()) / 60_000);
      throw new HttpException(
        `Too many invalid OTP attempts. Please try again in ${waitMin} minute(s).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private recordFailedAttempt(phone: string) {
    const now = Date.now();
    const existing = this.failedAttempts.get(phone);
    if (!existing || now > existing.resetAt) {
      this.failedAttempts.set(phone, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS });
    } else {
      existing.count += 1;
      this.failedAttempts.set(phone, existing);
    }
  }

  private async handleSendOtp(phone: string) {
    this.assertResendCooldown(phone);

    // Check existing account status before sending OTP
    const existing = await this.db.query(
      'SELECT id, account_status FROM public.profiles WHERE phone = $1 LIMIT 1',
      [phone],
    );
    const status = existing.rows[0]?.account_status as string | undefined;
    if (status === 'banned' || status === 'suspended') {
      throw new ForbiddenException(`Your account is ${status}. Please contact ZellDaddy support.`);
    }

    if (this.isDevOtpEnabled) {
      this.lastOtpSentAt.set(phone, Date.now());
      logger.info({ phone: maskPhone(phone), provider: 'dev_otp' }, 'Dev OTP requested');
      return {
        sent: true,
        phone,
        resendAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000),
        devMode: true,
      };
    }

    const client = this.requirePublicClient();
    const { error } = await client.auth.signInWithOtp({ phone });
    if (error) {
      logger.warn({ phone: maskPhone(phone), error: error.message }, 'OTP send failed');
      throw new BadRequestException(error.message || 'Unable to send OTP right now');
    }

    this.lastOtpSentAt.set(phone, Date.now());
    logger.info({ phone: maskPhone(phone) }, 'OTP sent successfully');
    return {
      sent: true,
      phone,
      resendAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000),
    };
  }

  private async buildAuthPayload(userId: string, accessToken: string, refreshToken: string, expiresAt?: number) {
    const profileRes = await this.db.query(
      `SELECT id, full_name, phone, email, avatar_url, area, city, state, country,
              account_status, is_verified, is_business, business_name, free_listing_used,
              active_listings_count, sold_count, followers_count, following_count,
              rating, rating_count, created_at
       FROM public.profiles WHERE id = $1`,
      [userId],
    );
    const profile = profileRes.rows[0] ?? null;

    if (profile && (profile.account_status === 'banned' || profile.account_status === 'suspended')) {
      throw new ForbiddenException(
        `Your account is ${profile.account_status}. Please contact ZellDaddy support.`,
      );
    }
    if (profile && profile.account_status === 'deleted') {
      throw new ForbiddenException('This account has been deleted.');
    }

    const fullName = String(profile?.full_name ?? '').trim();
    const city = String(profile?.city ?? '').trim();
    const profileCompleted = fullName.length > 0 && city.length > 0;
    const isNewUser = !profile || !profileCompleted;

    return {
      user: {
        id: userId,
        phone: profile?.phone ?? null,
        email: profile?.email ?? null,
        profile,
      },
      profile,
      accessToken,
      refreshToken,
      expiresAt,
      isNewUser,
      profileCompleted,
      access_token: accessToken,
      refresh_token: refreshToken,
      is_new_user: isNewUser,
      profile_completed: profileCompleted,
    };
  }

  @Public()
  @Post(['otp/send', 'send-otp'])
  async sendOtp(@Body() dto: SendOtpDto) {
    return this.handleSendOtp(dto.phone);
  }

  @Public()
  @Post(['otp/resend', 'resend-otp'])
  async resendOtp(@Body() dto: SendOtpDto) {
    return this.handleSendOtp(dto.phone);
  }

  @Public()
  @Post(['otp/verify', 'verify-otp'])
  async verifyOtp(@Body() dto: VerifyOtpDto) {
    this.assertNotBruteForced(dto.phone);

    // Explicitly gated development-only OTP provider (NEVER reachable in production)
    if (this.isDevOtpEnabled) {
      if (dto.token !== this.devOtpCode) {
        this.recordFailedAttempt(dto.phone);
        throw new UnauthorizedException('Invalid OTP. Please try again.');
      }
      this.failedAttempts.delete(dto.phone);

      const admin = this.supabase.getClient();
      if (!admin) {
        throw new ServiceUnavailableException('Supabase Admin client is not configured');
      }

      // Find or create real auth user in Supabase
      const existingProfile = await this.db.query(
        'SELECT id FROM public.profiles WHERE phone = $1 LIMIT 1',
        [dto.phone],
      );
      let userId: string | undefined = existingProfile.rows[0]?.id;

      if (!userId) {
        const created = await admin.auth.admin.createUser({
          phone: dto.phone,
          phone_confirm: true,
        });
        if (created.error || !created.data.user) {
          throw new BadRequestException(created.error?.message ?? 'Failed to create user account');
        }
        userId = created.data.user.id;
      }

      // Generate a real Supabase session via magiclink/admin token
      const devEmail = `${dto.phone.replace(/\D/g, '')}@phone.zelldaddy.local`;
      const { error: updateErr } = await admin.auth.admin.updateUserById(userId, {
        email: devEmail,
        email_confirm: true,
      });
      if (updateErr) {
        throw new ServiceUnavailableException('Unable to initialize development session');
      }

      const link = await admin.auth.admin.generateLink({
        type: 'magiclink',
        email: devEmail,
      });
      const publicClient = this.requirePublicClient();
      const hashedToken = link.data?.properties?.hashed_token;
      if (!hashedToken) {
        throw new ServiceUnavailableException('Failed to issue session token');
      }
      const verified = await publicClient.auth.verifyOtp({
        type: 'magiclink',
        token_hash: hashedToken,
      });
      if (verified.error || !verified.data.session) {
        throw new ServiceUnavailableException('Failed to establish authenticated session');
      }

      logger.info({ phone: maskPhone(dto.phone), provider: 'dev_otp' }, 'Dev OTP verified');
      return this.buildAuthPayload(
        verified.data.user!.id,
        verified.data.session.access_token,
        verified.data.session.refresh_token,
        verified.data.session.expires_at,
      );
    }

    // Production OTP verification via Supabase Auth SMS provider
    const client = this.requirePublicClient();
    const { data, error } = await client.auth.verifyOtp({
      phone: dto.phone,
      token: dto.token,
      type: 'sms',
    });
    if (error || !data.session || !data.user) {
      this.recordFailedAttempt(dto.phone);
      logger.warn({ phone: maskPhone(dto.phone) }, 'OTP verification failed');
      const msg = error?.message?.toLowerCase().includes('expired')
        ? 'OTP has expired. Please request a new code.'
        : 'Invalid OTP. Please check the code and try again.';
      throw new UnauthorizedException(msg);
    }

    this.failedAttempts.delete(dto.phone);
    logger.info({ phone: maskPhone(dto.phone) }, 'OTP verified successfully');
    return this.buildAuthPayload(
      data.user.id,
      data.session.access_token,
      data.session.refresh_token,
      data.session.expires_at,
    );
  }

  @Public()
  @Post('login')
  async loginWithEmail(@Body() dto: EmailLoginDto) {
    const client = this.requirePublicClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: dto.email,
      password: dto.password,
    });
    if (error || !data.session) throw new UnauthorizedException(error?.message ?? 'Invalid credentials');
    return this.buildAuthPayload(
      data.user.id,
      data.session.access_token,
      data.session.refresh_token,
      data.session.expires_at,
    );
  }

  @Public()
  @Post('signup')
  async signupWithEmail(@Body() dto: EmailLoginDto) {
    const client = this.requirePublicClient();
    const { data, error } = await client.auth.signUp({
      email: dto.email,
      password: dto.password,
    });
    if (error) throw new UnauthorizedException(error.message);
    return { user: { id: data.user?.id, email: data.user?.email }, sessionCreated: Boolean(data.session) };
  }

  @Public()
  @Post('oauth')
  async oauthLogin(@Body() dto: OAuthTokenDto) {
    const client = this.requirePublicClient();
    const { data, error } = await client.auth.signInWithIdToken({
      provider: dto.provider,
      token: dto.idToken,
      nonce: dto.nonce,
    });
    if (error || !data.session) throw new UnauthorizedException(error?.message ?? 'OAuth sign-in failed');
    return this.buildAuthPayload(
      data.user.id,
      data.session.access_token,
      data.session.refresh_token,
      data.session.expires_at,
    );
  }

  @Public()
  @Post(['refresh', 'refresh-token'])
  async refresh(@Body() dto: RefreshTokenDto) {
    const client = this.requirePublicClient();
    const { data, error } = await client.auth.refreshSession({ refresh_token: dto.refreshToken });
    if (error || !data.session) throw new UnauthorizedException('Invalid or expired refresh token');
    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
    };
  }

  @ApiBearerAuth()
  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser) {
    const profileRes = await this.db.query(
      `SELECT id, full_name, phone, email, avatar_url, area, city, state, country,
              account_status, is_verified, is_business, business_name, business_description,
              business_logo, free_listing_used, active_listings_count, sold_count,
              followers_count, following_count, rating, rating_count, created_at
       FROM public.profiles WHERE id = $1`,
      [user.id],
    );
    const profile = profileRes.rows[0] ?? null;
    const profileCompleted =
      Boolean(String(profile?.full_name ?? '').trim()) &&
      Boolean(String(profile?.city ?? '').trim());
    return { user, profile, profileCompleted, profile_completed: profileCompleted };
  }

  @ApiBearerAuth()
  @Post('logout')
  async logout(@CurrentUser() user: AuthenticatedUser) {
    const admin = this.supabase.getClient();
    if (admin) {
      await admin.auth.admin.signOut(user.id).catch(() => undefined);
    }
    return { loggedOut: true };
  }
}
