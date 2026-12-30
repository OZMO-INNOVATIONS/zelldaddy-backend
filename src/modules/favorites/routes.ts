import { Hono } from 'hono';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

export const favoritesRoutes = new Hono<AppEnv>();

favoritesRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('favorites')
    .select('listing_id, created_at, listings(id, title, price_paise, condition, area, city, status)')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load favorites', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

favoritesRoutes.post('/:listingId', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const listingId = c.req.param('listingId');
  await sb.from('favorites').upsert({ user_id: user.id, listing_id: listingId });
  return ok(c, { favorited: true, listingId }, 'Added to favorites');
});

favoritesRoutes.delete('/:listingId', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const listingId = c.req.param('listingId');
  await sb.from('favorites').delete().eq('user_id', user.id).eq('listing_id', listingId);
  return ok(c, { favorited: false, listingId }, 'Removed from favorites');
});
