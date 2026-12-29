# ZellDaddy — RLS & Security Model

1. **RLS enabled everywhere**: All 34 `public` tables and `private.rate_limit_buckets` have `ENABLE ROW LEVEL SECURITY`.
2. **Performance**: Every `auth.uid()` check is wrapped in `(select auth.uid())` so Postgres evaluates it once per statement.
3. **No deprecated `auth.role()`**: Policies target `TO authenticated` or `TO anon` explicitly.
4. **Private helpers**: `private.has_role`, `private.is_admin`, `private.is_super_admin`, `private.is_active_user`, `private.is_conversation_participant`, and `private.is_blocked_between` live in the non-exposed `private` schema with `SET search_path = ''`.
5. **No privilege escalation**:
   - Column-protection triggers prevent clients from modifying `account_status`, `is_verified`, `is_business`, `free_listing_used`, listing `status`, `is_featured`, or derived counters.
   - `user_roles`, `payment_orders`, `payments`, `payment_webhook_events`, `refunds`, `listing_boosts`, `transaction_receipts`, and `audit_logs` have **zero** client write policies.
   - `settle_verified_payment` is revoked from `PUBLIC`, `anon`, and `authenticated` (granted only to `service_role`).
6. **Public profile safety**: `public.public_profiles` uses `WITH (security_invoker = true)` and never exposes `email`, `phone`, or precise GPS coordinates.
