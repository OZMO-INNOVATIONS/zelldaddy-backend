import { Hono } from 'hono';
import { z } from 'zod';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const reportSchema = z
  .object({
    targetType: z.enum(['listing', 'user', 'conversation', 'message']),
    targetId: z.string().uuid(),
    reason: z.string().min(3).max(100),
    details: z.string().max(1500).optional(),
  })
  .strict();

export const reportsRoutes = new Hono<AppEnv>();

reportsRoutes.post('/', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = reportSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid report payload', 400);
  }
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('reports')
    .insert({
      reporter_id: user.id,
      target_type: parsed.data.targetType,
      target_id: parsed.data.targetId,
      reason: parsed.data.reason,
      details: parsed.data.details ?? null,
    })
    .select('id, target_type, target_id, status, created_at')
    .single();
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not submit report', 500);
  return ok(c, toCamelCase(data), 'Report submitted successfully', 201);
});
