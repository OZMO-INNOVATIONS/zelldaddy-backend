-- =============================================================================
-- Migration 04: Private Security Helpers, RLS Policies, and Safe Public Views
-- Strictly adheres to Supabase RLS best practices:
--   * Every auth.uid() wrapped in (select auth.uid())
--   * TO authenticated / TO anon instead of deprecated auth.role()
--   * UPDATE policies always include both USING and WITH CHECK
--   * SECURITY DEFINER helpers live in private schema with search_path = ''
--   * Views use security_invoker = true
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. PRIVATE AUTHORIZATION HELPERS
-- -----------------------------------------------------------------------------

create or replace function private.has_role(p_role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = p_role
  );
$$;

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role in ('super_admin', 'moderator', 'support', 'finance')
  );
$$;

create or replace function private.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role = 'super_admin'
  );
$$;

create or replace function private.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.account_status = 'active'
  );
$$;

create or replace function private.is_conversation_participant(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations c
    where c.id = p_conversation_id
      and ((select auth.uid()) = c.buyer_id or (select auth.uid()) = c.seller_id)
  );
$$;

create or replace function private.is_blocked_between(p_user_a uuid, p_user_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.blocked_users b
    where (b.blocker_id = p_user_a and b.blocked_id = p_user_b)
       or (b.blocker_id = p_user_b and b.blocked_id = p_user_a)
  );
$$;

-- Restrict direct execution of internal helpers from PUBLIC; grant to authenticated where RLS evaluates them
revoke execute on function private.has_role(public.app_role) from public, anon;
revoke execute on function private.is_admin() from public, anon;
revoke execute on function private.is_super_admin() from public, anon;
revoke execute on function private.is_active_user() from public, anon;
revoke execute on function private.is_conversation_participant(uuid) from public, anon;
revoke execute on function private.is_blocked_between(uuid, uuid) from public, anon;

grant usage on schema private to authenticated;
grant execute on function private.has_role(public.app_role) to authenticated;
grant execute on function private.is_admin() to authenticated;
grant execute on function private.is_super_admin() to authenticated;
grant execute on function private.is_active_user() to authenticated;
grant execute on function private.is_conversation_participant(uuid) to authenticated;
grant execute on function private.is_blocked_between(uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. ENABLE RLS ON EVERY EXPOSED TABLE
-- -----------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.user_devices enable row level security;
alter table public.user_addresses enable row level security;
alter table public.user_verifications enable row level security;
alter table public.user_roles enable row level security;
alter table public.blocked_users enable row level security;
alter table public.categories enable row level security;
alter table public.subcategories enable row level security;
alter table public.listings enable row level security;
alter table public.listing_images enable row level security;
alter table public.listing_status_history enable row level security;
alter table public.listing_views enable row level security;
alter table public.listing_reports enable row level security;
alter table public.favorites enable row level security;
alter table public.seller_follows enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.message_attachments enable row level security;
alter table public.message_reads enable row level security;
alter table public.offers enable row level security;
alter table public.payment_orders enable row level security;
alter table public.payments enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.refunds enable row level security;
alter table public.listing_boosts enable row level security;
alter table public.transaction_receipts enable row level security;
alter table public.notifications enable row level security;
alter table public.admin_roles enable row level security;
alter table public.admin_permissions enable row level security;
alter table public.reports enable row level security;
alter table public.moderation_actions enable row level security;
alter table public.audit_logs enable row level security;
alter table public.platform_settings enable row level security;
alter table private.rate_limit_buckets enable row level security;

-- -----------------------------------------------------------------------------
-- 3. PROFILES & USER TABLES
-- -----------------------------------------------------------------------------

create policy profiles_select_own
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));

create policy profiles_update_own
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Safe public profile view (never exposes email, phone, or precise lat/lng)
create or replace view public.public_profiles
with (security_invoker = true)
as
select
  p.id,
  p.full_name,
  p.avatar_url,
  p.area,
  p.city,
  p.state,
  p.country,
  p.is_verified,
  p.is_business,
  p.business_name,
  p.business_description,
  p.business_logo,
  p.active_listings_count,
  p.sold_count,
  p.followers_count,
  p.rating,
  p.rating_count,
  p.response_rate,
  p.response_time_minutes,
  p.created_at
from public.profiles p
where p.account_status = 'active';

grant select on public.public_profiles to anon, authenticated;

-- User settings
create policy user_settings_select_own
  on public.user_settings for select to authenticated
  using (user_id = (select auth.uid()));

create policy user_settings_update_own
  on public.user_settings for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Notification preferences
