import { Hono } from 'hono';
import { z } from 'zod';
import { getUserSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const startChatSchema = z.object({ listingId: z.string().uuid() }).strict();
const sendMessageSchema = z
  .object({
    messageType: z.enum(['text', 'image', 'offer', 'location', 'system']).default('text'),
    body: z.string().max(2000).optional(),
    metadata: z.record(z.unknown()).default({}),
    clientMessageId: z.string().max(128).optional(),
  })
  .strict();

export const chatsRoutes = new Hono<AppEnv>();

chatsRoutes.post('/start', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = startChatSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Valid listingId required', 400);

  const sb = getUserSupabase(user.accessToken);
  const { data, error } = await sb.rpc('start_or_get_chat', { p_listing_id: parsed.data.listingId });
  if (error) throw new AppError('VALIDATION_ERROR', error.message, 400);
  return ok(c, toCamelCase(data));
});

chatsRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const filter = c.req.query('filter') || 'all';
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 50);
  const sb = getUserSupabase(user.accessToken);
  const { data, error } = await sb.rpc('get_my_conversations', {
    p_filter: filter,
    p_limit: limit,
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load conversations', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

chatsRoutes.post('/read-all', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getUserSupabase(user.accessToken);
  const { error } = await sb.rpc('mark_all_conversations_read');
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not mark conversations read', 500);
  return ok(c, { markedAllRead: true });
});

chatsRoutes.get('/:id/messages', requireAuth, async (c) => {
  const user = c.get('user');
  const before = c.req.query('before');
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '30'), 1), 50);
  const sb = getUserSupabase(user.accessToken);
  let query = sb
    .from('messages')
    .select('id, conversation_id, sender_id, message_type, body, metadata, client_message_id, created_at')
    .eq('conversation_id', c.req.param('id'))
    .order('created_at', { ascending: false })
    .limit(limit);

  if (before) query = query.lt('created_at', before);
  const { data, error } = await query;
  if (error) throw new AppError('FORBIDDEN', 'Cannot access conversation messages', 403);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

chatsRoutes.post('/:id/messages', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = sendMessageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid message', 400);
  }
  const sb = getUserSupabase(user.accessToken);
  const { data, error } = await sb.rpc('send_message', {
    p_conversation_id: c.req.param('id'),
    p_message_type: parsed.data.messageType,
    p_body: parsed.data.body ?? null,
    p_metadata: parsed.data.metadata,
    p_client_message_id: parsed.data.clientMessageId ?? null,
  });
  if (error) throw new AppError('VALIDATION_ERROR', error.message, 400);
  return ok(c, toCamelCase(data), 'Message sent', 201);
});

chatsRoutes.post('/:id/read', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getUserSupabase(user.accessToken);
  const { error } = await sb.rpc('mark_conversation_read', { p_conversation_id: c.req.param('id') });
  if (error) throw new AppError('FORBIDDEN', 'Cannot mark conversation read', 403);
  return ok(c, { read: true });
});
