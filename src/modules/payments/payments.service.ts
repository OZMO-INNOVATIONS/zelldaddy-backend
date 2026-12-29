import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DatabaseService } from '../../database/database.service';
import { logger } from '../../common/logger';

export type PaymentPurpose = 'listing_fee' | 'listing_boost';

@Injectable()
export class PaymentsService {
  constructor(private readonly db: DatabaseService) {}

  hmacSha256Hex(secret: string, message: string): string {
    return crypto.createHmac('sha256', secret).update(message).digest('hex');
  }

  timingSafeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const bufA = Buffer.from(a.toLowerCase(), 'utf8');
    const bufB = Buffer.from(b.toLowerCase(), 'utf8');
    return crypto.timingSafeEqual(bufA, bufB);
  }

  async createOrder(userId: string, purpose: PaymentPurpose, listingId: string, idempotencyKey?: string) {
    const lRes = await this.db.query(
      'SELECT id, seller_id, status, title FROM public.listings WHERE id = $1',
      [listingId],
    );
    const listing = lRes.rows[0];
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.seller_id !== userId) throw new ForbiddenException('You do not own this listing');
    if (purpose === 'listing_fee' && listing.status !== 'pending_payment') {
      throw new ConflictException('Listing does not require a listing fee payment');
    }
    if (purpose === 'listing_boost' && listing.status !== 'active') {
      throw new ConflictException('Only active listings can be boosted');
    }

    const idemKey = idempotencyKey?.trim() || `${userId}:${purpose}:${listingId}`;
    const existing = await this.db.query(
      'SELECT * FROM public.payment_orders WHERE idempotency_key = $1',
      [idemKey],
    );
    if (existing.rows[0]) {
      const order = existing.rows[0];
      if (order.status === 'success') throw new ConflictException('This order has already been paid');
      if (order.status === 'created' && order.razorpay_order_id) {
        return {
          orderId: order.id,
          razorpayOrderId: order.razorpay_order_id,
          razorpayKeyId: process.env.RAZORPAY_KEY_ID,
          amountPaise: Number(order.amount_paise),
          currency: order.currency,
          purpose: order.purpose,
          receiptRef: order.receipt_ref,
          reused: true,
        };
      }
    }

    const settingKey = purpose === 'listing_fee' ? 'listing_fee_paise' : 'boost_fee_paise';
    const fallback = purpose === 'listing_fee' ? Number(process.env.DEFAULT_LISTING_FEE_PAISE ?? 100) : Number(process.env.DEFAULT_BOOST_FEE_PAISE ?? 1900);
    const sRes = await this.db.query('SELECT value FROM public.platform_settings WHERE key = $1', [settingKey]);
    const amountPaise = Number(sRes.rows[0]?.value ?? fallback);

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      throw new ServiceUnavailableException('Razorpay credentials are not configured on server');
    }

    const receiptRef = `ZD-${purpose === 'listing_fee' ? 'LF' : 'BS'}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

    const rzpResp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: receiptRef,
        notes: { user_id: userId, listing_id: listingId, purpose },
      }),
    });

    if (!rzpResp.ok) {
      logger.error({ status: rzpResp.status }, 'Razorpay order creation failed');
      throw new ServiceUnavailableException('Payment gateway unavailable');
    }
    const rzpOrder = (await rzpResp.json()) as { id: string };

    const inserted = await this.db.query(
      `INSERT INTO public.payment_orders
         (receipt_ref, user_id, listing_id, purpose, amount_paise, currency, razorpay_order_id, status, idempotency_key, metadata)
       VALUES ($1,$2,$3,$4,$5,'INR',$6,'created',$7,$8)
       RETURNING id`,
      [receiptRef, userId, listingId, purpose, amountPaise, rzpOrder.id, idemKey, JSON.stringify({ title: listing.title })],
    );

    return {
      orderId: inserted.rows[0].id,
      razorpayOrderId: rzpOrder.id,
      razorpayKeyId: keyId,
      amountPaise,
      currency: 'INR',
      purpose,
      receiptRef,
      reused: false,
    };
  }

  async verifyCheckout(userId: string, razorpayOrderId: string, razorpayPaymentId: string, signature: string, method?: string) {
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) throw new ServiceUnavailableException('Razorpay verification not configured');

    const orderRes = await this.db.query(
      'SELECT id, user_id FROM public.payment_orders WHERE razorpay_order_id = $1',
      [razorpayOrderId],
    );
    if (!orderRes.rows[0]) throw new NotFoundException('Payment order not found');
    if (orderRes.rows[0].user_id !== userId) throw new ForbiddenException('Order does not belong to you');

    const expected = this.hmacSha256Hex(keySecret, `${razorpayOrderId}|${razorpayPaymentId}`);
    if (!this.timingSafeEqualHex(expected, signature)) {
      throw new BadRequestException('Invalid Razorpay payment signature');
    }

    const settled = await this.db.query(
      'SELECT public.settle_verified_payment($1,$2,$3,$4) AS result',
      [razorpayOrderId, razorpayPaymentId, method ?? null, JSON.stringify({ source: 'render_api_verify' })],
    );
    return settled.rows[0]?.result;
  }

  async handleWebhook(rawBody: string, signatureHeader: string, eventIdHeader?: string) {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) throw new ServiceUnavailableException('Webhook secret not configured');
    if (!signatureHeader) throw new BadRequestException('Missing x-razorpay-signature header');

    const expected = this.hmacSha256Hex(webhookSecret, rawBody);
    if (!this.timingSafeEqualHex(expected, signatureHeader)) {
      throw new BadRequestException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody);
    const eventType = String(payload?.event ?? 'unknown');
    const entity = payload?.payload?.payment?.entity;
    const orderId = entity?.order_id ?? payload?.payload?.order?.entity?.id ?? null;
    const paymentId = entity?.id ?? null;
    const eventId = eventIdHeader || `${eventType}:${orderId ?? ''}:${paymentId ?? ''}:${payload?.created_at ?? ''}`;

    const existing = await this.db.query(
      'SELECT processed FROM public.payment_webhook_events WHERE event_id = $1',
      [eventId],
    );
    if (existing.rows[0]?.processed) return { status: 'duplicate_ignored', eventId };

    if (!existing.rows[0]) {
      await this.db.query(
        `INSERT INTO public.payment_webhook_events
           (event_id, event_type, razorpay_order_id, razorpay_payment_id, payload, signature_verified, processed)
         VALUES ($1,$2,$3,$4,$5,true,false)`,
        [eventId, eventType, orderId, paymentId, JSON.stringify(payload)],
      );
    }

    if ((eventType === 'payment.captured' || eventType === 'order.paid') && orderId && paymentId) {
      await this.db.query(
        'SELECT public.settle_verified_payment($1,$2,$3,$4)',
        [orderId, paymentId, entity?.method ?? null, JSON.stringify({ source: 'webhook', eventId })],
      );
    } else if (eventType === 'payment.failed' && orderId) {
      await this.db.query(
        "UPDATE public.payment_orders SET status = 'failed' WHERE razorpay_order_id = $1 AND status <> 'success'",
        [orderId],
      );
    }

    await this.db.query(
      'UPDATE public.payment_webhook_events SET processed = true, processed_at = now() WHERE event_id = $1',
      [eventId],
    );
    return { status: 'processed', eventId };
  }
}