create policy notification_prefs_select_own
  on public.notification_preferences for select to authenticated
  using (user_id = (select auth.uid()));

create policy notification_prefs_update_own
  on public.notification_preferences for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Devices
create policy user_devices_all_own
  on public.user_devices for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Addresses (strictly private)
create policy user_addresses_all_own
  on public.user_addresses for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Verifications
create policy user_verifications_select_own_or_admin
  on public.user_verifications for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

create policy user_verifications_insert_own
  on public.user_verifications for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending');

-- User roles (read own or admin; NO client writes allowed)
create policy user_roles_select_own_or_admin
  on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

-- Blocked users
create policy blocked_users_select_own
  on public.blocked_users for select to authenticated
  using (blocker_id = (select auth.uid()));

create policy blocked_users_insert_own
  on public.blocked_users for insert to authenticated
  with check (blocker_id = (select auth.uid()) and blocker_id <> blocked_id);

create policy blocked_users_delete_own
  on public.blocked_users for delete to authenticated
  using (blocker_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- 4. CATEGORIES & SUBCATEGORIES
-- -----------------------------------------------------------------------------

create policy categories_select_public
  on public.categories for select to anon, authenticated
  using (is_active = true or (select private.is_admin()));

create policy categories_admin_write
  on public.categories for all to authenticated
  using ((select private.is_super_admin()))
  with check ((select private.is_super_admin()));

create policy subcategories_select_public
  on public.subcategories for select to anon, authenticated
  using (is_active = true or (select private.is_admin()));

create policy subcategories_admin_write
  on public.subcategories for all to authenticated
  using ((select private.is_super_admin()))
  with check ((select private.is_super_admin()));

-- -----------------------------------------------------------------------------
-- 5. LISTINGS & RELATED TABLES
-- -----------------------------------------------------------------------------

create policy listings_select_public_or_owner
  on public.listings for select to anon, authenticated
  using (
    status = 'active'
    or seller_id = (select auth.uid())
    or (select private.is_admin())
  );

-- Direct client inserts must start in 'draft' or 'pending_payment';
-- actual publishing happens exclusively via create_listing_atomic / verify-payment.
create policy listings_insert_own_draft
  on public.listings for insert to authenticated
  with check (
    seller_id = (select auth.uid())
    and (select private.is_active_user())
    and status = 'draft'
    and is_featured = false
    and is_free_listing = false
  );

create policy listings_update_own
  on public.listings for update to authenticated
  using (seller_id = (select auth.uid()) and (select private.is_active_user()))
  with check (seller_id = (select auth.uid()));

create policy listings_delete_own_draft
  on public.listings for delete to authenticated
  using (seller_id = (select auth.uid()) and status in ('draft', 'pending_payment', 'paused'));

-- Listing images
create policy listing_images_select_visible
  on public.listing_images for select to anon, authenticated
  using (
    exists (
      select 1 from public.listings l
      where l.id = listing_id
        and (l.status = 'active' or l.seller_id = (select auth.uid()) or (select private.is_admin()))
    )
  );

create policy listing_images_manage_owner
  on public.listing_images for all to authenticated
  using (
    exists (
      select 1 from public.listings l
      where l.id = listing_id and l.seller_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.listings l
      where l.id = listing_id and l.seller_id = (select auth.uid())
    )
  );

-- Listing status history
create policy listing_status_history_select_owner_or_admin
  on public.listing_status_history for select to authenticated
  using (
    (select private.is_admin())
    or exists (
      select 1 from public.listings l
      where l.id = listing_id and l.seller_id = (select auth.uid())
    )
  );

-- Listing views (insert via RPC; read by owner/admin)
create policy listing_views_select_owner_or_admin
  on public.listing_views for select to authenticated
  using (
    (select private.is_admin())
    or exists (
      select 1 from public.listings l
      where l.id = listing_id and l.seller_id = (select auth.uid())
    )
  );

-- Listing reports
create policy listing_reports_insert_own
  on public.listing_reports for insert to authenticated
  with check (reporter_id = (select auth.uid()));

create policy listing_reports_select_own_or_admin
  on public.listing_reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select private.is_admin()));

-- -----------------------------------------------------------------------------
-- 6. FAVORITES & SELLER FOLLOWS
-- -----------------------------------------------------------------------------

create policy favorites_select_own
  on public.favorites for select to authenticated
  using (user_id = (select auth.uid()));

create policy favorites_insert_own
  on public.favorites for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy favorites_delete_own
  on public.favorites for delete to authenticated
  using (user_id = (select auth.uid()));

