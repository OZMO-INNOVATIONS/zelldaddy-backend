import { Hono } from 'hono';
import { z } from 'zod';
import { getPublicSupabase, getSecretSupabase, getUserSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { hashPhone } from '../../lib/crypto.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const createListingSchema = z
  .object({
    title: z.string().min(3).max(140),
    description: z.string().max(4000).default(''),
    categoryId: z.string().uuid(),
    subcategoryId: z.string().uuid().optional(),
    pricePaise: z.number().int().min(0),
    originalPricePaise: z.number().int().min(0).optional(),
    isNegotiable: z.boolean().default(true),
    condition: z.enum(['brand_new', 'like_new', 'good', 'fair', 'for_parts']).default('good'),
    area: z.string().min(1).max(120),
    city: z.string().min(1).max(120),
    state: z.string().max(120).optional(),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    deliveryOption: z.enum(['pickup_only', 'local_delivery', 'shipping', 'both']).default('pickup_only'),
    specifications: z.record(z.unknown()).default({}),
    images: z
      .array(
        z.object({
          storagePath: z.string().min(1),
          publicUrl: z.string().url().optional(),
        }),
      )
      .max(10, 'Maximum 10 images allowed')
      .default([]),
  })
  .strict();

const updateListingSchema = z
  .object({
    title: z.string().min(3).max(140).optional(),
    description: z.string().max(4000).optional(),
    pricePaise: z.number().int().min(0).optional(),
    isNegotiable: z.boolean().optional(),
    condition: z.enum(['brand_new', 'like_new', 'good', 'fair', 'for_parts']).optional(),
    specifications: z.record(z.unknown()).optional(),
  })
  .strict();

export const listingsRoutes = new Hono<AppEnv>();

listingsRoutes.get('/home', async (c) => {
  const lat = c.req.query('lat');
  const lng = c.req.query('lng');
  const radiusKm = Number(c.req.query('radiusKm') ?? '20');
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '12'), 1), 30);

  const sb = getPublicSupabase();
  const { data, error } = await sb.rpc('get_home_feed', {
    p_lat: lat ? Number(lat) : null,
    p_lng: lng ? Number(lng) : null,
    p_radius_km: radiusKm,
    p_section_limit: limit,
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load home feed', 500);
  return ok(c, toCamelCase(data));
});

