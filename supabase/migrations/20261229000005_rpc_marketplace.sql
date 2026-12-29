-- =============================================================================
-- Migration 05: Marketplace RPC Functions
-- Atomic listing creation (concurrency-safe first-free entitlement),
-- validated status transitions, consolidated home feed, PostGIS search,
-- nearby discovery, favorites, and seller following.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. RATE LIMITING HELPER (private schema)
-- -----------------------------------------------------------------------------

create or replace function private.check_rate_limit(
  p_bucket_key text,
  p_max_requests integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_count integer;
begin
  insert into private.rate_limit_buckets (bucket_key, window_start, request_count)
  values (p_bucket_key, v_now, 1)
  on conflict (bucket_key) do update
    set
      request_count = case
        when private.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
          then 1
        else private.rate_limit_buckets.request_count + 1
      end,
      window_start = case
        when private.rate_limit_buckets.window_start + make_interval(secs => p_window_seconds) <= v_now
          then v_now
        else private.rate_limit_buckets.window_start
      end
  returning window_start, request_count into v_window_start, v_count;

  return v_count <= p_max_requests;
end;
$$;

revoke execute on function private.check_rate_limit(text, integer, integer) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. PLATFORM SETTING READER (integer paise helper)
-- -----------------------------------------------------------------------------

create or replace function private.get_setting_bigint(p_key text, p_default bigint)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (value #>> '{}')::bigint from public.platform_settings where key = p_key),
    p_default
  );
$$;

revoke execute on function private.get_setting_bigint(text, bigint) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. ATOMIC LISTING CREATION (SELL WIZARD — CONCURRENCY SAFE)
-- Locks the seller's profile row with FOR UPDATE so two simultaneous requests
-- can NEVER both claim the free first listing.
-- -----------------------------------------------------------------------------

create or replace function public.create_listing_atomic(
  p_title text,
  p_description text,
  p_category_id uuid,
  p_subcategory_id uuid,
  p_price_paise bigint,
  p_original_price_paise bigint default null,
  p_is_negotiable boolean default true,
  p_condition public.listing_condition default 'good',
  p_area text default '',
  p_city text default '',
  p_state text default null,
  p_lat double precision default null,
  p_lng double precision default null,
  p_delivery_option public.delivery_option default 'pickup_only',
  p_specifications jsonb default '{}'::jsonb,
  p_images jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_profile public.profiles%rowtype;
  v_listing public.listings%rowtype;
  v_is_free boolean := false;
  v_listing_fee_paise bigint;
  v_expiry_days bigint;
  v_image jsonb;
  v_idx integer := 0;
  v_status public.listing_status;
  v_require_moderation boolean := false;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  -- Rate limit: max 10 listing creations per hour per user
  if not private.check_rate_limit('listing_create:' || v_user_id::text, 10, 3600) then
    raise exception 'Rate limit exceeded: please wait before creating another listing'
      using errcode = 'P0001';
  end if;

  -- Lock profile row to serialize concurrent first-listing checks
  select * into v_profile
  from public.profiles
  where id = v_user_id
  for update;

  if not found then
    raise exception 'Profile not found' using errcode = 'P0002';
  end if;

  if v_profile.account_status <> 'active' then
    raise exception 'Account is not active and cannot create listings' using errcode = '42501';
  end if;

  -- Basic validation
  if char_length(trim(coalesce(p_title, ''))) < 3 or char_length(p_title) > 140 then
    raise exception 'Listing title must be between 3 and 140 characters' using errcode = '22023';
  end if;

  if p_price_paise is null or p_price_paise < 0 then
    raise exception 'Invalid listing price' using errcode = '22023';
  end if;

  if p_lat is null or p_lng is null or p_lat < -90 or p_lat > 90 or p_lng < -180 or p_lng > 180 then
    raise exception 'Valid latitude and longitude are required' using errcode = '22023';
  end if;

  if jsonb_typeof(p_images) <> 'array' then
    raise exception 'Images must be an array' using errcode = '22023';
  end if;

  if jsonb_array_length(p_images) > 10 then
    raise exception 'Maximum 10 images allowed per listing' using errcode = '22023';
  end if;

  -- Validate category exists and is active
  if not exists (select 1 from public.categories where id = p_category_id and is_active = true) then
    raise exception 'Invalid or inactive category' using errcode = '22023';
  end if;

  if p_subcategory_id is not null and not exists (
    select 1 from public.subcategories
    where id = p_subcategory_id and category_id = p_category_id and is_active = true
  ) then
    raise exception 'Invalid subcategory for selected category' using errcode = '22023';
  end if;

  -- Determine fee & moderation settings server-side
  v_listing_fee_paise := private.get_setting_bigint('listing_fee_paise', 100);
  v_expiry_days := private.get_setting_bigint('listing_expiry_days', 60);
  select coalesce((value #>> '{}')::boolean, false)
    into v_require_moderation
    from public.platform_settings
    where key = 'require_listing_moderation';

  -- Atomically check & consume first-free entitlement
  if not v_profile.free_listing_used then
    v_is_free := true;
    v_status := case when v_require_moderation then 'pending_review'::public.listing_status else 'active'::public.listing_status end;

    update public.profiles
      set free_listing_used = true,
          free_listing_used_at = now()
      where id = v_user_id;
  else
    v_is_free := false;
    v_status := 'pending_payment';
  end if;

  insert into public.listings (
    seller_id, title, description, category_id, subcategory_id,
    price_paise, original_price_paise, is_negotiable, condition,
    area, city, state, location, delivery_option,
    status, is_free_listing, specifications,
    published_at, expires_at
  )
  values (
    v_user_id, trim(p_title), coalesce(p_description, ''), p_category_id, p_subcategory_id,
    p_price_paise, p_original_price_paise, coalesce(p_is_negotiable, true), p_condition,
    trim(coalesce(p_area, '')), trim(coalesce(p_city, '')), p_state,
    extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography,
    p_delivery_option,
    v_status, v_is_free, coalesce(p_specifications, '{}'::jsonb),
    case when v_status = 'active' then now() else null end,
    case when v_status = 'active' then now() + make_interval(days => v_expiry_days::integer) else null end
  )
  returning * into v_listing;

  -- Insert validated image references (path must belong to seller's folder)
  for v_image in select * from jsonb_array_elements(p_images)
  loop
    if (v_image ->> 'storage_path') is null
       or split_part(v_image ->> 'storage_path', '/', 1) <> v_user_id::text then
      raise exception 'Invalid image ownership path' using errcode = '42501';
    end if;

    insert into public.listing_images (
      listing_id, storage_path, public_url, sort_order, is_cover, width, height, size_bytes
    )
    values (
      v_listing.id,
      v_image ->> 'storage_path',
      v_image ->> 'public_url',
      v_idx,
      (v_idx = 0),
      nullif(v_image ->> 'width', '')::integer,
      nullif(v_image ->> 'height', '')::integer,
      nullif(v_image ->> 'size_bytes', '')::integer
    );
    v_idx := v_idx + 1;
  end loop;

  insert into public.listing_status_history (listing_id, from_status, to_status, changed_by, reason)
  values (
    v_listing.id,
    null,
    v_status,
    v_user_id,
    case when v_is_free then 'First free listing entitlement consumed' else 'Awaiting ₹1 listing fee payment' end
  );

  return jsonb_build_object(
    'listing_id', v_listing.id,
    'status', v_listing.status,
    'is_free_listing', v_is_free,
    'requires_payment', not v_is_free,
    'amount_due_paise', case when v_is_free then 0 else v_listing_fee_paise end,
    'currency', 'INR',
    'published_at', v_listing.published_at,
    'expires_at', v_listing.expires_at
  );
end;
$$;

revoke execute on function public.create_listing_atomic(
  text, text, uuid, uuid, bigint, bigint, boolean, public.listing_condition,
  text, text, text, double precision, double precision, public.delivery_option, jsonb, jsonb
) from public, anon;
grant execute on function public.create_listing_atomic(
  text, text, uuid, uuid, bigint, bigint, boolean, public.listing_condition,
  text, text, text, double precision, double precision, public.delivery_option, jsonb, jsonb
) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. VALIDATED SELLER LISTING STATUS TRANSITIONS (mark_sold / pause / resume)
-- -----------------------------------------------------------------------------

create or replace function public.transition_listing_status(
  p_listing_id uuid,
  p_target_status public.listing_status,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_listing public.listings%rowtype;
  v_allowed boolean := false;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_listing
  from public.listings
  where id = p_listing_id
  for update;

  if not found then
    raise exception 'Listing not found' using errcode = 'P0002';
  end if;

  if v_listing.seller_id <> v_user_id then
    raise exception 'Forbidden: only the seller can update this listing status' using errcode = '42501';
  end if;

  -- Strictly allowed seller transitions (cannot activate unpaid or removed listings)
  if v_listing.status = 'active' and p_target_status in ('sold', 'paused') then
    v_allowed := true;
  elsif v_listing.status = 'paused' and p_target_status in ('active', 'sold') then
    v_allowed := true;
  end if;

  if not v_allowed then
    raise exception 'Invalid listing status transition from % to %', v_listing.status, p_target_status
      using errcode = '22023';
  end if;

  update public.listings
    set status = p_target_status,
        sold_at = case when p_target_status = 'sold' then now() else sold_at end
    where id = p_listing_id;

  insert into public.listing_status_history (listing_id, from_status, to_status, changed_by, reason)
  values (p_listing_id, v_listing.status, p_target_status, v_user_id, p_reason);

  return jsonb_build_object(
    'listing_id', p_listing_id,
    'from_status', v_listing.status,
    'to_status', p_target_status,
    'updated_at', now()
  );
end;
$$;

revoke execute on function public.transition_listing_status(uuid, public.listing_status, text) from public, anon;
grant execute on function public.transition_listing_status(uuid, public.listing_status, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. RECORD LISTING VIEW (deduplicated per user per UTC day)
-- -----------------------------------------------------------------------------

create or replace function public.record_listing_view(p_listing_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_inserted integer;
begin
  if not exists (select 1 from public.listings where id = p_listing_id and status = 'active') then
    return;
  end if;

  if v_user_id is not null then
    insert into public.listing_views (listing_id, viewer_id)
    values (p_listing_id, v_user_id)
    on conflict (listing_id, viewer_id, viewed_on) do nothing;

    get diagnostics v_inserted = row_count;
    if v_inserted > 0 then
      update public.listings set views_count = views_count + 1 where id = p_listing_id;
    end if;
  end if;
end;
$$;

grant execute on function public.record_listing_view(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. CONSOLIDATED HOME FEED RPC (single round-trip)
-- Never exposes seller precise lat/lng; returns rounded distance_km only.
-- -----------------------------------------------------------------------------

create or replace function public.get_home_feed(
  p_lat double precision default null,
  p_lng double precision default null,
  p_radius_km integer default 20,
  p_section_limit integer default 12
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_point extensions.geography := null;
  v_limit integer := least(greatest(coalesce(p_section_limit, 12), 1), 30);
  v_radius_m double precision := least(greatest(coalesce(p_radius_km, 20), 5), 100) * 1000.0;
  v_featured jsonb;
  v_near_you jsonb;
  v_fresh_deals jsonb;
  v_popular jsonb;
  v_under_1000 jsonb;
  v_trusted_sellers jsonb;
begin
  if p_lat is not null and p_lng is not null then
    v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  end if;

  -- Featured active listings
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_featured
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured, l.featured_until,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified, p.is_business as seller_is_business,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active'
      and l.is_featured = true
      and (l.featured_until is null or l.featured_until > now())
    order by l.featured_until desc nulls last, l.created_at desc
    limit v_limit
  ) t;

  -- Near You (PostGIS indexed ST_DWithin)
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_near_you
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active'
      and (v_point is null or extensions.st_dwithin(l.location, v_point, v_radius_m))
    order by
      case when v_point is not null then extensions.st_distance(l.location, v_point) else 0 end asc,
      l.created_at desc
    limit v_limit
  ) t;

  -- Fresh Deals
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_fresh_deals
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active'
    order by l.created_at desc
    limit v_limit
  ) t;

  -- Popular Near You
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_popular
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active'
      and (v_point is null or extensions.st_dwithin(l.location, v_point, v_radius_m))
    order by (l.favorites_count * 3 + l.views_count) desc, l.created_at desc
    limit v_limit
  ) t;

  -- Under ₹1,000 (100000 paise)
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_under_1000
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active' and l.price_paise <= 100000
    order by l.created_at desc
    limit v_limit
  ) t;

  -- Trusted Sellers
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_trusted_sellers
  from (
    select
      p.id, p.full_name, p.avatar_url, p.business_name, p.business_logo,
      p.area, p.city, p.is_verified, p.is_business,
      p.rating, p.sold_count, p.active_listings_count, p.followers_count
    from public.profiles p
    where p.account_status = 'active'
      and (p.is_verified = true or p.is_business = true)
      and p.active_listings_count > 0
    order by p.rating desc, p.sold_count desc, p.followers_count desc
    limit v_limit
  ) t;

  return jsonb_build_object(
    'featured', v_featured,
    'near_you', v_near_you,
    'fresh_deals', v_fresh_deals,
    'popular_near_you', v_popular,
    'under_1000', v_under_1000,
    'trusted_sellers', v_trusted_sellers
  );
end;
$$;

grant execute on function public.get_home_feed(double precision, double precision, integer, integer) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. SEARCH & FILTER LISTINGS RPC (PostGIS + FTS + Trigram + Cursor Pagination)
-- -----------------------------------------------------------------------------

create or replace function public.search_listings(
  p_query text default null,
  p_category_id uuid default null,
  p_subcategory_id uuid default null,
  p_min_price_paise bigint default null,
  p_max_price_paise bigint default null,
  p_condition public.listing_condition default null,
  p_verified_only boolean default false,
  p_city text default null,
  p_lat double precision default null,
  p_lng double precision default null,
  p_radius_km integer default null,
  p_sort text default 'newest',
  p_cursor_created_at timestamptz default null,
  p_cursor_id uuid default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_point extensions.geography := null;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_tsq tsquery := null;
  v_items jsonb;
  v_next_cursor jsonb := null;
  v_last record;
begin
  if p_lat is not null and p_lng is not null then
    v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  end if;

  if nullif(trim(coalesce(p_query, '')), '') is not null then
    v_tsq := websearch_to_tsquery('english', trim(p_query));
  end if;

  select coalesce(jsonb_agg(row_to_json(rows)), '[]'::jsonb) into v_items
  from (
    select
      l.id, l.seller_id, l.title, l.category_id, l.subcategory_id,
      l.price_paise, l.original_price_paise, l.is_negotiable, l.condition,
      l.area, l.city, l.delivery_option, l.is_featured, l.featured_until,
      l.views_count, l.favorites_count, l.created_at,
      p.full_name as seller_name, p.is_verified as seller_verified, p.is_business as seller_is_business,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1) else null end as distance_km,
      exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id) as is_favorited
    from public.listings l
    join public.profiles p on p.id = l.seller_id
    where l.status = 'active'
      and (p_category_id is null or l.category_id = p_category_id)
      and (p_subcategory_id is null or l.subcategory_id = p_subcategory_id)
      and (p_min_price_paise is null or l.price_paise >= p_min_price_paise)
      and (p_max_price_paise is null or l.price_paise <= p_max_price_paise)
      and (p_condition is null or l.condition = p_condition)
      and (not coalesce(p_verified_only, false) or p.is_verified = true)
      and (nullif(trim(coalesce(p_city, '')), '') is null or lower(l.city) = lower(trim(p_city)))
      and (
        v_point is null or p_radius_km is null
        or extensions.st_dwithin(l.location, v_point, least(greatest(p_radius_km, 5), 100) * 1000.0)
      )
      and (
        v_tsq is null
        or l.search_vector @@ v_tsq
        or l.title ilike '%' || trim(p_query) || '%'
      )
      and (
        p_cursor_created_at is null or p_cursor_id is null
        or (p_sort = 'newest' and (l.created_at, l.id) < (p_cursor_created_at, p_cursor_id))
      )
    order by
      (l.is_featured and (l.featured_until is null or l.featured_until > now())) desc,
      case when p_sort = 'price_asc' then l.price_paise end asc nulls last,
      case when p_sort = 'price_desc' then l.price_paise end desc nulls last,
      case when p_sort = 'distance' and v_point is not null then extensions.st_distance(l.location, v_point) end asc nulls last,
      case when p_sort = 'popular' then (l.favorites_count * 3 + l.views_count) end desc nulls last,
      l.created_at desc,
      l.id desc
    limit v_limit
  ) rows;

  if jsonb_array_length(v_items) = v_limit then
    select
      v_items -> (v_limit - 1) ->> 'created_at' as c_at,
      v_items -> (v_limit - 1) ->> 'id' as c_id
    into v_last;
    v_next_cursor := jsonb_build_object('created_at', v_last.c_at, 'id', v_last.c_id);
  end if;

  return jsonb_build_object(
    'items', v_items,
    'next_cursor', v_next_cursor,
    'has_more', (v_next_cursor is not null)
  );
end;
$$;

grant execute on function public.search_listings(
  text, uuid, uuid, bigint, bigint, public.listing_condition, boolean, text,
  double precision, double precision, integer, text, timestamptz, uuid, integer
) to anon, authenticated;
