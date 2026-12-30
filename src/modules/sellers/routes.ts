import { Hono } from 'hono';
import { getPublicSupabase, getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

export const sellersRoutes = new Hono<AppEnv>();

sellersRoutes.get('/:id/listings', async (c) => {
  const sb = getPublicSupabase();
  const { data, error } = await sb
    .from('listings')
    .select('id, title, price_paise, condition, area, city, is_featured, created_at')
    .eq('seller_id', c.req.param('id'))
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load seller listings', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

sellersRoutes.post('/:id/follow', requireAuth, async (c) => {
  const user = c.get('user');
  const sellerId = c.req.param('id');
  if (user.id === sellerId) {
    throw new AppError('VALIDATION_ERROR', 'You cannot follow yourself', 400);
  }
  const sb = getSecretSupabase();
  await sb.from('seller_follows').upsert({ follower_id: user.id, seller_id: sellerId });
  return ok(c, { following: true, sellerId });
});

sellersRoutes.delete('/:id/follow', requireAuth, async (c) => {
  const user = c.get('user');
  const sellerId = c.req.param('id');
  const sb = getSecretSupabase();
  await sb.from('seller_follows').delete().eq('follower_id', user.id).eq('seller_id', sellerId);
  return ok(c, { following: false, sellerId });
});
