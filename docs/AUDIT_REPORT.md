# ZellDaddy — Initial Workspace Audit Report

**Audit Date:** 2026-12-29  
**Workspace:** `/Users/jijin/Projects/zelldaddy-backend`

## 1. Existing Architecture

On initial inspection, `/Users/jijin/Projects/zelldaddy-backend` was **completely empty** (no files, no git history, no Flutter app, no Web app, no Super Admin panel, no `supabase/` directory).

## 2. Existing Database Structure

- None present in this workspace.
- No existing migrations, SQL functions, triggers, RLS policies, or seed scripts were found.

## 3. Environment & Tooling Check

| Tool | Status |
|---|---|
| `node` | Available (`v25.9.0`) |
| `flutter` / `dart` | Installed at `/opt/homebrew/bin/` (cache write blocked in sandbox) |
| `supabase` CLI | Not installed in environment |
| `docker` | Not installed in environment |
| `deno` | Not installed in environment |
| `psql` | Not installed in environment |

## 4. Missing Tables & Relationships

All ZellDaddy domain tables must be created from scratch across clean, version-controlled Supabase migrations:
- Users & Profiles (`profiles`, `user_settings`, `user_devices`, `user_addresses`, `user_verifications`, `user_roles`, `blocked_users`)
- Categories (`categories`, `subcategories`)
- Listings (`listings`, `listing_images`, `listing_status_history`, `listing_reports`, `listing_views`)
- Social (`favorites`, `seller_follows`)
- Chat & Offers (`conversations`, `messages`, `message_attachments`, `message_reads`, `offers`)
- Payments & Monetization (`payment_orders`, `payments`, `payment_webhook_events`, `refunds`, `listing_boosts`, `transaction_receipts`)
- Notifications (`notifications`, `notification_preferences`)
- Admin & Governance (`admin_roles`, `admin_permissions`, `reports`, `moderation_actions`, `audit_logs`, `platform_settings`, `rate_limit_buckets`)

## 5. Security Vulnerabilities Identified (Design Risks to Prevent)

Because this is a greenfield backend, the following classic Supabase vulnerabilities are proactively eliminated in the architecture:
1. Client-editable roles / verification flags / `user_metadata` authorization (mitigated with server-only `user_roles` / `admin_roles` tables and column-level guards).
2. Unauthenticated or over-broad `TO authenticated` RLS policies (mitigated with `(select auth.uid())` ownership predicates).
3. Client-side free-listing counter race conditions (mitigated with `SELECT ... FOR UPDATE` row locking in `create_listing_atomic`).
4. Client-trusted payment amounts or status (mitigated by reading fees from `platform_settings` on the server and verifying Razorpay HMAC signatures).
5. `SECURITY DEFINER` privilege escalation (mitigated by placing helpers in non-exposed `private` schema with `SET search_path = ''` and explicit `REVOKE EXECUTE`).
6. Exposing precise seller coordinates (mitigated by returning city/area and rounded distance in public views/RPCs).

## 6. Broken or Incomplete APIs

None existing — all logical `/api/v1` contracts are implemented as Supabase native PostgREST queries, PostgreSQL RPCs, and Edge Functions, documented in `openapi/zelldaddy-api-v1.yaml`.

## 7. Performance Bottlenecks to Prevent

- Missing FK / RLS column indexes → indexed on creation.
- Per-row `auth.uid()` evaluation → wrapped in `(select auth.uid())`.
- Client-side distance sorting → PostGIS `geography(Point, 4326)` with GIST index.
- Sequential home-feed calls → consolidated `get_home_feed` RPC.
- Unbounded message/listing queries → cursor-based pagination everywhere.
- Trigger-heavy hot paths → lightweight, targeted triggers only for timestamps and derived counters.

## 8. Required Migrations & Implementation Sequence

1. `20261229000001_extensions_and_enums.sql` — Extensions, schemas, enums, helper domains.
2. `20261229000002_core_tables.sql` — Normalized tables, constraints, foreign keys.
3. `20261229000003_indexes_and_triggers.sql` — Performance indexes, updated_at, auth user sync, counter maintenance.
4. `20261229000004_rls_and_security.sql` — Private security helpers, RLS on every table, safe public views.
5. `20261229000005_rpc_marketplace.sql` — Home feed, search, nearby listings, atomic listing creation, status transitions, favorites, follows.
6. `20261229000006_rpc_chat_and_payments.sql` — Start/get chat, send message, read receipts, offers, payment settlement & boost activation.
7. `20261229000007_rpc_admin_and_notifications.sql` — Admin dashboard, analytics, moderation, notifications, rate-limiting helper.
8. `20261229000008_storage_and_realtime.sql` — Storage buckets, MIME/size limits, storage RLS policies, Realtime publication.
9. `seed.sql` — Idempotent 12 categories, subcategories, admin roles/permissions, and platform settings.
