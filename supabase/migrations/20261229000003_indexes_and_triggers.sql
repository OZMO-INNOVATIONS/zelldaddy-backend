-- =============================================================================
-- Migration 03: Performance Indexes and Integrity Triggers
-- Covers FK indexes, RLS filter columns, PostGIS GIST, FTS GIN, trigrams,
-- cursor pagination indexes, timestamps, auth sync, and safe derived counters.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. INDEXES
-- -----------------------------------------------------------------------------

-- Profiles & user tables
create index if not exists idx_profiles_city_area on public.profiles (city, area);
create index if not exists idx_profiles_location on public.profiles using gist (location);
create index if not exists idx_profiles_account_status on public.profiles (account_status);
create index if not exists idx_profiles_is_business on public.profiles (is_business) where is_business = true;
create index if not exists idx_user_devices_user_active on public.user_devices (user_id) where is_active = true;
create index if not exists idx_user_addresses_user_id on public.user_addresses (user_id);
create index if not exists idx_user_verifications_user_id on public.user_verifications (user_id);
create index if not exists idx_user_verifications_status on public.user_verifications (status) where status = 'pending';
create index if not exists idx_user_roles_user_id on public.user_roles (user_id);
create index if not exists idx_blocked_users_blocked_id on public.blocked_users (blocked_id);

-- Categories
create index if not exists idx_categories_active_sort on public.categories (sort_order) where is_active = true;
create index if not exists idx_subcategories_category_id on public.subcategories (category_id) where is_active = true;

-- Listings (high-traffic marketplace queries)
create index if not exists idx_listings_active_created on public.listings (created_at desc, id desc)
  where status = 'active';
create index if not exists idx_listings_active_category_created on public.listings (category_id, created_at desc, id desc)
  where status = 'active';
create index if not exists idx_listings_active_subcategory_created on public.listings (subcategory_id, created_at desc, id desc)
  where status = 'active' and subcategory_id is not null;
create index if not exists idx_listings_active_price on public.listings (price_paise, created_at desc)
  where status = 'active';
create index if not exists idx_listings_active_featured on public.listings (featured_until desc)
  where status = 'active' and is_featured = true;
create index if not exists idx_listings_active_city on public.listings (lower(city), created_at desc)
  where status = 'active';
create index if not exists idx_listings_active_location on public.listings using gist (location)
  where status = 'active';
create index if not exists idx_listings_active_fts on public.listings using gin (search_vector)
  where status = 'active';
create index if not exists idx_listings_title_trgm on public.listings using gin (title extensions.gin_trgm_ops)
  where status = 'active';
create index if not exists idx_listings_seller_status on public.listings (seller_id, status, created_at desc);
create index if not exists idx_listings_status_created on public.listings (status, created_at desc);
create index if not exists idx_listings_active_expires on public.listings (expires_at)
  where status = 'active' and expires_at is not null;

-- Listing related
create index if not exists idx_listing_images_listing_id on public.listing_images (listing_id, sort_order);
create index if not exists idx_listing_status_history_listing on public.listing_status_history (listing_id, created_at desc);
create index if not exists idx_listing_views_listing_id on public.listing_views (listing_id, viewed_on desc);
create index if not exists idx_listing_reports_status on public.listing_reports (status, created_at desc);

-- Social
create index if not exists idx_favorites_user_created on public.favorites (user_id, created_at desc);
create index if not exists idx_favorites_listing_id on public.favorites (listing_id);
create index if not exists idx_seller_follows_seller_id on public.seller_follows (seller_id);
create index if not exists idx_seller_follows_follower_id on public.seller_follows (follower_id);

-- Chat & offers
create index if not exists idx_conversations_buyer_last on public.conversations (buyer_id, last_message_at desc nulls last);
create index if not exists idx_conversations_seller_last on public.conversations (seller_id, last_message_at desc nulls last);
create index if not exists idx_conversations_listing_id on public.conversations (listing_id);
create index if not exists idx_messages_conversation_created on public.messages (conversation_id, created_at desc, id desc);
create index if not exists idx_messages_sender_id on public.messages (sender_id);
create index if not exists idx_message_attachments_message_id on public.message_attachments (message_id);
create index if not exists idx_offers_conversation_created on public.offers (conversation_id, created_at desc);
create index if not exists idx_offers_recipient_pending on public.offers (recipient_id, status) where status = 'pending';
create index if not exists idx_offers_listing_id on public.offers (listing_id);

