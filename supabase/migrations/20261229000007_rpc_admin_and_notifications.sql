-- =============================================================================
-- Migration 07: Admin Dashboard, Moderation, Notification & Maintenance RPCs
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. MARK ALL NOTIFICATIONS READ
-- -----------------------------------------------------------------------------

create or replace function public.mark_all_notifications_read()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_updated integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  update public.notifications
    set is_read = true,
        read_at = now()
    where user_id = v_user_id and is_read = false;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke execute on function public.mark_all_notifications_read() from public, anon;
grant execute on function public.mark_all_notifications_read() to authenticated;

-- -----------------------------------------------------------------------------
-- 2. ADMIN DASHBOARD METRICS RPC (verified server-side admin role)
-- -----------------------------------------------------------------------------

create or replace function public.get_admin_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'Forbidden: admin privileges required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'users', jsonb_build_object(
      'total', (select count(*) from public.profiles),
      'active', (select count(*) from public.profiles where account_status = 'active'),
      'suspended', (select count(*) from public.profiles where account_status = 'suspended'),
      'business_accounts', (select count(*) from public.profiles where is_business = true),
      'new_today', (select count(*) from public.profiles where created_at >= date_trunc('day', now())),
      'new_last_7d', (select count(*) from public.profiles where created_at >= now() - interval '7 days')
    ),
    'listings', jsonb_build_object(
      'total', (select count(*) from public.listings),
      'active', (select count(*) from public.listings where status = 'active'),
      'pending_review', (select count(*) from public.listings where status = 'pending_review'),
      'pending_payment', (select count(*) from public.listings where status = 'pending_payment'),
      'sold', (select count(*) from public.listings where status = 'sold'),
      'removed', (select count(*) from public.listings where status = 'removed'),
      'featured_active', (select count(*) from public.listings where status = 'active' and is_featured = true and (featured_until is null or featured_until > now()))
    ),
    'payments', jsonb_build_object(
      'total_revenue_paise', coalesce((select sum(amount_paise) from public.payments where status = 'success'), 0),
      'listing_fee_count', (select count(*) from public.payments where status = 'success' and purpose = 'listing_fee'),
      'listing_fee_revenue_paise', coalesce((select sum(amount_paise) from public.payments where status = 'success' and purpose = 'listing_fee'), 0),
      'boost_count', (select count(*) from public.payments where status = 'success' and purpose = 'listing_boost'),
      'boost_revenue_paise', coalesce((select sum(amount_paise) from public.payments where status = 'success' and purpose = 'listing_boost'), 0),
      'failed_count', (select count(*) from public.payments where status = 'failed')
    ),
    'moderation', jsonb_build_object(
      'open_reports', (select count(*) from public.reports where status = 'open'),
      'open_listing_reports', (select count(*) from public.listing_reports where status = 'open'),
      'pending_verifications', (select count(*) from public.user_verifications where status = 'pending')
    ),
    'recent_audit_logs', coalesce((
      select jsonb_agg(row_to_json(a))
      from (
        select id, actor_id, actor_role, action, resource_type, resource_id, created_at
        from public.audit_logs
        order by created_at desc
        limit 20
      ) a
    ), '[]'::jsonb)
  );
end;
$$;

revoke execute on function public.get_admin_dashboard() from public, anon;
grant execute on function public.get_admin_dashboard() to authenticated;

-- -----------------------------------------------------------------------------
-- 3. EXPIRE STALE BOOSTS & LISTINGS (cron/scheduled maintenance)
-- -----------------------------------------------------------------------------

create or replace function private.expire_stale_marketplace_records()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expired_boosts integer;
  v_expired_listings integer;
  v_expired_offers integer;
begin
  -- Expire boosts
  update public.listing_boosts
    set is_active = false
    where is_active = true and ends_at <= now();
  get diagnostics v_expired_boosts = row_count;

  update public.listings
    set is_featured = false
    where is_featured = true and featured_until is not null and featured_until <= now();

  -- Expire listings past expires_at
  update public.listings
    set status = 'expired'
    where status = 'active' and expires_at is not null and expires_at <= now();
  get diagnostics v_expired_listings = row_count;

  -- Expire stale pending offers
  update public.offers
    set status = 'expired'
    where status = 'pending' and expires_at <= now();
  get diagnostics v_expired_offers = row_count;

  return jsonb_build_object(
    'expired_boosts', v_expired_boosts,
    'expired_listings', v_expired_listings,
    'expired_offers', v_expired_offers,
    'ran_at', now()
  );
end;
$$;

revoke execute on function private.expire_stale_marketplace_records() from public, anon, authenticated;
grant execute on function private.expire_stale_marketplace_records() to service_role;
