import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

function hmacSha256Hex(secret, message) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

test('Razorpay checkout signature verification passes for valid signature', () => {
  const secret = 'rzp_test_secret_123';
  const orderId = 'order_ABC123';
  const paymentId = 'pay_XYZ789';
  const validSig = hmacSha256Hex(secret, `${orderId}|${paymentId}`);

  const computed = hmacSha256Hex(secret, `${orderId}|${paymentId}`);
  assert.equal(timingSafeEqualHex(computed, validSig), true);
});

test('Razorpay checkout signature verification rejects tampered payment ID', () => {
  const secret = 'rzp_test_secret_123';
  const orderId = 'order_ABC123';
  const validSig = hmacSha256Hex(secret, `${orderId}|pay_ORIGINAL`);
  const tamperedComputed = hmacSha256Hex(secret, `${orderId}|pay_TAMPERED`);

  assert.equal(timingSafeEqualHex(tamperedComputed, validSig), false);
});

test('Razorpay webhook signature verifies exact raw body', () => {
  const webhookSecret = 'whsec_test_999';
  const rawBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } } });
  const headerSig = hmacSha256Hex(webhookSecret, rawBody);

  assert.equal(timingSafeEqualHex(hmacSha256Hex(webhookSecret, rawBody), headerSig), true);
  assert.equal(timingSafeEqualHex(hmacSha256Hex(webhookSecret, rawBody + ' '), headerSig), false);
});
