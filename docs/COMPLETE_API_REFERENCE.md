# ZellDaddy — Complete App Integration API Reference

**Version:** `1.0.0`  
**Base URL (Production — Vercel):** `https://zelldaddy-backend.vercel.app/api/v1`  
**Base URL (Local):** `http://localhost:3000/api/v1`  
**Swagger UI:** `https://zelldaddy-backend.vercel.app/docs`  
**WebSocket URL (Chat):** Use **Supabase Realtime** (or Render/Fluid Compute `wss://...`)

Use this single API reference for **Flutter (Android & iOS)**, **Web (Vercel)**, and the **Super Admin Panel**.

---

## Global Conventions

### Headers
```http
Content-Type: application/json
Authorization: Bearer <accessToken>   # Required for all protected routes
```

### Standard Success Response Envelope
```json
{
  "success": true,
  "message": "OK",
  "data": {}
}
```

### Standard Error Response Envelope
```json
{
  "success": false,
  "errorCode": "VALIDATION_ERROR",
  "message": "Clear user-facing error message",
  "requestId": "req-abc123",
  "details": {}
}
```

### Common Error Codes
| HTTP | `errorCode` | Meaning |
|---|---|---|
| `400` | `VALIDATION_ERROR` / `INVALID_REFERENCE` | Bad payload or invalid signature |
| `401` | `UNAUTHORIZED` | Missing, invalid, or expired Bearer token |
| `403` | `FORBIDDEN` | Insufficient role or not resource owner |
| `404` | `NOT_FOUND` | Record does not exist |
| `409` | `CONFLICT` | Duplicate record or already paid |
| `429` | `RATE_LIMITED` | Rate limit exceeded (120 req/min default) |
| `500` | `INTERNAL_ERROR` | Server error |

### Monetary & Date Rules
- **All prices/amounts are integers in paise** (`₹1 = 100`, `₹19 = 1900`, `₹1,000 = 100000`).
- **Display formula:** `rupees = price_paise / 100`.
- **Timestamps:** ISO-8601 UTC (`2026-12-29T14:00:00.000Z`).
- **Supported nearby radii (km):** `5`, `10`, `20`, `50`, `100`.

---

## 1. Health Check

### `GET /health` *(Public)*
Check API and Supabase PostgreSQL connection status.
```json
{
  "success": true,
  "message": "OK",
  "data": {
    "status": "ok",
    "service": "zelldaddy-backend",
    "timestamp": "2026-12-29T14:00:00.000Z",
    "uptimeSeconds": 124,
    "database": { "connected": true, "latencyMs": 14 }
  }
}
```

---

## 2. Authentication (`/auth`)

### `POST /auth/otp/send` *(Public)*
Send SMS OTP to an Indian `+91` mobile number.
```json
// Request
{ "phone": "+919876543210" }

// Response data
{ "sent": true, "phone": "+919876543210" }
```

### `POST /auth/otp/verify` *(Public)*
Verify OTP and receive access + refresh tokens.
```json
// Request
{ "phone": "+919876543210", "token": "123456" }

// Response data
{
  "user": { "id": "uuid", "phone": "+919876543210", "email": null },
  "accessToken": "eyJ...",
  "refreshToken": "abc...",
  "expiresAt": 1798550000
}
```

### `POST /auth/signup` *(Public)*
Email + password signup.
```json
// Request
{ "email": "user@example.com", "password": "strongpassword" }

// Response data
{ "user": { "id": "uuid", "email": "user@example.com" }, "sessionCreated": false }
```

### `POST /auth/login` *(Public)*
Email + password login.
```json
// Request
{ "email": "user@example.com", "password": "strongpassword" }

// Response data
{
  "user": { "id": "uuid", "email": "user@example.com", "phone": null },
  "accessToken": "eyJ...",
  "refreshToken": "abc...",
  "expiresAt": 1798550000
}
```

### `POST /auth/oauth` *(Public)*
Google or Apple Sign-In using native ID token.
```json
// Request
{ "provider": "google", "idToken": "<google_or_apple_id_token>", "nonce": "<optional_for_apple>" }
```
Returns the same `{ user, accessToken, refreshToken, expiresAt }` payload as `/auth/login`.

