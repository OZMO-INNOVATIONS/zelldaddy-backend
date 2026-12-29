-- =============================================================================
-- Migration 01: Extensions, Private Schema, and Domain Enums
-- ZellDaddy Marketplace Backend (Supabase PostgreSQL 15+)
-- =============================================================================

-- Required extensions
create extension if not exists "pgcrypto" with schema extensions;
create extension if not exists "postgis" with schema extensions;
create extension if not exists "pg_trgm" with schema extensions;
create extension if not exists "btree_gist" with schema extensions;

-- Non-exposed schema for privileged internal helpers (never exposed via Data API)
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- User & account enums
do $$ begin
  create type public.account_status as enum ('active', 'suspended', 'banned', 'deleted');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.verification_status as enum ('pending', 'verified', 'rejected');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.app_role as enum ('user', 'business', 'moderator', 'support', 'finance', 'super_admin');
exception when duplicate_object then null; end $$;

-- Listing enums
do $$ begin
  create type public.listing_status as enum (
    'draft',
    'pending_payment',
    'pending_review',
    'active',
    'paused',
    'sold',
    'expired',
    'removed'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.listing_condition as enum (
    'brand_new',
    'like_new',
    'good',
    'fair',
    'for_parts'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.delivery_option as enum (
    'pickup_only',
    'local_delivery',
    'shipping',
    'both'
  );
exception when duplicate_object then null; end $$;

-- Chat & offer enums
do $$ begin
  create type public.message_type as enum (
    'text',
    'image',
    'offer',
    'location',
    'system'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.offer_status as enum (
    'pending',
    'accepted',
    'declined',
    'countered',
    'expired'
  );
exception when duplicate_object then null; end $$;

-- Payment enums
do $$ begin
  create type public.payment_purpose as enum (
    'listing_fee',
    'listing_boost'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.payment_status as enum (
    'created',
    'processing',
    'success',
    'failed',
    'refunded'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.refund_status as enum (
    'pending',
    'processed',
    'failed'
  );
exception when duplicate_object then null; end $$;

-- Notification enums
do $$ begin
  create type public.notification_type as enum (
    'new_message',
    'new_offer',
    'offer_accepted',
    'offer_declined',
    'offer_countered',
    'listing_approved',
    'listing_rejected',
    'listing_expired',
    'listing_boosted',
    'payment_success',
    'payment_failed',
    'price_drop',
    'new_follower',
    'listing_favorited',
    'account_security',
    'system'
  );
exception when duplicate_object then null; end $$;

-- Moderation & report enums
do $$ begin
  create type public.report_target_type as enum ('listing', 'user', 'conversation', 'message');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.report_status as enum ('open', 'in_review', 'resolved', 'dismissed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.device_platform as enum ('android', 'ios', 'web');
exception when duplicate_object then null; end $$;
