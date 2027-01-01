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

const createCategorySchema = z
  .object({
    name: z.string().min(1).max(80),
    slug: z.string().min(1).max(80),
    iconKey: z.string().min(1).max(60).default('category'),
    description: z.string().max(300).optional(),
    sortOrder: z.number().int().min(0).default(99),
  })
  .strict();

const updateCategorySchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    isActive: z.boolean().optional(),
    isPopular: z.boolean().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .strict();

export const adminRoutes = new Hono<AppEnv>();
export const superAdminRoutes = new Hono<AppEnv>();

// Admin (moderator | super_admin)
adminRoutes.use('*', requireAuth, requireRoles('moderator', 'super_admin'));

adminRoutes.get('/dashboard', async (c) => {
  const sb = getSecretSupabase();
  // Query directly with secret client (auth + role already verified by Hono middleware).
  // Avoids auth.uid() === NULL failure inside SECURITY DEFINER get_admin_dashboard RPC.
  const [
    totalUsersRes,
    activeUsersRes,
    activeListingsRes,
    pendingListingsRes,
    soldListingsRes,
    openReportsRes,
    paymentsRes,
  ] = await Promise.all([
    sb.from('profiles').select('id', { count: 'exact', head: true }),
    sb.from('profiles').select('id', { count: 'exact', head: true }).eq('account_status', 'active'),
    sb.from('listings').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    sb.from('listings').select('id', { count: 'exact', head: true }).eq('status', 'pending_review'),
    sb.from('listings').select('id', { count: 'exact', head: true }).eq('status', 'sold'),
    sb.from('reports').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    sb.from('payments').select('amount_paise').eq('status', 'success'),
  ]);

  const totalRevenuePaise = (paymentsRes.data ?? []).reduce(
    (sum, p) => sum + Number(p.amount_paise ?? 0),
    0,
  );

  return ok(c, {
    totalUsers: totalUsersRes.count ?? 0,
    activeUsers: activeUsersRes.count ?? 0,
    activeListings: activeListingsRes.count ?? 0,
    pendingListings: pendingListingsRes.count ?? 0,
    soldListings: soldListingsRes.count ?? 0,
    openReports: openReportsRes.count ?? 0,
    totalRevenuePaise,
    // Also expose snake_case aliases for backward compatibility with older Super Admin UI build
    total_users: totalUsersRes.count ?? 0,
    active_users: activeUsersRes.count ?? 0,
    active_listings: activeListingsRes.count ?? 0,
    pending_listings: pendingListingsRes.count ?? 0,
    sold_listings: soldListingsRes.count ?? 0,
    open_reports: openReportsRes.count ?? 0,
    total_revenue_paise: totalRevenuePaise,
  });
});

adminRoutes.get('/users', async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '50'), 1), 100);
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
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '50'), 1), 100);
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
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '50'), 1), 100);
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

// Super Admin & Moderator analytics/detail routes
superAdminRoutes.use('*', requireAuth, requireRoles('super_admin', 'moderator'));

superAdminRoutes.get('/analytics/overview', async (c) => {
  const days = Math.min(Math.max(Number(c.req.query('days') ?? '30'), 1), 365);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const sb = getSecretSupabase();

  const [newUsersRes, newListingsRes, offersRes, paymentsRes, catsRes, allListingsRes] =
    await Promise.all([
      sb.from('profiles').select('id', { count: 'exact', head: true }).gte('created_at', since),
      sb.from('listings').select('id', { count: 'exact', head: true }).gte('created_at', since),
      sb.from('offers').select('id', { count: 'exact', head: true }),
      sb.from('payments').select('amount_paise').eq('status', 'success'),
      sb.from('categories').select('id, name, slug, sort_order').order('sort_order', { ascending: true }),
      sb.from('listings').select('category_id'),
    ]);

  const counts = new Map<string, number>();
  for (const l of allListingsRes.data ?? []) {
    const cid = String(l.category_id ?? '');
    counts.set(cid, (counts.get(cid) ?? 0) + 1);
  }

  const categoryDistribution = (catsRes.data ?? []).map((cat) => ({
    name: String(cat.name),
    slug: String(cat.slug),
    listings_count: counts.get(String(cat.id)) ?? 0,
    listingsCount: counts.get(String(cat.id)) ?? 0,
  }));

  const totalRevenuePaise = (paymentsRes.data ?? []).reduce(
    (sum, p) => sum + Number(p.amount_paise ?? 0),
    0,
  );

  return ok(c, {
    periodDays: days,
    totals: {
      new_users_period: newUsersRes.count ?? 0,
      new_listings_period: newListingsRes.count ?? 0,
      total_offers: offersRes.count ?? 0,
      total_transactions: paymentsRes.data?.length ?? 0,
      total_revenue_paise: totalRevenuePaise,
      newUsersPeriod: newUsersRes.count ?? 0,
      newListingsPeriod: newListingsRes.count ?? 0,
      totalOffers: offersRes.count ?? 0,
      totalTransactions: paymentsRes.data?.length ?? 0,
      totalRevenuePaise,
    },
    categoryDistribution,
  });
});

