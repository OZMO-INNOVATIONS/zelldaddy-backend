-- =============================================================================
-- Migration 02: Core Normalized Tables
-- All monetary values stored in integer paise (INR * 100).
-- All timestamps stored as TIMESTAMPTZ in UTC.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A. USERS, PROFILES, SETTINGS, DEVICES, ADDRESSES, VERIFICATIONS, ROLES
-- -----------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  phone text,
  email text,
  avatar_url text,
  area text,
  city text,
  state text,
  country text not null default 'IN',
  location extensions.geography(Point, 4326),
  -- Derived/server-managed fields (guarded from client direct edits via trigger + RLS)
  account_status public.account_status not null default 'active',
  is_verified boolean not null default false,
  is_business boolean not null default false,
  business_name text,
  business_description text,
  business_logo text,
  free_listing_used boolean not null default false,
  free_listing_used_at timestamptz,
  active_listings_count integer not null default 0 check (active_listings_count >= 0),
  sold_count integer not null default 0 check (sold_count >= 0),
  followers_count integer not null default 0 check (followers_count >= 0),
  following_count integer not null default 0 check (following_count >= 0),
  rating numeric(3, 2) not null default 0.00 check (rating >= 0 and rating <= 5),
  rating_count integer not null default 0 check (rating_count >= 0),
  response_rate numeric(5, 2) not null default 0.00 check (response_rate >= 0 and response_rate <= 100),
  response_time_minutes integer check (response_time_minutes is null or response_time_minutes >= 0),
  last_active_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  preferred_radius_km integer not null default 20 check (preferred_radius_km in (5, 10, 20, 50, 100)),
  language text not null default 'en',
  show_phone_publicly boolean not null default false,
  show_last_active boolean not null default true,
  marketing_opt_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notification_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  push_enabled boolean not null default true,
  chat_messages boolean not null default true,
  offers boolean not null default true,
  listing_updates boolean not null default true,
  payment_alerts boolean not null default true,
  price_drops boolean not null default true,
  favorites_activity boolean not null default true,
  marketing boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  fcm_token text not null,
  platform public.device_platform not null,
  device_name text,
  app_version text,
  is_active boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, fcm_token)
);

create table if not exists public.user_addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default 'Home',
  address_line1 text,
  area text not null,
  city text not null,
  state text not null,
  postal_code text,
  country text not null default 'IN',
  location extensions.geography(Point, 4326),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  verification_type text not null check (verification_type in ('phone', 'email', 'identity', 'business_gst', 'business_doc')),
  status public.verification_status not null default 'pending',
  document_path text,
  submitted_metadata jsonb not null default '{}'::jsonb,
  rejection_reason text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Server-managed roles (users can NEVER insert/update/delete their own roles)
create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.app_role not null,
  granted_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);

create table if not exists public.blocked_users (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  reason text,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

-- -----------------------------------------------------------------------------
-- B. CATEGORIES AND SUBCATEGORIES
-- -----------------------------------------------------------------------------

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  icon_key text not null,
  description text,
  spec_schema jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  is_popular boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories(id) on delete cascade,
  name text not null,
  slug text not null,
  spec_schema jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category_id, slug)
);

-- -----------------------------------------------------------------------------
-- C. LISTINGS, IMAGES, STATUS HISTORY, REPORTS, VIEWS
-- -----------------------------------------------------------------------------

create table if not exists public.listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(trim(title)) >= 3 and char_length(title) <= 140),
  description text not null default '' check (char_length(description) <= 4000),
  category_id uuid not null references public.categories(id) on delete restrict,
  subcategory_id uuid references public.subcategories(id) on delete set null,
  price_paise bigint not null check (price_paise >= 0 and price_paise <= 100000000000),
  original_price_paise bigint check (original_price_paise is null or original_price_paise >= 0),
  currency text not null default 'INR' check (currency = 'INR'),
  is_negotiable boolean not null default true,
  condition public.listing_condition not null default 'good',
  area text not null,
  city text not null,
  state text,
  country text not null default 'IN',
  location extensions.geography(Point, 4326) not null,
  delivery_option public.delivery_option not null default 'pickup_only',
  status public.listing_status not null default 'draft',
  is_featured boolean not null default false,
  featured_until timestamptz,
  is_free_listing boolean not null default false,
  specifications jsonb not null default '{}'::jsonb,
  views_count integer not null default 0 check (views_count >= 0),
  favorites_count integer not null default 0 check (favorites_count >= 0),
  rejection_reason text,
  published_at timestamptz,
  sold_at timestamptz,
  expires_at timestamptz,
  -- Weighted full-text search vector maintained by trigger
  search_vector tsvector,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.listing_images (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  storage_path text not null,
  public_url text,
  sort_order integer not null default 0 check (sort_order >= 0 and sort_order < 10),
  is_cover boolean not null default false,
  width integer,
  height integer,
  size_bytes integer check (size_bytes is null or size_bytes > 0),
  created_at timestamptz not null default now(),
  unique (listing_id, sort_order)
);

create table if not exists public.listing_status_history (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  from_status public.listing_status,
  to_status public.listing_status not null,
  changed_by uuid references public.profiles(id) on delete set null,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.listing_views (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  viewer_id uuid references public.profiles(id) on delete set null,
  viewed_on date not null default (now() at time zone 'utc')::date,
  created_at timestamptz not null default now(),
  unique (listing_id, viewer_id, viewed_on)
);

create table if not exists public.listing_reports (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (char_length(trim(reason)) >= 3 and char_length(reason) <= 100),
  details text check (details is null or char_length(details) <= 1000),
  status public.report_status not null default 'open',
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (listing_id, reporter_id)
);

-- -----------------------------------------------------------------------------
-- D. FAVORITES AND SELLER FOLLOWING
-- -----------------------------------------------------------------------------

create table if not exists public.favorites (
  user_id uuid not null references public.profiles(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, listing_id)
);

create table if not exists public.seller_follows (
  follower_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, seller_id),
  check (follower_id <> seller_id)
);

