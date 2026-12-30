import { Hono } from 'hono';
import { z } from 'zod';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth, requireRoles } from '../../middleware/auth.js';

const moderateListingSchema = z
  .object({
    status: z.enum(['active', 'removed', 'paused', 'pending_review']),
    reason: z.string().max(500).optional(),
  })
  .strict();

const userStatusSchema = z
  .object({
    status: z.enum(['active', 'suspended', 'banned']),
    reason: z.string().max(500).optional(),
  })
  .strict();

export const adminRoutes = new Hono<AppEnv>();
export const superAdminRoutes = new Hono<AppEnv>();

// Admin (moderator | super_admin)
adminRoutes.use('*', requireAuth, requireRoles('moderator', 'super_admin'));

adminRoutes.get('/dashboard', async (c) => {
  const sb = getSecretSupabase();
  const { data, error } = await sb.rpc('get_admin_dashboard');
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load dashboard metrics', 500);
  return ok(c, toCamelCase(data));
});

adminRoutes.get('/users', async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const { data, error } = await sb
    .from('profiles')
    .select('id, full_name, phone, email, city, account_status, is_verified, is_business, active_listings_count, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch users', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

adminRoutes.get('/listings', async (c) => {
  const sb = getSecretSupabase();
  const status = c.req.query('status');
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  let query = sb
    .from('listings')
    .select('id, seller_id, title, price_paise, status, is_featured, city, area, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch listings', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

adminRoutes.get('/payments', async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const { data, error } = await sb
    .from('payments')
    .select('id, transaction_ref, user_id, listing_id, purpose, amount_paise, status, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch payments', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

adminRoutes.get('/reports', async (c) => {
  const sb = getSecretSupabase();
  const status = c.req.query('status') || 'open';
  const { data, error } = await sb
    .from('reports')
    .select('*')
    .eq('status', status)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch reports', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

adminRoutes.patch('/listings/:id/moderate', async (c) => {
  const admin = c.get('user');
  const parsed = moderateListingSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Invalid moderation payload', 400);
  const id = c.req.param('id');
  const sb = getSecretSupabase();

  const { data: before } = await sb.from('listings').select('status').eq('id', id).maybeSingle();
  if (!before) throw new AppError('NOT_FOUND', 'Listing not found', 404);

  await sb
    .from('listings')
    .update({
      status: parsed.data.status,
      rejection_reason: parsed.data.status === 'removed' ? (parsed.data.reason ?? 'Removed by moderator') : null,
    })
    .eq('id', id);

  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: admin.roles[0] ?? 'moderator',
    action: 'listing.moderate',
    resource_type: 'listing',
    resource_id: id,
    old_values: { status: before.status },
    new_values: { status: parsed.data.status, reason: parsed.data.reason ?? null },
  });

  return ok(c, { listingId: id, status: parsed.data.status }, 'Listing moderated');
});

adminRoutes.patch('/users/:id/status', async (c) => {
  const admin = c.get('user');
  const parsed = userStatusSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Invalid user status payload', 400);
  const id = c.req.param('id');
  const sb = getSecretSupabase();

  const { data: before } = await sb.from('profiles').select('account_status').eq('id', id).maybeSingle();
  if (!before) throw new AppError('NOT_FOUND', 'User not found', 404);

  await sb.from('profiles').update({ account_status: parsed.data.status }).eq('id', id);
  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: admin.roles[0] ?? 'moderator',
    action: 'user.status_change',
    resource_type: 'user',
    resource_id: id,
    old_values: { accountStatus: before.account_status },
    new_values: { accountStatus: parsed.data.status, reason: parsed.data.reason ?? null },
  });

  return ok(c, { userId: id, accountStatus: parsed.data.status }, 'User status updated');
});

// Super Admin only
superAdminRoutes.use('*', requireAuth, requireRoles('super_admin'));

superAdminRoutes.get('/settings', async (c) => {
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('platform_settings')
    .select('key, value, description, is_public, updated_at')
    .order('key', { ascending: true });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load settings', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

superAdminRoutes.patch('/settings/:key', async (c) => {
  const admin = c.get('user');
  const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
  if (!body || !('value' in body)) {
    throw new AppError('VALIDATION_ERROR', 'Setting value is required', 400);
  }
  const key = c.req.param('key');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('platform_settings')
    .update({ value: body.value, updated_by: admin.id })
    .eq('key', key)
    .select('key, value, updated_at')
    .maybeSingle();
  if (error || !data) throw new AppError('NOT_FOUND', 'Setting not found', 404);

  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: 'super_admin',
    action: 'settings.update',
    resource_type: 'platform_settings',
    resource_id: key,
    new_values: { value: body.value },
  });

  return ok(c, toCamelCase(data), 'Setting updated');
});

superAdminRoutes.get('/audit-logs', async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const { data, error } = await sb
    .from('audit_logs')
    .select('id, actor_id, actor_role, action, resource_type, resource_id, old_values, new_values, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load audit logs', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});