superAdminRoutes.get('/users/:id', async (c) => {
  const id = c.req.param('id');
  const sb = getSecretSupabase();
  const [{ data: profile }, { data: listings }, { data: reports }, { data: roles }] =
    await Promise.all([
      sb
        .from('profiles')
        .select(
          'id, full_name, phone, email, avatar_url, area, city, state, country, account_status, is_verified, is_business, active_listings_count, sold_count, followers_count, rating, created_at',
        )
        .eq('id', id)
        .maybeSingle(),
      sb
        .from('listings')
        .select('id, title, price_paise, status, condition, area, city, views_count, favorites_count, created_at')
        .eq('seller_id', id)
        .order('created_at', { ascending: false })
        .limit(100),
      sb
        .from('reports')
        .select('id, target_type, target_id, reason, status, created_at')
        .or(`reporter_id.eq.${id},target_id.eq.${id}`)
        .order('created_at', { ascending: false })
        .limit(30),
      sb.from('user_roles').select('role').eq('user_id', id),
    ]);

  if (!profile) throw new AppError('NOT_FOUND', 'User not found', 404);

  const list = listings ?? [];
  const listingStats = {
    total: list.length,
    active: list.filter((l) => l.status === 'active').length,
    pending_review: list.filter((l) => l.status === 'pending_review').length,
    sold: list.filter((l) => l.status === 'sold').length,
    total_views: list.reduce((s, l) => s + Number(l.views_count ?? 0), 0),
    total_favorites: list.reduce((s, l) => s + Number(l.favorites_count ?? 0), 0),
  };

  return ok(c, {
    profile: { ...profile, roles: (roles ?? []).map((r) => r.role) },
    listingStats,
    listings: list,
    reports: reports ?? [],
  });
});

superAdminRoutes.get('/audit-logs', async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '50'), 1), 100);
  const { data, error } = await sb
    .from('audit_logs')
    .select('id, actor_id, actor_role, action, resource_type, resource_id, old_values, new_values, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load audit logs', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

// Super Admin strictly privileged routes
superAdminRoutes.get('/settings', requireRoles('super_admin'), async (c) => {
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('platform_settings')
    .select('key, value, description, is_public, updated_at')
    .order('key', { ascending: true });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load settings', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

superAdminRoutes.patch('/settings/:key', requireRoles('super_admin'), async (c) => {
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

superAdminRoutes.get('/storage/buckets', requireRoles('super_admin'), async (c) => {
  const sb = getSecretSupabase();
  const { data, error } = await sb.storage.listBuckets();
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not list storage buckets', 500);
  return ok(c, data ?? []);
});

superAdminRoutes.get('/storage/buckets/:bucket/files', requireRoles('super_admin'), async (c) => {
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '50'), 1), 100);
  const { data, error } = await sb.storage.from(c.req.param('bucket')).list('', {
    limit,
    sortBy: { column: 'created_at', order: 'desc' },
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not list bucket files', 500);
  return ok(c, data ?? []);
});

superAdminRoutes.delete('/storage/buckets/:bucket/files', requireRoles('super_admin'), async (c) => {
  const admin = c.get('user');
  const body = (await c.req.json().catch(() => null)) as { path?: string } | null;
  if (!body?.path) throw new AppError('VALIDATION_ERROR', 'File path is required', 400);
  const bucket = c.req.param('bucket');
  const sb = getSecretSupabase();
  const { error } = await sb.storage.from(bucket).remove([body.path]);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not delete file', 500);
  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: 'super_admin',
    action: 'storage.file_delete',
    resource_type: 'storage',
    resource_id: `${bucket}/${body.path}`,
  });
  return ok(c, { deleted: true, bucket, path: body.path });
});

superAdminRoutes.post('/categories', requireRoles('super_admin'), async (c) => {
  const admin = c.get('user');
  const parsed = createCategorySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Invalid category payload', 400);
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('categories')
    .insert({
      name: parsed.data.name,
      slug: parsed.data.slug,
      icon_key: parsed.data.iconKey,
      description: parsed.data.description ?? null,
      sort_order: parsed.data.sortOrder,
      is_active: true,
    })
    .select('*')
    .single();
  if (error) throw new AppError('CONFLICT', 'Category could not be created', 409);
  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: 'super_admin',
    action: 'category.create',
    resource_type: 'category',
    resource_id: data.id,
    new_values: parsed.data,
  });
  return ok(c, toCamelCase(data), 'Category created', 201);
});

superAdminRoutes.patch('/categories/:id', requireRoles('super_admin'), async (c) => {
  const admin = c.get('user');
  const parsed = updateCategorySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Invalid category update payload', 400);
  const id = c.req.param('id');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('categories')
    .update({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.isActive !== undefined ? { is_active: parsed.data.isActive } : {}),
      ...(parsed.data.isPopular !== undefined ? { is_popular: parsed.data.isPopular } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sort_order: parsed.data.sortOrder } : {}),
    })
    .eq('id', id)
    .select('*')
    .maybeSingle();
  if (error || !data) throw new AppError('NOT_FOUND', 'Category not found', 404);
  await sb.from('audit_logs').insert({
    actor_id: admin.id,
    actor_role: 'super_admin',
    action: 'category.update',
    resource_type: 'category',
    resource_id: id,
    new_values: parsed.data,
  });
  return ok(c, toCamelCase(data), 'Category updated');
});
