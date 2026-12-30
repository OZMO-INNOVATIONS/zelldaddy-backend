import { Hono } from 'hono';
import { getEnv } from '../../config/env.js';
import { verifyRawWebhookSignature } from '../../lib/crypto.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { AppEnv } from '../../lib/types.js';

export const hooksRoutes = new Hono<AppEnv>();

// Supabase Send SMS Hook -> MSG91 DLT-approved template delivery
hooksRoutes.post('/supabase/send-sms', async (c) => {
  const env = getEnv();
  if (!env.SUPABASE_SEND_SMS_HOOK_SECRET) {
    throw new AppError('INTERNAL_ERROR', 'SMS hook secret is not configured', 500);
  }
  const rawBody = await c.req.text();
  const sig = c.req.header('x-supabase-signature') ?? '';
  if (!sig || !verifyRawWebhookSignature(rawBody, sig, env.SUPABASE_SEND_SMS_HOOK_SECRET)) {
    throw new AppError('UNAUTHORIZED', 'Invalid SMS hook signature', 401);
  }

  const payload = JSON.parse(rawBody) as {
    user?: { phone?: string };
    sms?: { otp?: string };
  };
  const phone = payload.user?.phone;
  const otp = payload.sms?.otp;
  if (!phone || !otp) {
    throw new AppError('VALIDATION_ERROR', 'Missing phone or OTP in hook payload', 400);
  }

  if (!env.MSG91_AUTH_KEY || !env.MSG91_TEMPLATE_ID) {
    throw new AppError('INTERNAL_ERROR', 'MSG91 credentials are not configured', 500);
  }

  const mobile = phone.replace(/^\+/, '');
  const resp = await fetch('https://control.msg91.com/api/v5/otp', {
    method: 'POST',
    headers: {
      authkey: env.MSG91_AUTH_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      template_id: env.MSG91_TEMPLATE_ID,
      mobile,
      otp,
      sender: env.MSG91_SENDER_ID,
    }),
  });

  if (!resp.ok) {
    logger.error('msg91_send_failed', { status: resp.status });
    throw new AppError('INTERNAL_ERROR', 'Failed to deliver SMS OTP', 500);
  }

  logger.info('sms_otp_dispatched', { provider: 'msg91' });
  return ok(c, { sent: true });
});
