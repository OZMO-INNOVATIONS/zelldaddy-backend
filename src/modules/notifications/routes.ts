import { Hono } from 'hono';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

export const notificationsRoutes = new Hono<AppEnv>();

notificationsRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('notifications')
    .select('id, type, title, body, data, is_read, read_at, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not fetch notifications', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

notificationsRoutes.post('/read-all', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  await sb
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('user_id', user.id)
    .eq('is_read', false);
  return ok(c, { markedAllRead: true });
});

notificationsRoutes.post('/:id/read', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  await sb
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', c.req.param('id'))
    .eq('user_id', user.id);
  return ok(c, { read: true });
});
