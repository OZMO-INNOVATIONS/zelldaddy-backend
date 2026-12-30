import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getPublicSupabase, getSecretSupabase } from '../../config/supabase.js';
import { getRedis } from '../../config/redis.js';
import { toCamelCase } from '../../lib/camel.js';
import { toIndianE164 } from '../../lib/crypto.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rate-limit.js';

const indianPhoneSchema = z
  .string()
  .regex(/^(\+91)?[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number');

const otpSendSchema = z.object({ phone: indianPhoneSchema }).strict();
const otpVerifySchema = z
  .object({
    phone: indianPhoneSchema,
    otp: z.string().regex(/^\d{6}$/, 'OTP must be exactly 6 digits'),
  })
  .strict();
const loginSchema = z
  .object({
    email: z.string().email('Enter a valid email address'),
    password: z.string().min(6, 'Password must be at least 6 characters'),
  })
  .strict();
const oauthSchema = z
  .object({
    provider: z.enum(['google', 'apple']),
    idToken: z.string().min(10),
    nonce: z.string().optional(),
  })
  .strict();
const refreshSchema = z.object({ refreshToken: z.string().min(10) }).strict();

export const authRoutes = new Hono<AppEnv>();

async function sendOtpHandler(c: Context<AppEnv>) {
  const body = await c.req.json().catch(() => null);
  const parsed = otpSendSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid phone number', 400);
  }
  const phoneE164 = toIndianE164(parsed.data.phone);
  const redis = getRedis();
  if (redis) {
    const cdKey = `zd:otp:cd:${phoneE164}`;
    const cooling = await redis.get(cdKey);
    if (cooling) {
      throw new AppError('RATE_LIMITED', 'Please wait 30 seconds before requesting another OTP', 429);
    }
    await redis.set(cdKey, '1', { ex: 30 });
  }

  const sb = getPublicSupabase();
  const { error } = await sb.auth.signInWithOtp({ phone: phoneE164 });
  if (error) {
    throw new AppError('VALIDATION_ERROR', error.message, 400);
  }
  return ok(c, { sent: true, phone: phoneE164, cooldownSeconds: 30 }, 'OTP sent successfully');
}

authRoutes.post('/otp/send', rateLimit('otp-send', 10, 600), sendOtpHandler);
authRoutes.post('/otp/resend', rateLimit('otp-resend', 10, 600), sendOtpHandler);

authRoutes.post('/otp/verify', rateLimit('otp-verify', 15, 600), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = otpVerifySchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid OTP input', 400);
  }
  const phoneE164 = toIndianE164(parsed.data.phone);
  const redis = getRedis();
  const lockKey = `zd:otp:fail:${phoneE164}`;
  if (redis) {
    const fails = Number((await redis.get<number>(lockKey)) ?? 0);
    if (fails >= 5) {
      throw new AppError('RATE_LIMITED', 'Too many failed OTP attempts. Locked for 10 minutes.', 429);
    }
  }

  const sb = getPublicSupabase();
  const { data, error } = await sb.auth.verifyOtp({
    phone: phoneE164,
    token: parsed.data.otp,
    type: 'sms',
  });
  if (error || !data.session || !data.user) {
    if (redis) {
      const next = await redis.incr(lockKey);
      if (next === 1) await redis.expire(lockKey, 600);
    }
    throw new AppError('UNAUTHORIZED', 'Invalid or expired OTP', 401);
  }
  if (redis) await redis.del(lockKey);

  return ok(
    c,
    {
      user: { id: data.user.id, phone: data.user.phone, email: data.user.email },
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
    },
    'Signed in successfully',
  );
});

// Email/password login retained for Super Admin & Moderator panel access
authRoutes.post('/login', rateLimit('email-login', 20, 600), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid credentials', 400);
  }
  const sb = getPublicSupabase();
  const { data, error } = await sb.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error || !data.session || !data.user) {
    throw new AppError('UNAUTHORIZED', 'Invalid email or password', 401);
  }

  const secret = getSecretSupabase();
  const { data: roleRows } = await secret
    .from('user_roles')
    .select('role')
    .eq('user_id', data.user.id);

  return ok(
    c,
    {
      user: {
        id: data.user.id,
        email: data.user.email,
        phone: data.user.phone,
        roles: roleRows?.map((r) => r.role) ?? ['user'],
      },
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at,
    },
    'Login successful',
  );
});

authRoutes.post('/oauth', rateLimit('oauth', 20, 600), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = oauthSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Invalid OAuth payload', 400);
  }
  const sb = getPublicSupabase();
  const { data, error } = await sb.auth.signInWithIdToken({
    provider: parsed.data.provider,
    token: parsed.data.idToken,
    nonce: parsed.data.nonce,
  });
  if (error || !data.session || !data.user) {
    throw new AppError('UNAUTHORIZED', 'OAuth sign-in failed', 401);
  }
  return ok(c, {
    user: { id: data.user.id, email: data.user.email, phone: data.user.phone },
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresAt: data.session.expires_at,
  });
});

authRoutes.post('/refresh', rateLimit('refresh', 30, 60), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = refreshSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'refreshToken is required', 400);
  }
  const sb = getPublicSupabase();
  const { data, error } = await sb.auth.refreshSession({ refresh_token: parsed.data.refreshToken });
  if (error || !data.session || !data.user) {
    throw new AppError('UNAUTHORIZED', 'Session expired. Please log in again.', 401);
  }

  const secret = getSecretSupabase();
  const { data: profile } = await secret
    .from('profiles')
    .select('account_status')
    .eq('id', data.user.id)
    .maybeSingle();

  if (profile && profile.account_status !== 'active') {
    throw new AppError('FORBIDDEN', `Your account is ${profile.account_status}`, 403);
  }

  return ok(c, {
    accessToken: data.session.access_token,
    refreshToken: data.session.refresh_token,
    expiresAt: data.session.expires_at,
  });
});

authRoutes.post('/logout', requireAuth, async (c) => {
  const user = c.get('user');
  const secret = getSecretSupabase();
  await secret.auth.admin.signOut(user.id).catch(() => undefined);
  return ok(c, { loggedOut: true }, 'Logged out successfully');
});

authRoutes.get('/me', requireAuth, async (c) => {
  const user = c.get('user');
  const secret = getSecretSupabase();
  const { data: profile } = await secret
    .from('profiles')
    .select(
      'id, full_name, phone, email, avatar_url, area, city, state, country, account_status, is_verified, is_business, business_name, business_description, free_listing_used, active_listings_count, sold_count, followers_count, following_count, rating, rating_count, created_at',
    )
    .eq('id', user.id)
    .maybeSingle();

  return ok(c, {
    user: { id: user.id, email: user.email, phone: user.phone, roles: user.roles },
    profile: profile ? toCamelCase(profile) : null,
  });
});
