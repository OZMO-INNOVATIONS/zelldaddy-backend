import { describe, expect, it } from 'vitest';
import { app } from '../../src/index.js';
import { toCamelCase } from '../../src/lib/camel.js';
import {
  hashPhone,
  hmacSha256Hex,
  isValidIndianMobile,
  toIndianE164,
  verifyRazorpayCheckoutSignature,
  verifyRawWebhookSignature,
} from '../../src/lib/crypto.js';
import { buildPage, decodeCursor, encodeCursor } from '../../src/lib/pagination.js';

describe('ZellDaddy Hono API core', () => {
  it('GET /api/v1/health returns standard success envelope', async () => {
    const res = await app.request('/api/v1/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; message: string; data: { status: string; runtime: string } };
    expect(body.success).toBe(true);
    expect(body.message).toBe('OK');
    expect(body.data.status).toBe('ok');
    expect(body.data.runtime).toBe('hono');
  });

  it('OPTIONS preflight returns 204 with CORS headers for Super Admin', async () => {
    const res = await app.request('/api/v1/auth/login', {
      method: 'OPTIONS',
      headers: { origin: 'https://zelldaddy-super-admin.vercel.app' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://zelldaddy-super-admin.vercel.app');
  });

  it('GET /api/v1/openapi.json returns OpenAPI 3.1 spec', async () => {
    const res = await app.request('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/listings']).toBeDefined();
    expect(spec.paths['/hooks/supabase/send-sms']).toBeDefined();
  });

  it('unknown route returns standard 404 error envelope', async () => {
    const res = await app.request('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { success: boolean; errorCode: string; requestId: string };
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe('NOT_FOUND');
    expect(body.requestId).toBeTruthy();
  });

  it('rejects unauthenticated access to protected route with 401 UNAUTHORIZED', async () => {
    const res = await app.request('/api/v1/users/me');
    expect(res.status).toBe(401);
    const body = (await res.json()) as { success: boolean; errorCode: string };
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe('UNAUTHORIZED');
  });
});

describe('Crypto, validation, pagination, and camelCase helpers', () => {
  it('validates Indian mobiles and converts to E.164', () => {
    expect(isValidIndianMobile('9876543210')).toBe(true);
    expect(isValidIndianMobile('5123456789')).toBe(false);
    expect(toIndianE164('9876543210')).toBe('+919876543210');
    expect(hashPhone('+919876543210')).toHaveLength(64);
  });

  it('verifies Razorpay checkout and webhook HMAC signatures safely', () => {
    const secret = 'rzp_test_secret';
    const sig = hmacSha256Hex(secret, 'order_1|pay_1');
    expect(verifyRazorpayCheckoutSignature('order_1', 'pay_1', sig, secret)).toBe(true);
    expect(verifyRazorpayCheckoutSignature('order_1', 'pay_tampered', sig, secret)).toBe(false);

    const raw = JSON.stringify({ event: 'payment.captured' });
    const whSig = hmacSha256Hex('whsec_1', raw);
    expect(verifyRawWebhookSignature(raw, whSig, 'whsec_1')).toBe(true);
    expect(verifyRawWebhookSignature(raw + ' ', whSig, 'whsec_1')).toBe(false);
  });

  it('converts snake_case objects deeply to camelCase', () => {
    expect(toCamelCase({ price_paise: 100, seller_info: { full_name: 'A' } })).toEqual({
      pricePaise: 100,
      sellerInfo: { fullName: 'A' },
    });
  });

  it('encodes/decodes keyset pagination cursors accurately', () => {
    const c = encodeCursor({ createdAt: '2026-12-30T00:00:00.000Z', id: 'abc' });
    expect(decodeCursor(c)).toEqual({ createdAt: '2026-12-30T00:00:00.000Z', id: 'abc' });
    const page = buildPage(
      [
        { id: '1', createdAt: '2026-12-30T00:00:03.000Z' },
        { id: '2', createdAt: '2026-12-30T00:00:02.000Z' },
        { id: '3', createdAt: '2026-12-30T00:00:01.000Z' },
      ],
      2,
    );
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeTruthy();
  });
});