-- Payments
create index if not exists idx_payment_orders_user_created on public.payment_orders (user_id, created_at desc);
create index if not exists idx_payment_orders_listing_id on public.payment_orders (listing_id);
create index if not exists idx_payments_user_created on public.payments (user_id, created_at desc);
create index if not exists idx_payments_order_id on public.payments (payment_order_id);
create index if not exists idx_payments_status_created on public.payments (status, created_at desc);
create index if not exists idx_payments_listing_id on public.payments (listing_id);
create index if not exists idx_webhook_events_processed on public.payment_webhook_events (processed, received_at) where processed = false;
create index if not exists idx_refunds_payment_id on public.refunds (payment_id);
create index if not exists idx_listing_boosts_active_ends on public.listing_boosts (listing_id, ends_at desc) where is_active = true;
create index if not exists idx_transaction_receipts_user on public.transaction_receipts (user_id, issued_at desc);

-- Notifications & Admin
create index if not exists idx_notifications_user_created on public.notifications (user_id, created_at desc, id desc);
create index if not exists idx_notifications_user_unread on public.notifications (user_id) where is_read = false;
create index if not exists idx_reports_status_created on public.reports (status, created_at desc);
create index if not exists idx_reports_target on public.reports (target_type, target_id);
create index if not exists idx_moderation_actions_admin on public.moderation_actions (admin_id, created_at desc);
create index if not exists idx_audit_logs_created on public.audit_logs (created_at desc);
create index if not exists idx_audit_logs_resource on public.audit_logs (resource_type, resource_id);

-- -----------------------------------------------------------------------------
-- 2. UPDATED_AT TRIGGER FUNCTION
-- -----------------------------------------------------------------------------

create or replace function public.handle_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare
  tbl text;
begin
  for tbl in
    select unnest(array[
      'profiles',
      'user_settings',
      'notification_preferences',
      'user_devices',
      'user_addresses',
      'user_verifications',
      'categories',
      'subcategories',
      'listings',
      'conversations',
      'offers',
      'payment_orders',
      'payments',
      'refunds',
      'reports',
      'platform_settings'
    ])
  loop
    execute format(
      'drop trigger if exists trg_%I_updated_at on public.%I;
       create trigger trg_%I_updated_at
       before update on public.%I
       for each row execute function public.handle_updated_at();',
      tbl, tbl, tbl, tbl
    );
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. LISTING FULL-TEXT SEARCH VECTOR TRIGGER
-- -----------------------------------------------------------------------------

create or replace function public.listings_search_vector_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.search_vector :=
    setweight(to_tsvector('english', coalesce(new.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(new.area, '') || ' ' || coalesce(new.city, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(new.description, '')), 'C');
  return new;
end;
$$;

drop trigger if exists trg_listings_search_vector on public.listings;
create trigger trg_listings_search_vector
  before insert or update of title, description, area, city on public.listings
  for each row execute function public.listings_search_vector_update();

-- -----------------------------------------------------------------------------
-- 4. AUTO-PROVISION PROFILE, SETTINGS, AND PREFERENCES ON AUTH SIGNUP
-- -----------------------------------------------------------------------------

create or replace function private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_full_name text;
begin
  v_full_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    ''
  );

  insert into public.profiles (id, full_name, phone, email, avatar_url)
  values (
    new.id,
    v_full_name,
    new.phone,
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'avatar_url'), '')
  )
  on conflict (id) do update
    set phone = coalesce(excluded.phone, public.profiles.phone),
        email = coalesce(excluded.email, public.profiles.email),
        updated_at = now();

  insert into public.user_settings (user_id) values (new.id)
    on conflict (user_id) do nothing;

  insert into public.notification_preferences (user_id) values (new.id)
    on conflict (user_id) do nothing;

  insert into public.user_roles (user_id, role) values (new.id, 'user')
    on conflict (user_id, role) do nothing;

  return new;
end;
$$;

revoke execute on function private.handle_new_auth_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- 5. PROTECT SERVER-MANAGED PROFILE COLUMNS FROM DIRECT CLIENT MODIFICATION
-- -----------------------------------------------------------------------------