### `POST /auth/refresh` *(Public)*
Refresh an expired access token.
```json
// Request
{ "refreshToken": "abc..." }

// Response data
{ "accessToken": "eyJ...", "refreshToken": "def...", "expiresAt": 1798553600 }
```

### `GET /auth/me` *(Auth)*
Returns current authenticated user + authoritative roles + profile.

### `POST /auth/logout` *(Auth)*
Invalidates current user session server-side.
```json
{ "loggedOut": true }
```

---

## 3. Users & Profiles (`/users`)

### `GET /users/me` *(Auth)*
Get logged-in user's full profile + `roles[]`.

### `PATCH /users/me` *(Auth)*
Update editable profile fields (server-managed fields like `is_verified`, `free_listing_used`, and roles cannot be changed here).
```json
{
  "fullName": "Rahul Nair",
  "avatarUrl": "https://...",
  "area": "Edappally",
  "city": "Kochi",
  "state": "Kerala",
  "lat": 10.0261,
  "lng": 76.3125,
  "businessName": "Rahul Mobiles",
  "businessDescription": "Trusted used smartphones"
}
```

### `GET /users/me/settings` *(Auth)*
Get user preferences (`preferred_radius_km`, `language`, `show_phone_publicly`, etc.).

### `PATCH /users/me/settings` *(Auth)*
```json
{
  "preferredRadiusKm": 20,
  "language": "en",
  "showPhonePublicly": false,
  "showLastActive": true,
  "marketingOptIn": false
}
```

### `POST /users/me/devices` *(Auth)*
Register/update FCM push notification token.
```json
{
  "fcmToken": "fcm_token_string",
  "platform": "android",
  "deviceName": "Pixel 8",
  "appVersion": "1.0.0"
}
```

### `DELETE /users/me/devices/:id` *(Auth)*
Remove a registered device token (call on logout/device removal).

### `DELETE /users/me` *(Auth)*
Deactivates listings, anonymizes profile, logs audit event, and deletes auth account.

### `GET /users/:id/public` *(Public)*
Get safe public profile (never exposes phone, email, or exact GPS coordinates).

---

## 4. Categories & Public Settings

### `GET /categories` *(Public)*
Returns all 12 active categories with nested `subcategories[]` and `spec_schema`.

### `GET /categories/:id` *(Public)*
Returns one category and its subcategories.

### `GET /settings/public` *(Public)*
Returns server-authoritative public config:
```json
{
  "listing_fee_paise": 100,
  "boost_fee_paise": 1900,
  "boost_duration_hours": 168,
  "listing_expiry_days": 60,
  "max_listing_images": 10,
  "supported_radii_km": [5, 10, 20, 50, 100]
}
```

---

## 5. Listings & Discovery (`/listings`, `/locations`)

### `GET /listings/home` *(Public)*
Consolidated single-call home feed.
**Query params:** `lat`, `lng`, `radiusKm` (default `20`), `limit` (default `12`)
```json
{
  "featured": [],
  "near_you": [],
  "fresh_deals": [],
  "popular_near_you": [],
  "under_1000": [],
  "trusted_sellers": []
}
```

### `GET /listings` *(Public)*
Search & filter active listings with PostGIS distance and cursor pagination.
**Query params:**
- `q` — keyword search
- `categoryId` — UUID
- `subcategoryId` — UUID
- `minPricePaise`, `maxPricePaise` — integer paise
- `condition` — `brand_new | like_new | good | fair | for_parts`
- `verifiedOnly` — `true | false`
- `city` — e.g. `Kochi`
- `lat`, `lng`, `radiusKm` (`5|10|20|50|100`)
- `sort` — `newest | price_asc | price_desc | distance | popular`
- `cursorCreatedAt`, `cursorId` — from previous `next_cursor`
- `limit` — `1..50` (default `20`)

**Response data:**
```json
{
  "items": [],
  "next_cursor": { "created_at": "...", "id": "..." },
  "has_more": true
}
```

### `GET /listings/:id` *(Public)*
Full listing detail with seller summary and ordered `images[]`.

### `GET /listings/me/mine` *(Auth)*
All listings owned by the logged-in user (all statuses).

