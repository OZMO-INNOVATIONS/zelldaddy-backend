import { Hono } from 'hono';
import { z } from 'zod';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const updateProfileSchema = z
  .object({
    fullName: z.string().min(1).max(120).optional(),
    avatarUrl: z.string().url().optional(),
    area: z.string().max(120).optional(),
    city: z.string().max(120).optional(),
    state: z.string().max(120).optional(),
    businessName: z.string().max(120).optional(),
    businessDescription: z.string().max(600).optional(),
  })
  .strict();

const updateSettingsSchema = z
  .object({
    preferredRadiusKm: z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(50), z.literal(100)]).optional(),
    language: z.string().min(2).max(10).optional(),
    showPhonePublicly: z.boolean().optional(),
    showLastActive: z.boolean().optional(),
    marketingOptIn: z.boolean().optional(),
  })
  .strict();

const deviceSchema = z
  .object({
    fcmToken: z.string().min(10).max(512),
    platform: z.enum(['android', 'ios', 'web']),
    deviceName: z.string().max(120).optional(),
    appVersion: z.string().max(40).optional(),
  })
  .strict();

export const usersRoutes = new Hono<AppEnv>();

usersRoutes.get('/me', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('profiles')
    .select(
      'id, full_name, phone, email, avatar_url, area, city, state, country, account_status, is_verified, is_business, business_name, business_description, free_listing_used, active_listings_count, sold_count, followers_count, following_count, rating, rating_count, created_at, updated_at',
    )
    .eq('id', user.id)
    .maybeSingle();

  if (error || !data) throw new AppError('NOT_FOUND', 'Profile not found', 404);
  return ok(c, { ...toCamelCase<Record<string, unknown>>(data), roles: user.roles });
});

usersRoutes.patch('/me', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = updateProfileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid profile data', 400);
  }
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('profiles')
    .update({
      ...(parsed.data.fullName !== undefined ? { full_name: parsed.data.fullName } : {}),
      ...(parsed.data.avatarUrl !== undefined ? { avatar_url: parsed.data.avatarUrl } : {}),
      ...(parsed.data.area !== undefined ? { area: parsed.data.area } : {}),
      ...(parsed.data.city !== undefined ? { city: parsed.data.city } : {}),
      ...(parsed.data.state !== undefined ? { state: parsed.data.state } : {}),
      ...(parsed.data.businessName !== undefined ? { business_name: parsed.data.businessName } : {}),
      ...(parsed.data.businessDescription !== undefined
        ? { business_description: parsed.data.businessDescription }
        : {}),
    })
    .eq('id', user.id)
    .select('id, full_name, avatar_url, area, city, state, business_name, business_description, updated_at')
    .single();

  if (error) throw new AppError('INTERNAL_ERROR', 'Could not update profile', 500);
  return ok(c, toCamelCase(data), 'Profile updated successfully');
});

usersRoutes.delete('/me', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();

  await sb.from('user_devices').update({ is_active: false }).eq('user_id', user.id);
  await sb
    .from('listings')
    .update({ status: 'removed', rejection_reason: 'Account deleted' })
    .eq('seller_id', user.id)
    .in('status', ['active', 'paused', 'pending_payment', 'draft']);
  await sb
    .from('profiles')
    .update({
      account_status: 'deleted',
      full_name: 'Deleted User',
      phone: null,
      email: null,
      avatar_url: null,
    })
    .eq('id', user.id);

  await sb.from('audit_logs').insert({
    actor_id: user.id,
    actor_role: 'user',
    action: 'account.delete',
    resource_type: 'user',
    resource_id: user.id,
  });
  await sb.auth.admin.deleteUser(user.id).catch(() => undefined);
  return ok(c, { deleted: true }, 'Account deleted successfully');
});

usersRoutes.get('/me/settings', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data } = await sb.from('user_settings').select('*').eq('user_id', user.id).maybeSingle();
  return ok(c, data ? toCamelCase(data) : null);
});

usersRoutes.patch('/me/settings', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = updateSettingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid settings', 400);
  }
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('user_settings')
    .upsert({
      user_id: user.id,
      ...(parsed.data.preferredRadiusKm !== undefined
        ? { preferred_radius_km: parsed.data.preferredRadiusKm }
        : {}),
      ...(parsed.data.language !== undefined ? { language: parsed.data.language } : {}),
      ...(parsed.data.showPhonePublicly !== undefined
        ? { show_phone_publicly: parsed.data.showPhonePublicly }
        : {}),
      ...(parsed.data.showLastActive !== undefined ? { show_last_active: parsed.data.showLastActive } : {}),
      ...(parsed.data.marketingOptIn !== undefined ? { marketing_opt_in: parsed.data.marketingOptIn } : {}),
    })
    .select('*')
    .single();
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not update settings', 500);
  return ok(c, toCamelCase(data), 'Settings updated');
});

usersRoutes.post('/me/devices', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = deviceSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid device payload', 400);
  }
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('user_devices')
    .upsert(
      {
        user_id: user.id,
        fcm_token: parsed.data.fcmToken,
        platform: parsed.data.platform,
        device_name: parsed.data.deviceName ?? null,
        app_version: parsed.data.appVersion ?? null,
        is_active: true,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,fcm_token' },
    )
    .select('id, platform, is_active, last_seen_at')
    .single();
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not register device', 500);
  return ok(c, toCamelCase(data), 'Device registered', 201);
});

usersRoutes.delete('/me/devices/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  await sb.from('user_devices').delete().eq('id', c.req.param('id')).eq('user_id', user.id);
  return ok(c, { deleted: true });
});

usersRoutes.get('/me/recent-searches', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data } = await sb
    .from('recent_searches')
    .select('id, query, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

usersRoutes.delete('/me/recent-searches', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  await sb.from('recent_searches').delete().eq('user_id', user.id);
  return ok(c, { cleared: true });
});

usersRoutes.get('/:id/public', async (c) => {
  const sb = getSecretSupabase();
  const { data } = await sb
    .from('public_profiles')
    .select('*')
    .eq('id', c.req.param('id'))
    .maybeSingle();
  if (!data) throw new AppError('NOT_FOUND', 'User not found', 404);
  return ok(c, toCamelCase(data));
});