listingsRoutes.get('/', async (c) => {
  const sb = getPublicSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const { data, error } = await sb.rpc('search_listings', {
    p_query: c.req.query('q') || null,
    p_category_id: c.req.query('categoryId') || null,
    p_subcategory_id: c.req.query('subcategoryId') || null,
    p_min_price_paise: c.req.query('minPricePaise') ? Number(c.req.query('minPricePaise')) : null,
    p_max_price_paise: c.req.query('maxPricePaise') ? Number(c.req.query('maxPricePaise')) : null,
    p_condition: c.req.query('condition') || null,
    p_verified_only: c.req.query('verifiedOnly') === 'true',
    p_city: c.req.query('city') || null,
    p_lat: c.req.query('lat') ? Number(c.req.query('lat')) : null,
    p_lng: c.req.query('lng') ? Number(c.req.query('lng')) : null,
    p_radius_km: c.req.query('radiusKm') ? Number(c.req.query('radiusKm')) : null,
    p_sort: c.req.query('sort') || 'newest',
    p_limit: limit,
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not search listings', 500);
  return ok(c, toCamelCase(data));
});

listingsRoutes.get('/me/mine', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const { data, error } = await sb
    .from('listings')
    .select(
      'id, title, price_paise, status, is_featured, featured_until, is_free_listing, views_count, favorites_count, area, city, created_at, expires_at',
    )
    .eq('seller_id', user.id)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch your listings', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

listingsRoutes.get('/:id', async (c) => {
  const sb = getPublicSupabase();
  const { data, error } = await sb.rpc('get_listing_detail', {
    p_listing_id: c.req.param('id'),
  });
  if (error || !data) throw new AppError('NOT_FOUND', 'Listing not found', 404);
  return ok(c, toCamelCase(data));
});

listingsRoutes.post('/', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = createListingSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid listing payload', 400);
  }

  // Validate ownership of every uploaded image path
  for (const img of parsed.data.images) {
    if (!img.storagePath.startsWith(`${user.id}/`)) {
      throw new AppError('FORBIDDEN', 'Invalid image ownership path', 403);
    }
  }

  const secret = getSecretSupabase();
  // Anti-abuse check: if this phone hash already claimed a free listing before, mark free_listing_used
  if (user.phone) {
    const phoneHash = hashPhone(user.phone);
    const { data: priorFree } = await secret
      .from('profiles')
      .select('free_listing_used')
      .eq('id', user.id)
      .maybeSingle();
    if (priorFree && !priorFree.free_listing_used) {
      const { data: hashHit } = await secret
        .schema('private')
        .from('free_listing_phone_hashes')
        .select('phone_hash')
        .eq('phone_hash', phoneHash)
        .maybeSingle();
      if (hashHit) {
        await secret.from('profiles').update({ free_listing_used: true }).eq('id', user.id);
      }
    }
  }

  const userClient = getUserSupabase(user.accessToken);
  const { data, error } = await userClient.rpc('create_listing_atomic', {
    p_title: parsed.data.title,
    p_description: parsed.data.description,
    p_category_id: parsed.data.categoryId,
    p_subcategory_id: parsed.data.subcategoryId ?? null,
    p_price_paise: parsed.data.pricePaise,
    p_original_price_paise: parsed.data.originalPricePaise ?? null,
    p_is_negotiable: parsed.data.isNegotiable,
    p_condition: parsed.data.condition,
    p_area: parsed.data.area,
    p_city: parsed.data.city,
    p_state: parsed.data.state ?? null,
    p_lat: parsed.data.lat,
    p_lng: parsed.data.lng,
    p_delivery_option: parsed.data.deliveryOption,
    p_specifications: parsed.data.specifications,
    p_images: parsed.data.images.map((i) => ({
      storage_path: i.storagePath,
      public_url: i.publicUrl ?? null,
    })),
  });

  if (error) {
    throw new AppError('VALIDATION_ERROR', error.message, 400);
  }

  const result = toCamelCase<Record<string, unknown>>(data);
  if (result.isFreeListing === true && user.phone) {
    await secret
      .schema('private')
      .from('free_listing_phone_hashes')
      .upsert({ phone_hash: hashPhone(user.phone) });
  }

  return ok(c, result, result.isFreeListing ? 'Listing published successfully' : 'Payment required to publish', 201);
});

listingsRoutes.patch('/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = updateListingSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid update payload', 400);
  }
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('listings')
    .update({
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      ...(parsed.data.pricePaise !== undefined ? { price_paise: parsed.data.pricePaise } : {}),
      ...(parsed.data.isNegotiable !== undefined ? { is_negotiable: parsed.data.isNegotiable } : {}),
      ...(parsed.data.condition !== undefined ? { condition: parsed.data.condition } : {}),
      ...(parsed.data.specifications !== undefined ? { specifications: parsed.data.specifications } : {}),
    })
    .eq('id', c.req.param('id'))
    .eq('seller_id', user.id)
    .select('id, title, price_paise, condition, status, updated_at')
    .maybeSingle();

  if (error || !data) throw new AppError('NOT_FOUND', 'Listing not found or not owned by you', 404);
  return ok(c, toCamelCase(data), 'Listing updated successfully');
});

listingsRoutes.delete('/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data } = await sb
    .from('listings')
    .update({ status: 'removed' })
    .eq('id', c.req.param('id'))
    .eq('seller_id', user.id)
    .select('id, status')
    .maybeSingle();
  if (!data) throw new AppError('NOT_FOUND', 'Listing not found or not owned by you', 404);
  return ok(c, toCamelCase(data), 'Listing removed successfully');
});

for (const [action, targetStatus] of [
  ['mark-sold', 'sold'],
  ['pause', 'paused'],
  ['resume', 'active'],
] as const) {
  listingsRoutes.post(`/:id/${action}`, requireAuth, async (c) => {
    const user = c.get('user');
    const userClient = getUserSupabase(user.accessToken);
    const { data, error } = await userClient.rpc('transition_listing_status', {
      p_listing_id: c.req.param('id'),
      p_target_status: targetStatus,
    });
    if (error) throw new AppError('VALIDATION_ERROR', error.message, 400);
    return ok(c, toCamelCase(data), `Listing marked ${targetStatus}`);
  });
}

listingsRoutes.post('/:id/renew', requireAuth, async (c) => {
  const user = c.get('user');
  const secret = getSecretSupabase();
  const { data, error } = await secret.rpc('renew_listing', {
    p_listing_id: c.req.param('id'),
    p_user_id: user.id,
  });
  if (error) {
    if (error.message.includes('FORBIDDEN')) throw new AppError('FORBIDDEN', 'Not listing owner', 403);
    if (error.message.includes('NOT_FOUND')) throw new AppError('NOT_FOUND', 'Listing not found', 404);
    throw new AppError('VALIDATION_ERROR', 'Listing cannot be renewed in its current state', 400);
  }
  return ok(c, toCamelCase(data), 'Listing renewed for 60 days');
});