### `POST /listings` *(Auth)*
Create a listing (Sell Wizard final step). **First listing is automatically free & published** (`FOR UPDATE` row lock prevents race conditions). Subsequent listings return `status: "pending_payment"` and `amount_due_paise: 100`.
```json
// Request
{
  "title": "iPhone 14 Pro 256GB",
  "description": "Mint condition with box and bill",
  "categoryId": "uuid",
  "subcategoryId": "uuid",
  "pricePaise": 5499900,
  "originalPricePaise": 6200000,
  "isNegotiable": true,
  "condition": "like_new",
  "area": "Edappally",
  "city": "Kochi",
  "state": "Kerala",
  "lat": 10.0261,
  "lng": 76.3125,
  "deliveryOption": "pickup_only",
  "specifications": { "brand": "Apple", "storage": "256GB" },
  "images": [
    { "storage_path": "<user_id>/img1.jpg", "public_url": "https://..." }
  ]
}

// Response (1st listing — free)
{
  "listing_id": "uuid",
  "status": "active",
  "is_free_listing": true,
  "requires_payment": false,
  "amount_due_paise": 0,
  "currency": "INR"
}

// Response (2nd+ listing — paid ₹1)
{
  "listing_id": "uuid",
  "status": "pending_payment",
  "is_free_listing": false,
  "requires_payment": true,
  "amount_due_paise": 100,
  "currency": "INR"
}
```

### `PATCH /listings/:id` *(Auth — Owner)*
Update `title`, `description`, `pricePaise`, `isNegotiable`, `condition`, `specifications`.

### `POST /listings/:id/mark-sold` *(Auth — Owner)*
Marks active/paused listing as `sold`.

### `POST /listings/:id/pause` *(Auth — Owner)*
Pauses an active listing.

### `POST /listings/:id/resume` *(Auth — Owner)*
Resumes a paused listing back to `active`.

### `DELETE /listings/:id` *(Auth — Owner)*
Soft-removes the listing (`status = 'removed'`).

### `GET /locations/nearby` *(Public)*
**Query params:** `lat` (required), `lng` (required), `radiusKm` (`5|10|20|50|100`, default `20`), `limit` (default `20`).

---

## 6. Favorites & Seller Following

### `GET /favorites` *(Auth)*
List logged-in user's favorited listings.

### `POST /favorites/:listingId` *(Auth)*
Add favorite (idempotent).

### `DELETE /favorites/:listingId` *(Auth)*
Remove favorite.

### `GET /sellers/:id/listings` *(Public)*
Active listings for a seller.

### `POST /sellers/:id/follow` *(Auth)*
Follow a seller (prevents self-follow).

### `DELETE /sellers/:id/follow` *(Auth)*
Unfollow a seller.

---

## 7. Media / Image Upload (`/media`)

### `POST /media/signed-upload` *(Auth)*
Generate a secure Supabase Storage signed upload URL before calling `POST /listings` or sending chat images.
```json
// Request
{
  "bucket": "listing-images",
  "fileName": "photo.jpg",
  "mimeType": "image/jpeg",
  "sizeBytes": 420000
}

// Response data
{
  "bucket": "listing-images",
  "path": "<user_id>/1798550000-abc123.jpg",
  "signedUrl": "https://...",
  "token": "..."
}
```
Allowed buckets: `avatars`, `listing-images`, `chat-attachments`, `business-assets`.  
Allowed MIME types: `image/jpeg`, `image/png`, `image/webp`, `image/heic`. Max size: `10 MB`.

---

## 8. Chat & Real-time WebSockets (`/chats`, `/ws/chat`)

### `POST /chats/start` *(Auth)*
Creates a conversation for `(listing_id, buyer_id)` or returns the existing one.
```json
{ "listingId": "uuid" }
```

### `GET /chats` *(Auth)*
List current user's conversations with `listing_title`, `last_message_preview`, and `unread_count`.

### `GET /chats/:id/messages` *(Auth — Participant)*
Cursor-paginated message history.  
**Query params:** `before` (ISO timestamp), `limit` (default `30`, max `50`).

### `POST /chats/:id/messages` *(Auth — Participant)*
Send a message (idempotent via `clientMessageId`). Broadcasts `new_message` over WebSocket.
```json
{
  "messageType": "text",
  "body": "Is this still available?",
  "metadata": {},
  "clientMessageId": "uuid-generated-by-app"
}
```

### `POST /chats/:id/read` *(Auth — Participant)*
Resets caller's unread counter for the conversation.

### WebSocket Events (`/ws/chat` — Socket.IO)
Connect with `auth: { token: "<accessToken>" }`.

