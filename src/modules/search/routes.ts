import { Hono } from 'hono';
import { getPublicSupabase } from '../../config/supabase.js';
import { ok } from '../../lib/envelope.js';
import type { AppEnv } from '../../lib/types.js';

export const searchRoutes = new Hono<AppEnv>();

searchRoutes.get('/suggestions', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (q.length < 2) {
    return ok(c, { items: [], nextCursor: null });
  }
  const sb = getPublicSupabase();
  const { data } = await sb
    .from('listings')
    .select('title')
    .eq('status', 'active')
    .ilike('title', `%${q}%`)
    .limit(10);

  const unique = [...new Set((data ?? []).map((r) => String(r.title)))];
  return ok(c, { items: unique.map((text) => ({ text })), nextCursor: null });
});
