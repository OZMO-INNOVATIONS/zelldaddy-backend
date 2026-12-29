# ZellDaddy — System Architecture

- **Single source of truth**: Supabase PostgreSQL 15+ (PostGIS, `pg_trgm`, `pgcrypto`)
- **Authentication**: Supabase Auth (Phone OTP `+91` via MSG91/Twilio, Google OAuth, Apple OAuth)
- **Authorization**: Strict RLS on every exposed table + private `SECURITY DEFINER` helpers + server-managed `user_roles`
- **Atomic Workflows**: PostgreSQL RPCs (`create_listing_atomic`, `transition_listing_status`, `get_home_feed`, `search_listings`, `start_or_get_chat`, `send_message`, `mark_conversation_read`, `create_offer`, `respond_to_offer`, `settle_verified_payment`, `get_admin_dashboard`)
- **Server-side APIs**: 7 Deno Edge Functions (`create-payment-order`, `verify-payment`, `razorpay-webhook`, `process-refund`, `send-notification`, `admin-actions`, `delete-account`)
- **Realtime**: Postgres Changes on `messages`, `conversations`, `offers`, `notifications`; ephemeral Broadcast for typing indicators
- **Storage**: 4 buckets (`avatars`, `listing-images`, `chat-attachments` [private], `business-assets`)
- **Monetization**: 1st eligible listing free (row-locked `FOR UPDATE`), subsequent listings ₹1 (`100` paise), optional boost ₹19 (`1900` paise) — all read from `platform_settings` on the server.