create policy seller_follows_select_own_or_seller
  on public.seller_follows for select to authenticated
  using (follower_id = (select auth.uid()) or seller_id = (select auth.uid()));

create policy seller_follows_insert_own
  on public.seller_follows for insert to authenticated
  with check (follower_id = (select auth.uid()) and follower_id <> seller_id);

create policy seller_follows_delete_own
  on public.seller_follows for delete to authenticated
  using (follower_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- 7. CONVERSATIONS, MESSAGES, ATTACHMENTS, READS, OFFERS
-- -----------------------------------------------------------------------------

create policy conversations_select_participant
  on public.conversations for select to authenticated
  using (
    buyer_id = (select auth.uid())
    or seller_id = (select auth.uid())
    or (select private.is_admin())
  );

-- Creation & unread updates go through RPCs (start_or_get_chat, send_message, mark_conversation_read).
create policy conversations_update_participant_archive
  on public.conversations for update to authenticated
  using (buyer_id = (select auth.uid()) or seller_id = (select auth.uid()))
  with check (buyer_id = (select auth.uid()) or seller_id = (select auth.uid()));

create policy messages_select_participant
  on public.messages for select to authenticated
  using (
    (select private.is_conversation_participant(conversation_id))
    or (select private.is_admin())
  );

create policy messages_insert_participant
  on public.messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and (select private.is_active_user())
    and (select private.is_conversation_participant(conversation_id))
  );

create policy message_attachments_select_participant
  on public.message_attachments for select to authenticated
  using (
    exists (
      select 1 from public.messages m
      where m.id = message_id
        and ((select private.is_conversation_participant(m.conversation_id)) or (select private.is_admin()))
    )
  );

create policy message_reads_all_own
  on public.message_reads for all to authenticated
  using (user_id = (select auth.uid()) and (select private.is_conversation_participant(conversation_id)))
  with check (user_id = (select auth.uid()) and (select private.is_conversation_participant(conversation_id)));

create policy offers_select_participant
  on public.offers for select to authenticated
  using (
    sender_id = (select auth.uid())
    or recipient_id = (select auth.uid())
    or (select private.is_admin())
  );

-- Offer creation & state transitions occur exclusively through validated RPCs.

-- -----------------------------------------------------------------------------
-- 8. PAYMENTS, ORDERS, WEBHOOKS, REFUNDS, BOOSTS, RECEIPTS
-- (STRICT: NO direct client INSERT/UPDATE/DELETE on any financial table)
-- -----------------------------------------------------------------------------

create policy payment_orders_select_own_or_admin
  on public.payment_orders for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

create policy payments_select_own_or_admin
  on public.payments for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

-- payment_webhook_events: zero policies for anon/authenticated (service_role only)

create policy refunds_select_own_or_admin
  on public.refunds for select to authenticated
  using (
    (select private.is_admin())
    or exists (
      select 1 from public.payments p
      where p.id = payment_id and p.user_id = (select auth.uid())
    )
  );

create policy listing_boosts_select_own_or_admin
  on public.listing_boosts for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

create policy transaction_receipts_select_own_or_admin
  on public.transaction_receipts for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));

-- -----------------------------------------------------------------------------
-- 9. NOTIFICATIONS
-- -----------------------------------------------------------------------------

create policy notifications_select_own
  on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));

create policy notifications_update_own_read
  on public.notifications for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- 10. ADMIN, MODERATION, AUDIT LOGS, PLATFORM SETTINGS
-- -----------------------------------------------------------------------------

create policy admin_roles_select_admin
  on public.admin_roles for select to authenticated
  using ((select private.is_admin()));

create policy admin_permissions_select_admin
  on public.admin_permissions for select to authenticated
  using ((select private.is_admin()));

create policy reports_insert_own
  on public.reports for insert to authenticated
  with check (reporter_id = (select auth.uid()));

create policy reports_select_own_or_admin
  on public.reports for select to authenticated
  using (reporter_id = (select auth.uid()) or (select private.is_admin()));

create policy reports_update_admin
  on public.reports for update to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

create policy moderation_actions_select_admin
  on public.moderation_actions for select to authenticated
  using ((select private.is_admin()));

create policy audit_logs_select_super_admin
  on public.audit_logs for select to authenticated
  using ((select private.is_super_admin()));

create policy platform_settings_select_public_or_admin
  on public.platform_settings for select to anon, authenticated
  using (is_public = true or (select private.is_admin()));

create policy platform_settings_update_super_admin
  on public.platform_settings for update to authenticated
  using ((select private.is_super_admin()))
  with check ((select private.is_super_admin()));
