import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyRazorpayCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string,
): boolean {
  const expected = hmacSha256Hex(secret, `${orderId}|${paymentId}`);
  return timingSafeEqualStr(expected, signature);
}

export function verifyRawWebhookSignature(
  rawBody: string,
  signature: string,
  secret: string,
): boolean {
  const expected = hmacSha256Hex(secret, rawBody);
  return timingSafeEqualStr(expected, signature);
}

export function hashPhone(phoneE164: string): string {
  return createHash('sha256').update(`zd_phone:${phoneE164}`).digest('hex');
}

export function isValidIndianMobile(mobile: string): boolean {
  return /^[6-9]\d{9}$/.test(mobile);
}

export function toIndianE164(mobile: string): string {
  const normalized = mobile.replace(/^\+91/, '').trim();
  return `+91${normalized}`;
}
