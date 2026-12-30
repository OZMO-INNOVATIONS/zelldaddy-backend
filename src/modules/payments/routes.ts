import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { getEnv } from '../../config/env.js';
import { getSecretSupabase } from '../../config/supabase.js';
import { toCamelCase } from '../../lib/camel.js';
import { verifyRazorpayCheckoutSignature, verifyRawWebhookSignature } from '../../lib/crypto.js';
import { ok } from '../../lib/envelope.js';
import { AppError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { requireAuth } from '../../middleware/auth.js';

const createOrderSchema = z
  .object({
    purpose: z.enum(['listing_fee', 'listing_boost']),
    listingId: z.string().uuid(),
    idempotencyKey: z.string().max(128).optional(),
  })
  .strict();

const verifySchema = z
  .object({
    razorpayOrderId: z.string().min(1),
    razorpayPaymentId: z.string().min(1),
    razorpaySignature: z.string().min(1),
    method: z.string().max(40).optional(),
  })
  .strict();

export const paymentsRoutes = new Hono<AppEnv>();

paymentsRoutes.post('/orders', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = createOrderSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid order payload', 400);
  }
  const env = getEnv();
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError('INTERNAL_ERROR', 'Razorpay credentials not configured', 500);
  }

  const sb = getSecretSupabase();
  const { data: listing } = await sb
    .from('listings')
    .select('id, seller_id, status, title')
    .eq('id', parsed.data.listingId)
    .maybeSingle();

  if (!listing) throw new AppError('NOT_FOUND', 'Listing not found', 404);
  if (listing.seller_id !== user.id) throw new AppError('FORBIDDEN', 'Not listing owner', 403);
  if (parsed.data.purpose === 'listing_fee' && listing.status !== 'pending_payment') {
    throw new AppError('CONFLICT', 'Listing does not require a listing fee payment', 409);
  }
  if (parsed.data.purpose === 'listing_boost' && listing.status !== 'active') {
    throw new AppError('CONFLICT', 'Only active listings can be boosted', 409);
  }

  const idemKey =
    c.req.header('idempotency-key') ||
    parsed.data.idempotencyKey ||
    `${user.id}:${parsed.data.purpose}:${parsed.data.listingId}`;

  const { data: existing } = await sb
    .from('payment_orders')
    .select('*')
    .eq('idempotency_key', idemKey)
    .maybeSingle();

  if (existing && existing.status === 'created' && existing.razorpay_order_id) {
    return ok(c, {
      orderId: existing.id,
      razorpayOrderId: existing.razorpay_order_id,
      razorpayKeyId: env.RAZORPAY_KEY_ID,
      amountPaise: existing.amount_paise,
      currency: existing.currency,
      purpose: existing.purpose,
      receiptRef: existing.receipt_ref,
      reused: true,
    });
  }
  if (existing && existing.status === 'success') {
    throw new AppError('CONFLICT', 'This order has already been paid', 409);
  }

  const settingKey = parsed.data.purpose === 'listing_fee' ? 'listing_fee_paise' : 'boost_fee_paise';
  const fallback = parsed.data.purpose === 'listing_fee' ? 100 : 1900;
  const { data: setting } = await sb
    .from('platform_settings')
    .select('value')
    .eq('key', settingKey)
    .maybeSingle();
  const amountPaise = Number(setting?.value ?? fallback);

  const receiptRef = `ZD_TXN_${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`;
  const rzpResp = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: receiptRef,
      notes: { userId: user.id, listingId: parsed.data.listingId, purpose: parsed.data.purpose },
    }),
  });
  if (!rzpResp.ok) {
    throw new AppError('INTERNAL_ERROR', 'Payment gateway unavailable', 500);
  }
  const rzpOrder = (await rzpResp.json()) as { id: string };

  const { data: orderRow, error: insErr } = await sb
    .from('payment_orders')
    .insert({
      receipt_ref: receiptRef,
      user_id: user.id,
      listing_id: parsed.data.listingId,
      purpose: parsed.data.purpose,
      amount_paise: amountPaise,
      currency: 'INR',
      razorpay_order_id: rzpOrder.id,
      status: 'created',
      idempotency_key: idemKey,
    })
    .select('*')
    .single();
  if (insErr) throw new AppError('INTERNAL_ERROR', 'Could not persist payment order', 500);

  return ok(
    c,
    {
      orderId: orderRow.id,
      razorpayOrderId: rzpOrder.id,
      razorpayKeyId: env.RAZORPAY_KEY_ID,
      amountPaise,
      currency: 'INR',
      purpose: parsed.data.purpose,
      receiptRef,
      reused: false,
    },
    'Payment order created',
    201,
  );
});