create or replace function private.protect_profile_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.account_status is distinct from old.account_status
      or new.is_verified is distinct from old.is_verified
      or new.is_business is distinct from old.is_business
      or new.free_listing_used is distinct from old.free_listing_used
      or new.free_listing_used_at is distinct from old.free_listing_used_at
      or new.active_listings_count is distinct from old.active_listings_count
      or new.sold_count is distinct from old.sold_count
      or new.followers_count is distinct from old.followers_count
      or new.following_count is distinct from old.following_count
      or new.rating is distinct from old.rating
      or new.rating_count is distinct from old.rating_count
      or new.response_rate is distinct from old.response_rate
      or new.response_time_minutes is distinct from old.response_time_minutes
    then
      raise exception 'Forbidden: cannot modify server-managed profile fields'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_columns on public.profiles;
create trigger trg_protect_profile_columns
  before update on public.profiles
  for each row execute function private.protect_profile_columns();

-- -----------------------------------------------------------------------------
-- 6. SAFE DERIVED COUNTER TRIGGERS
-- -----------------------------------------------------------------------------

create or replace function private.sync_favorite_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.listings
      set favorites_count = favorites_count + 1
      where id = new.listing_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.listings
      set favorites_count = greatest(favorites_count - 1, 0)
      where id = old.listing_id;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_favorite_count() from public, anon, authenticated;

drop trigger if exists trg_sync_favorite_count on public.favorites;
create trigger trg_sync_favorite_count
  after insert or delete on public.favorites
  for each row execute function private.sync_favorite_count();

create or replace function private.sync_follow_counts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.profiles
      set followers_count = followers_count + 1
      where id = new.seller_id;
    update public.profiles
      set following_count = following_count + 1
      where id = new.follower_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.profiles
      set followers_count = greatest(followers_count - 1, 0)
      where id = old.seller_id;
    update public.profiles
      set following_count = greatest(following_count - 1, 0)
      where id = old.follower_id;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_follow_counts() from public, anon, authenticated;

drop trigger if exists trg_sync_follow_counts on public.seller_follows;
create trigger trg_sync_follow_counts
  after insert or delete on public.seller_follows
  for each row execute function private.sync_follow_counts();

create or replace function private.sync_listing_counts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'active' then
      update public.profiles set active_listings_count = active_listings_count + 1 where id = new.seller_id;
    elsif new.status = 'sold' then
      update public.profiles set sold_count = sold_count + 1 where id = new.seller_id;
    end if;
    return new;
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    if old.status = 'active' and new.status <> 'active' then
      update public.profiles set active_listings_count = greatest(active_listings_count - 1, 0) where id = new.seller_id;
    elsif old.status <> 'active' and new.status = 'active' then
      update public.profiles set active_listings_count = active_listings_count + 1 where id = new.seller_id;
    end if;

    if old.status <> 'sold' and new.status = 'sold' then
      update public.profiles set sold_count = sold_count + 1 where id = new.seller_id;
    elsif old.status = 'sold' and new.status <> 'sold' then
      update public.profiles set sold_count = greatest(sold_count - 1, 0) where id = new.seller_id;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.status = 'active' then
      update public.profiles set active_listings_count = greatest(active_listings_count - 1, 0) where id = old.seller_id;
    elsif old.status = 'sold' then
      update public.profiles set sold_count = greatest(sold_count - 1, 0) where id = old.seller_id;
    end if;
    return old;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_listing_counts() from public, anon, authenticated;

drop trigger if exists trg_sync_listing_counts on public.listings;
create trigger trg_sync_listing_counts
  after insert or update of status or delete on public.listings
  for each row execute function private.sync_listing_counts();

-- Prevent client from changing listing status, featured flag, seller_id, or free flag directly
create or replace function private.protect_listing_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.seller_id is distinct from old.seller_id
      or new.status is distinct from old.status
      or new.is_featured is distinct from old.is_featured
      or new.featured_until is distinct from old.featured_until
      or new.is_free_listing is distinct from old.is_free_listing
      or new.views_count is distinct from old.views_count
      or new.favorites_count is distinct from old.favorites_count
      or new.published_at is distinct from old.published_at
      or new.sold_at is distinct from old.sold_at
    then
      raise exception 'Forbidden: use dedicated RPC functions for status or server-managed listing fields'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_listing_columns on public.listings;
create trigger trg_protect_listing_columns
  before update on public.listings
  for each row execute function private.protect_listing_columns();