**Client → Server:**
- `join_conversation` → `{ conversationId }`
- `leave_conversation` → `{ conversationId }`
- `typing` → `{ conversationId, isTyping: true | false }`

**Server → Client:**
- `new_message` → persisted message object
- `offer_update` → created/updated offer object
- `typing` → `{ conversationId, userId, isTyping }`

---

## 9. Offers & Negotiations (`/offers`)

### `POST /offers` *(Auth — Participant)*
Submit an offer in a conversation (expires any previous pending offer by the same sender).
```json
{ "conversationId": "uuid", "amountPaise": 5000000, "note": "Can pick up today" }
```

### `POST /offers/:id/accept` *(Auth — Recipient only)*
Accepts a pending offer.

### `POST /offers/:id/decline` *(Auth — Recipient only)*
Declines a pending offer.

### `POST /offers/:id/counter` *(Auth — Recipient only)*
Marks current offer `countered` and creates a new pending counter-offer.
```json
{ "amountPaise": 5200000, "note": "Best price I can do" }
```

---

## 10. Payments & Boosts (`/payments`)

**Flow:** Never send prices from the app. The backend reads `listing_fee_paise` (`100`) and `boost_fee_paise` (`1900`) directly from `platform_settings`.

### `POST /payments/orders` *(Auth)*
Create a Razorpay order.
```json
// Request
{
  "purpose": "listing_fee",   // or "listing_boost"
  "listingId": "uuid",
  "idempotencyKey": "optional-client-key"
}

// Response data
{
  "orderId": "uuid",
  "razorpayOrderId": "order_Pxyz123",
  "razorpayKeyId": "rzp_test_xxx",
  "amountPaise": 100,
  "currency": "INR",
  "purpose": "listing_fee",
  "receiptRef": "ZD-LF-...",
  "reused": false
}
```

### `POST /payments/verify` *(Auth)*
Call after Razorpay Checkout succeeds. Server verifies HMAC-SHA256 signature and atomically activates the listing or boost.
```json
{
  "razorpayOrderId": "order_Pxyz123",
  "razorpayPaymentId": "pay_Pxyz456",
  "razorpaySignature": "hex_signature_from_razorpay",
  "method": "upi"
}
```

### `POST /payments/webhook` *(Razorpay Webhook — `x-razorpay-signature`)*
Raw-body HMAC-SHA256 verified webhook endpoint for `payment.captured`, `order.paid`, and `payment.failed`.

### `GET /payments/history` *(Auth)*
Current user's transactions joined with `receipt_number`.

### `GET /payments/:id` *(Auth — Owner)*
Single payment record.

---

## 11. Notifications & Reports

### `GET /notifications` *(Auth)*
Latest 50 notifications for the current user.

### `POST /notifications/:id/read` *(Auth)*
Mark one notification read.

### `POST /notifications/read-all` *(Auth)*
Mark all unread notifications read.

### `POST /reports` *(Auth)*
Submit a moderation report.
```json
{
  "targetType": "listing",   // listing | user | conversation | message
  "targetId": "uuid",
  "reason": "Counterfeit item",
  "details": "Optional details"
}
```

---

## 12. Admin Panel APIs (`/admin`, Roles: `moderator` | `super_admin`)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/admin/dashboard` | Totals: users, active/pending/sold listings, revenue paise, open reports |
| `GET` | `/admin/users?limit=50&offset=0` | Paginated user list |
| `GET` | `/admin/listings?status=pending_review&limit=50` | Filter listings by status |
| `GET` | `/admin/payments?limit=50` | Recent payment transactions |
| `GET` | `/admin/reports?status=open` | Reports queue |
| `PATCH` | `/admin/listings/:id/moderate` | Body: `{ status: "active"|"removed"|"paused"|"pending_review", reason? }` |
| `PATCH` | `/admin/users/:id/status` | Body: `{ status: "active"|"suspended"|"banned", reason? }` |

---

## 13. Super Admin APIs (`/super-admin`, Role: `super_admin` only)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/super-admin/settings` | List all `platform_settings` |
| `PATCH` | `/super-admin/settings/:key` | Update pricing/config e.g. `{ "value": 100 }` (audited) |
| `GET` | `/super-admin/audit-logs?limit=50&offset=0` | Immutable audit history |
