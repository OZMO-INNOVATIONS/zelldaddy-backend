import { Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthenticatedUser, CurrentUser, Public } from '../../common/decorators/auth.decorators';
import { DatabaseService } from '../../database/database.service';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { AuditService } from '../audit/audit.service';

class UpdateProfileDto {
  @IsOptional() @IsString() @MaxLength(120) fullName?: string;
  @IsOptional() @IsString() @MaxLength(300) avatarUrl?: string;
  @IsOptional() @IsString() @MaxLength(120) area?: string;
  @IsOptional() @IsString() @MaxLength(120) city?: string;
  @IsOptional() @IsString() @MaxLength(120) state?: string;
  @IsOptional() @IsNumber() lat?: number;
  @IsOptional() @IsNumber() lng?: number;
  @IsOptional() @IsString() @MaxLength(120) businessName?: string;
  @IsOptional() @IsString() @MaxLength(600) businessDescription?: string;
}

class UpdateSettingsDto {
  @IsOptional() @IsIn([5, 10, 20, 50, 100]) preferredRadiusKm?: number;
  @IsOptional() @IsString() language?: string;
  @IsOptional() @IsBoolean() showPhonePublicly?: boolean;
  @IsOptional() @IsBoolean() showLastActive?: boolean;
  @IsOptional() @IsBoolean() marketingOptIn?: boolean;
}

class RegisterDeviceDto {
  @IsString() fcmToken!: string;
  @IsIn(['android', 'ios', 'web']) platform!: 'android' | 'ios' | 'web';
  @IsOptional() @IsString() deviceName?: string;
  @IsOptional() @IsString() appVersion?: string;
}

@ApiTags('Users & Profiles')
@Controller('users')
export class UsersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly supabase: SupabaseAdminService,
    private readonly audit: AuditService,
  ) {}

  @ApiBearerAuth()
  @Get('me')
  async getMe(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query(
      `SELECT id, full_name, phone, email, avatar_url, area, city, state, country,
              account_status, is_verified, is_business, business_name, business_description,
              business_logo, free_listing_used, active_listings_count, sold_count,
              followers_count, following_count, rating, rating_count, created_at, updated_at
       FROM public.profiles WHERE id = $1`,
      [user.id],
    );
    if (!res.rows[0]) throw new NotFoundException('Profile not found');
    return { ...res.rows[0], roles: user.roles };
  }

  @ApiBearerAuth()
  @Patch('me')
  async updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    const res = await this.db.query(
      `UPDATE public.profiles
       SET full_name = COALESCE($2, full_name),
           avatar_url = COALESCE($3, avatar_url),
           area = COALESCE($4, area),
           city = COALESCE($5, city),
           state = COALESCE($6, state),
           business_name = COALESCE($7, business_name),
           business_description = COALESCE($8, business_description),
           location = CASE
             WHEN $9::double precision IS NOT NULL AND $10::double precision IS NOT NULL
               THEN extensions.st_setsrid(extensions.st_makepoint($10, $9), 4326)::extensions.geography
             ELSE location
           END,
           updated_at = now()
       WHERE id = $1
       RETURNING id, full_name, avatar_url, area, city, state, business_name, business_description, updated_at`,
      [
        user.id,
        dto.fullName ?? null,
        dto.avatarUrl ?? null,
        dto.area ?? null,
        dto.city ?? null,
        dto.state ?? null,
        dto.businessName ?? null,
        dto.businessDescription ?? null,
        dto.lat ?? null,
        dto.lng ?? null,
      ],
    );
    return res.rows[0];
  }

  @ApiBearerAuth()
  @Get('me/settings')
  async getSettings(@CurrentUser() user: AuthenticatedUser) {
    const res = await this.db.query('SELECT * FROM public.user_settings WHERE user_id = $1', [user.id]);
    return res.rows[0] ?? null;
  }

  @ApiBearerAuth()
  @Patch('me/settings')
  async updateSettings(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateSettingsDto) {
    const res = await this.db.query(
      `UPDATE public.user_settings
       SET preferred_radius_km = COALESCE($2, preferred_radius_km),
           language = COALESCE($3, language),
           show_phone_publicly = COALESCE($4, show_phone_publicly),
           show_last_active = COALESCE($5, show_last_active),
           marketing_opt_in = COALESCE($6, marketing_opt_in),
           updated_at = now()
       WHERE user_id = $1
       RETURNING *`,
      [
        user.id,
        dto.preferredRadiusKm ?? null,
        dto.language ?? null,
        dto.showPhonePublicly ?? null,
        dto.showLastActive ?? null,
        dto.marketingOptIn ?? null,
      ],
    );
    return res.rows[0];
  }

  @ApiBearerAuth()
  @Post('me/devices')
  async registerDevice(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterDeviceDto) {
    const res = await this.db.query(
      `INSERT INTO public.user_devices (user_id, fcm_token, platform, device_name, app_version, is_active, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, true, now())
       ON CONFLICT (user_id, fcm_token) DO UPDATE
         SET is_active = true, last_seen_at = now(), device_name = COALESCE(excluded.device_name, public.user_devices.device_name)
       RETURNING id, platform, is_active, last_seen_at`,
      [user.id, dto.fcmToken, dto.platform, dto.deviceName ?? null, dto.appVersion ?? null],
    );
    return res.rows[0];
  }

  @ApiBearerAuth()
  @Delete('me/devices/:id')
  async removeDevice(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.db.query('DELETE FROM public.user_devices WHERE id = $1 AND user_id = $2', [id, user.id]);
    return { deleted: true };
  }

  @ApiBearerAuth()
  @Delete('me')
  async deleteAccount(@CurrentUser() user: AuthenticatedUser) {
    await this.db.withTransaction(async (client) => {
      await client.query('UPDATE public.user_devices SET is_active = false WHERE user_id = $1', [user.id]);
      await client.query(
        `UPDATE public.listings SET status = 'removed', rejection_reason = 'Account deleted'
         WHERE seller_id = $1 AND status IN ('active','paused','pending_payment','draft')`,
        [user.id],
      );
      await client.query(
        `UPDATE public.profiles SET account_status = 'deleted', full_name = 'Deleted User', phone = NULL, email = NULL, avatar_url = NULL
         WHERE id = $1`,
        [user.id],
      );
    });
    await this.audit.log({ actorId: user.id, actorRole: 'user', action: 'account.delete', resourceType: 'user', resourceId: user.id });
    const admin = this.supabase.getClient();
    if (admin) {
      await admin.auth.admin.deleteUser(user.id).catch(() => undefined);
    }
    return { deleted: true };
  }

  @Public()
  @Get(':id/public')
  async getPublicProfile(@Param('id') id: string) {
    const res = await this.db.query('SELECT * FROM public.public_profiles WHERE id = $1', [id]);
    if (!res.rows[0]) throw new NotFoundException('User not found');
    return res.rows[0];
  }
}
