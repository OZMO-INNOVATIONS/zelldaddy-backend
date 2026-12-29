# ZellDaddy — Production Supabase Backend

Complete, production-grade Supabase backend for **ZellDaddy** (hyperlocal C2C and verified business marketplace) powering Android, iOS, Web, and the Super Admin Panel.

## Stack

- **Database**: Supabase PostgreSQL 15+ with PostGIS, `pg_trgm`, `pgcrypto`
- **Auth**: Supabase Auth (Phone OTP `+91`, Google, Apple)
- **Security**: Strict Row Level Security (RLS) on every exposed table + private `SECURITY DEFINER` helpers + server-side role checks
- **Atomic Business Logic**: PostgreSQL RPC functions (first-free-listing concurrency lock, offer transitions, home feed, nearby search, read receipts, admin analytics)
- **Server-Side APIs**: Supabase Edge Functions (Razorpay order/verify/webhook/refund, FCM push notifications, privileged admin actions, account deletion)
- **Realtime**: Supabase Realtime (messages, conversations, offers) + ephemeral Broadcast typing indicators
- **Storage**: Supabase Storage (`avatars`, `listing-images`, `chat-attachments`, `business-assets`)
- **API Spec**: OpenAPI 3.1 (`openapi/zelldaddy-api-v1.yaml`)
- **Flutter Integration**: Typed Dart repositories, services, and Riverpod providers live in the Flutter app at `../zelldaddy/lib/core/backend/`

## Quick Start

1. Link your Supabase project:
   ```bash
   supabase login
   supabase link --project-ref <your-project-ref>
   ```
2. Push migrations and seed data:
   ```bash
   supabase db push
   supabase db execute --file supabase/seed.sql
   ```
3. Set Edge Function secrets (see [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md)):
   ```bash
   supabase secrets set --env-file .env
   ```
4. Deploy Edge Functions:
   ```bash
   supabase functions deploy create-payment-order
   supabase functions deploy verify-payment
   supabase functions deploy razorpay-webhook --no-verify-jwt
   supabase functions deploy process-refund
   supabase functions deploy send-notification
   supabase functions deploy admin-actions
   supabase functions deploy delete-account
   ```

## Documentation

See the [`docs/`](docs/) directory:
- [Audit Report](docs/AUDIT_REPORT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [API Documentation](docs/API_DOCUMENTATION.md)
- [RLS & Security](docs/RLS_SECURITY.md)
- [Edge Functions](docs/EDGE_FUNCTIONS.md)
- [Payment Flow](docs/PAYMENT_FLOW.md)
- [Realtime Chat](docs/REALTIME_CHAT.md)
- [Storage Configuration](docs/STORAGE_CONFIGURATION.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Environment Variables](docs/ENVIRONMENT_VARIABLES.md)
- [Testing Report](docs/TESTING_REPORT.md)
# zelldaddy-backend
