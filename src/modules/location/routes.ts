import { Hono } from 'hono';
import { z } from 'zod';
import { getPublicSupabase, getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';

const reverseGeoSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();

export const locationRoutes = new Hono<AppEnv>();

locationRoutes.post('/location/reverse-geocode', async (c) => {
  const parsed = reverseGeoSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Valid lat and lng are required', 400);
  }
  const sb = getSecretSupabase();
  const { data } = await sb
    .from('locations')
    .select('id, area, city, district, state, postal_code')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (!data) {
    return ok(c, {
      area: 'Thiruvananthapuram',
      city: 'Thiruvananthapuram',
      district: 'Thiruvananthapuram',
      state: 'Kerala',
      lat: parsed.data.lat,
      lng: parsed.data.lng,
    });
  }
  return ok(c, toCamelCase(data));
});

locationRoutes.get('/locations/nearby', async (c) => {
  const lat = Number(c.req.query('lat'));
  const lng = Number(c.req.query('lng'));
  const radiusKm = Number(c.req.query('radiusKm') ?? '20');
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new AppError('VALIDATION_ERROR', 'Query parameters lat and lng are required', 400);
  }

  const sb = getPublicSupabase();
  const { data, error } = await sb.rpc('search_listings', {
    p_lat: lat,
    p_lng: lng,
    p_radius_km: [5, 10, 20, 50, 100].includes(radiusKm) ? radiusKm : 20,
    p_sort: 'distance',
    p_limit: limit,
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load nearby listings', 500);
  return ok(c, toCamelCase(data));
});
