# ZellDaddy — Payment & Monetization Flow (Razorpay)

## Pricing (Authoritative Server-Side)
Stored in `public.platform_settings`:
- `listing_fee_paise`: `100` (₹1) — 2nd and subsequent listings
- `boost_fee_paise`: `1900` (₹19) — optional 7-day featured boost (`168` hours)

## Sequence
1. **First listing**: `create_listing_atomic` locks `profiles` row (`FOR UPDATE`), sets `free_listing_used = true`, publishes listing immediately (`active` or `pending_review`). Concurrent calls cannot claim two free listings.
2. **Subsequent listing**: `create_listing_atomic` creates listing in `pending_payment` and returns `amount_due_paise: 100`.
3. **Order creation**: Flutter calls `POST /functions/v1/create-payment-order` with `{ purpose, listing_id, idempotency_key }`. Server reads fee from `platform_settings` and creates a Razorpay order.
4. **Checkout verification**: Flutter sends `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }` to `verify-payment`. Server checks HMAC-SHA256 in constant time and calls `settle_verified_payment`.
5. **Webhook reconciliation**: Razorpay calls `POST /functions/v1/razorpay-webhook` (`--no-verify-jwt`). Server verifies `x-razorpay-signature` against the **raw** request body, deduplicates via `payment_webhook_events.event_id`, and calls `settle_verified_payment` idempotently.
6. **Settlement**: Marks order `success`, inserts `payments` + `transaction_receipts`, activates listing or creates `listing_boosts` + sets `is_featured = true`, and inserts user notification.
