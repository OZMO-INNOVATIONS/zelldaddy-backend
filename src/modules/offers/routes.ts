import { Hono } from 'hono';
import { z } from 'zod';
import { getUserSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const createOfferSchema = z
  .object({
    conversationId: z.string().uuid(),
    amountPaise: z.number().int().positive(),
    note: z.string().max(500).optional(),
  })
  .strict();

const counterOfferSchema = z
  .object({
    amountPaise: z.number().int().positive(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const offersRoutes = new Hono<AppEnv>();

offersRoutes.post('/', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = createOfferSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid offer payload', 400);
  }
  const sb = getUserSupabase(user.accessToken);
  const { data, error } = await sb.rpc('create_offer', {
    p_conversation_id: parsed.data.conversationId,
    p_amount_paise: parsed.data.amountPaise,
    p_note: parsed.data.note ?? null,
  });
  if (error) throw new AppError('VALIDATION_ERROR', error.message, 400);
  return ok(c, toCamelCase(data), 'Offer sent', 201);
});

for (const action of ['accept', 'decline'] as const) {
  offersRoutes.post(`/:id/${action}`, requireAuth, async (c) => {
    const user = c.get('user');
    const sb = getUserSupabase(user.accessToken);
    const { data, error } = await sb.rpc('respond_to_offer', {
      p_offer_id: c.req.param('id'),
      p_action: action,
    });
    if (error) throw new AppError('FORBIDDEN', error.message, 403);
    return ok(c, toCamelCase(data), `Offer ${action}ed`);
  });
}

offersRoutes.post('/:id/counter', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = counterOfferSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Valid counter amountPaise required', 400);
  }
  const sb = getUserSupabase(user.accessToken);
  const { data, error } = await sb.rpc('respond_to_offer', {
    p_offer_id: c.req.param('id'),
    p_action: 'counter',
    p_counter_amount_paise: parsed.data.amountPaise,
    p_note: parsed.data.note ?? null,
  });
  if (error) throw new AppError('FORBIDDEN', error.message, 403);
  return ok(c, toCamelCase(data), 'Counter offer sent');
});
