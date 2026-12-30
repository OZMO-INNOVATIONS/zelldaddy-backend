import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { getSecretSupabase } from '../../config/supabase.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const signedUploadSchema = z
  .object({
    bucket: z.enum(['avatars', 'listing-images', 'chat-attachments', 'business-assets']),
    fileName: z.string().min(1).max(160),
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic']),
    sizeBytes: z.number().int().positive().max(10_485_760, 'File size cannot exceed 10 MB'),
  })
  .strict();

export const mediaRoutes = new Hono<AppEnv>();

mediaRoutes.post('/signed-upload', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = signedUploadSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid upload request', 400);
  }

  const ext = parsed.data.fileName.split('.').pop()?.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
  const path = `${user.id}/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const sb = getSecretSupabase();
  const { data, error } = await sb.storage.from(parsed.data.bucket).createSignedUploadUrl(path);
  if (error || !data) {
    throw new AppError('INTERNAL_ERROR', 'Could not generate upload URL', 500);
  }

  return ok(c, {
    bucket: parsed.data.bucket,
    path,
    signedUrl: data.signedUrl,
    token: data.token,
  });
});