paymentsRoutes.post('/verify', requireAuth, async (c) => {
  const user = c.get('user');
  const parsed = verifySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Invalid payment verification payload', 400);
  }
  const env = getEnv();
  if (!env.RAZORPAY_KEY_SECRET) {
    throw new AppError('INTERNAL_ERROR', 'Razorpay verification not configured', 500);
  }

  const sb = getSecretSupabase();
  const { data: order } = await sb
    .from('payment_orders')
    .select('id, user_id')
    .eq('razorpay_order_id', parsed.data.razorpayOrderId)
    .maybeSingle();

  if (!order) throw new AppError('NOT_FOUND', 'Payment order not found', 404);
  if (order.user_id !== user.id) throw new AppError('FORBIDDEN', 'Order does not belong to you', 403);

  const valid = verifyRazorpayCheckoutSignature(
    parsed.data.razorpayOrderId,
    parsed.data.razorpayPaymentId,
    parsed.data.razorpaySignature,
    env.RAZORPAY_KEY_SECRET,
  );
  if (!valid) throw new AppError('VALIDATION_ERROR', 'Invalid payment signature', 400);

  const { data, error } = await sb.rpc('settle_verified_payment', {
    p_razorpay_order_id: parsed.data.razorpayOrderId,
    p_razorpay_payment_id: parsed.data.razorpayPaymentId,
    p_method: parsed.data.method ?? null,
    p_gateway_metadata: { source: 'hono_verify' },
  });
  if (error) throw new AppError('INTERNAL_ERROR', 'Failed to finalize payment', 500);
  return ok(c, toCamelCase(data), 'Payment verified successfully');
});

paymentsRoutes.post('/webhook', async (c) => {
  const env = getEnv();
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw new AppError('INTERNAL_ERROR', 'Webhook secret not configured', 500);
  }
  const rawBody = await c.req.text();
  const sig = c.req.header('x-razorpay-signature') ?? '';
  if (!sig || !verifyRawWebhookSignature(rawBody, sig, env.RAZORPAY_WEBHOOK_SECRET)) {
    throw new AppError('UNAUTHORIZED', 'Invalid webhook signature', 401);
  }

  const payload = JSON.parse(rawBody) as {
    event?: string;
    created_at?: number;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; method?: string } };
      order?: { entity?: { id?: string } };
    };
  };
  const eventType = payload.event ?? 'unknown';
  const entity = payload.payload?.payment?.entity;
  const orderId = entity?.order_id ?? payload.payload?.order?.entity?.id ?? null;
  const paymentId = entity?.id ?? null;
  const eventId =
    c.req.header('x-razorpay-event-id') ??
    `${eventType}:${orderId ?? ''}:${paymentId ?? ''}:${payload.created_at ?? ''}`;

  const sb = getSecretSupabase();
  const { data: existing } = await sb
    .from('payment_webhook_events')
    .select('processed')
    .eq('event_id', eventId)
    .maybeSingle();
  if (existing?.processed) {
    return ok(c, { status: 'duplicate_ignored', eventId });
  }
  if (!existing) {
    await sb.from('payment_webhook_events').insert({
      event_id: eventId,
      event_type: eventType,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      payload,
      signature_verified: true,
      processed: false,
    });
  }

  if ((eventType === 'payment.captured' || eventType === 'order.paid') && orderId && paymentId) {
    await sb.rpc('settle_verified_payment', {
      p_razorpay_order_id: orderId,
      p_razorpay_payment_id: paymentId,
      p_method: entity?.method ?? null,
      p_gateway_metadata: { source: 'webhook', eventId },
    });
  } else if (eventType === 'payment.failed' && orderId) {
    await sb
      .from('payment_orders')
      .update({ status: 'failed' })
      .eq('razorpay_order_id', orderId)
      .neq('status', 'success');
  }

  await sb
    .from('payment_webhook_events')
    .update({ processed: true, processed_at: new Date().toISOString() })
    .eq('event_id', eventId);

  return ok(c, { status: 'processed', eventId });
});

paymentsRoutes.get('/history', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data, error } = await sb
    .from('payments')
    .select('id, transaction_ref, listing_id, purpose, amount_paise, currency, status, method, verified_at, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load payment history', 500);
  return ok(c, { items: toCamelCase(data ?? []), nextCursor: null });
});

paymentsRoutes.get('/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const sb = getSecretSupabase();
  const { data } = await sb
    .from('payments')
    .select('id, transaction_ref, listing_id, purpose, amount_paise, currency, status, method, verified_at, created_at')
    .eq('id', c.req.param('id'))
    .eq('user_id', user.id)
    .maybeSingle();
  if (!data) throw new AppError('NOT_FOUND', 'Payment not found', 404);
  return ok(c, toCamelCase(data));
});