-- -----------------------------------------------------------------------------
-- E. CHAT, MESSAGES, ATTACHMENTS, READ RECEIPTS, OFFERS
-- -----------------------------------------------------------------------------

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  last_message_id uuid,
  last_message_preview text,
  last_message_type public.message_type,
  last_message_at timestamptz,
  buyer_unread_count integer not null default 0 check (buyer_unread_count >= 0),
  seller_unread_count integer not null default 0 check (seller_unread_count >= 0),
  is_archived_by_buyer boolean not null default false,
  is_archived_by_seller boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (listing_id, buyer_id),
  check (buyer_id <> seller_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  message_type public.message_type not null default 'text',
  body text check (body is null or char_length(body) <= 2000),
  metadata jsonb not null default '{}'::jsonb,
  client_message_id text,
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  unique (conversation_id, sender_id, client_message_id)
);

-- Add FK from conversations.last_message_id -> messages.id safely
do $$ begin
  alter table public.conversations
    add constraint conversations_last_message_id_fkey
    foreign key (last_message_id) references public.messages(id) on delete set null;
exception when duplicate_object then null; end $$;

create table if not exists public.message_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages(id) on delete cascade,
  storage_path text not null,
  mime_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  width integer,
  height integer,
  created_at timestamptz not null default now()
);

create table if not exists public.message_reads (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_message_id uuid references public.messages(id) on delete set null,
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete cascade,
  message_id uuid references public.messages(id) on delete set null,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  note text check (note is null or char_length(note) <= 500),
  status public.offer_status not null default 'pending',
  parent_offer_id uuid references public.offers(id) on delete set null,
  expires_at timestamptz not null default (now() + interval '48 hours'),
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (sender_id <> recipient_id)
);

-- -----------------------------------------------------------------------------
-- F. PAYMENTS, ORDERS, WEBHOOKS, REFUNDS, BOOSTS, RECEIPTS
-- -----------------------------------------------------------------------------

create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  receipt_ref text not null unique,
  user_id uuid not null references public.profiles(id) on delete restrict,
  listing_id uuid references public.listings(id) on delete set null,
  purpose public.payment_purpose not null,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  razorpay_order_id text unique,
  status public.payment_status not null default 'created',
  idempotency_key text not null unique,
  metadata jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  transaction_ref text not null unique,
  payment_order_id uuid not null references public.payment_orders(id) on delete restrict,
  user_id uuid not null references public.profiles(id) on delete restrict,
  listing_id uuid references public.listings(id) on delete set null,
  purpose public.payment_purpose not null,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  razorpay_order_id text not null,
  razorpay_payment_id text unique,
  method text,
  status public.payment_status not null default 'created',
  idempotency_key text not null unique,
  gateway_metadata jsonb not null default '{}'::jsonb,
  failure_code text,
  failure_reason text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique,
  event_type text not null,
  razorpay_order_id text,
  razorpay_payment_id text,
  payload jsonb not null,
  signature_verified boolean not null default false,
  processed boolean not null default false,
  processing_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists public.refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete restrict,
  razorpay_refund_id text unique,
  amount_paise bigint not null check (amount_paise > 0),
  reason text not null,
  status public.refund_status not null default 'pending',
  initiated_by uuid references public.profiles(id) on delete set null,
  gateway_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.listing_boosts (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.listings(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  payment_id uuid not null unique references public.payments(id) on delete restrict,
  amount_paise bigint not null check (amount_paise > 0),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists public.transaction_receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_number text not null unique,
  payment_id uuid not null unique references public.payments(id) on delete restrict,
  user_id uuid not null references public.profiles(id) on delete restrict,
  listing_id uuid references public.listings(id) on delete set null,
  purpose public.payment_purpose not null,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR',
  issued_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

-- -----------------------------------------------------------------------------
-- G. NOTIFICATIONS
-- -----------------------------------------------------------------------------

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type public.notification_type not null,
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- H. ADMIN, MODERATION, AUDIT LOGS, PLATFORM SETTINGS, RATE LIMITS
-- -----------------------------------------------------------------------------

create table if not exists public.admin_roles (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_permissions (
  id uuid primary key default gen_random_uuid(),
  role_id uuid not null references public.admin_roles(id) on delete cascade,
  permission_key text not null,
  created_at timestamptz not null default now(),
  unique (role_id, permission_key)
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  target_type public.report_target_type not null,
  target_id uuid not null,
  reason text not null check (char_length(trim(reason)) >= 3 and char_length(reason) <= 100),
  details text check (details is null or char_length(details) <= 1500),
  status public.report_status not null default 'open',
  assigned_to uuid references public.profiles(id) on delete set null,
  resolution_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.moderation_actions (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references public.profiles(id) on delete restrict,
  target_type text not null check (target_type in ('listing', 'user', 'report', 'verification', 'category', 'payment')),
  target_id uuid not null,
  action text not null,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_role text,
  action text not null,
  resource_type text not null,
  resource_id text,
  old_values jsonb,
  new_values jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null,
  description text,
  is_public boolean not null default false,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists private.rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 1
);
