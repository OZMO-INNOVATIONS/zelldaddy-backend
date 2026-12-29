-- =============================================================================
-- Migration 09: Listing Detail, Public Seller Profile, and Chat List RPCs
-- Resolves RLS join limitation on public.profiles (which intentionally hides
-- PII from direct cross-user SELECTs) by exposing safe non-PII RPC projections.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. GET FULL LISTING DETAIL (single round-trip, never exposes seller PII)
-- -----------------------------------------------------------------------------

create or replace function public.get_listing_detail(
  p_listing_id uuid,
  p_lat double precision default null,
  p_lng double precision default null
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
  v_result jsonb;
begin
  if p_lat is not null and p_lng is not null then
    v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  end if;

  select jsonb_build_object(
    'id', l.id,
    'seller_id', l.seller_id,
    'title', l.title,
    'description', l.description,
    'category_id', l.category_id,
    'category_slug', c.slug,
    'category_name', c.name,
    'subcategory_id', l.subcategory_id,
    'subcategory_name', sc.name,
    'price_paise', l.price_paise,
    'original_price_paise', l.original_price_paise,
    'currency', l.currency,
    'is_negotiable', l.is_negotiable,
    'condition', l.condition,
    'area', l.area,
    'city', l.city,
    'state', l.state,
    'distance_km', case
      when v_point is not null then round((extensions.st_distance(l.location, v_point) / 1000.0)::numeric, 1)
      else null
    end,
    'delivery_option', l.delivery_option,
    'status', l.status,
    'is_featured', l.is_featured,
    'featured_until', l.featured_until,
    'specifications', l.specifications,
    'views_count', l.views_count,
    'favorites_count', l.favorites_count,
    'is_favorited', case
      when v_user_id is not null then exists(
        select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id
      )
      else false
    end,
    'created_at', l.created_at,
    'updated_at', l.updated_at,
    'images', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', li.id,
          'storage_path', li.storage_path,
          'public_url', li.public_url,
          'sort_order', li.sort_order,
          'is_cover', li.is_cover
        ) order by li.is_cover desc, li.sort_order asc
      )
      from public.listing_images li
      where li.listing_id = l.id
    ), '[]'::jsonb),
    'seller', jsonb_build_object(
      'id', p.id,
      'full_name', p.full_name,
      'avatar_url', p.avatar_url,
      'area', p.area,
      'city', p.city,
      'is_verified', p.is_verified,
      'is_business', p.is_business,
      'business_name', p.business_name,
      'business_logo', p.business_logo,
      'active_listings_count', p.active_listings_count,
      'sold_count', p.sold_count,
      'followers_count', p.followers_count,
      'rating', p.rating,
      'rating_count', p.rating_count,
      'response_rate', p.response_rate,
      'response_time_minutes', p.response_time_minutes,
      'created_at', p.created_at,
      'is_following', case
        when v_user_id is not null then exists(
          select 1 from public.seller_follows sf where sf.follower_id = v_user_id and sf.seller_id = p.id
        )
        else false
      end
    )
  )
  into v_result
  from public.listings l
  join public.profiles p on p.id = l.seller_id
  join public.categories c on c.id = l.category_id
  left join public.subcategories sc on sc.id = l.subcategory_id
  where l.id = p_listing_id
    and (
      l.status = 'active'
      or (v_user_id is not null and l.seller_id = v_user_id)
      or (v_user_id is not null and (select private.is_admin()))
    );

  return v_result;
end;
$$;

grant execute on function public.get_listing_detail(uuid, double precision, double precision) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. GET PUBLIC SELLER PROFILE + ACTIVE LISTINGS (never exposes PII)
-- -----------------------------------------------------------------------------

create or replace function public.get_public_seller_profile(p_seller_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_seller jsonb;
  v_listings jsonb;
begin
  select jsonb_build_object(
    'id', p.id,
    'full_name', p.full_name,
    'avatar_url', p.avatar_url,
    'area', p.area,
    'city', p.city,
    'state', p.state,
    'is_verified', p.is_verified,
    'is_business', p.is_business,
    'business_name', p.business_name,
    'business_description', p.business_description,
    'business_logo', p.business_logo,
    'active_listings_count', p.active_listings_count,
    'sold_count', p.sold_count,
    'followers_count', p.followers_count,
    'rating', p.rating,
    'rating_count', p.rating_count,
    'response_rate', p.response_rate,
    'response_time_minutes', p.response_time_minutes,
    'created_at', p.created_at,
    'is_following', case
      when v_user_id is not null then exists(
        select 1 from public.seller_follows sf where sf.follower_id = v_user_id and sf.seller_id = p.id
      )
      else false
    end
  )
  into v_seller
  from public.profiles p
  where p.id = p_seller_id
    and p.account_status = 'active';

  if v_seller is null then
    return null;
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_listings
  from (
    select
      l.id, l.title, l.price_paise, l.original_price_paise, l.condition,
      l.area, l.city, l.is_negotiable, l.is_featured, l.views_count,
      l.favorites_count, l.created_at,
      (select li.public_url from public.listing_images li where li.listing_id = l.id order by li.is_cover desc, li.sort_order asc limit 1) as cover_image_url,
      case
        when v_user_id is not null then exists(select 1 from public.favorites f where f.user_id = v_user_id and f.listing_id = l.id)
        else false
      end as is_favorited
    from public.listings l
    where l.seller_id = p_seller_id
      and l.status = 'active'
    order by l.created_at desc
    limit 40
  ) t;

  return jsonb_build_object(
    'seller', v_seller,
    'listings', v_listings
  );
end;
$$;

grant execute on function public.get_public_seller_profile(uuid) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. GET MY CONVERSATIONS (joins safe counterpart profile + listing summary)
-- -----------------------------------------------------------------------------

create or replace function public.get_my_conversations(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_items jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_items
  from (
    select
      c.id,
      c.listing_id,
      c.buyer_id,
      c.seller_id,
      c.last_message_id,
      c.last_message_preview,
      c.last_message_type,
      c.last_message_at,
      case when c.buyer_id = v_user_id then c.buyer_unread_count else c.seller_unread_count end as unread_count,
      (c.buyer_id = v_user_id) as is_buying,
      c.created_at,
      jsonb_build_object(
        'id', l.id,
        'title', l.title,
        'price_paise', l.price_paise,
        'status', l.status,
        'area', l.area,
        'city', l.city,
        'cover_image_url', (
          select li.public_url from public.listing_images li
          where li.listing_id = l.id
          order by li.is_cover desc, li.sort_order asc
          limit 1
        )
      ) as listing,
      jsonb_build_object(
        'id', other.id,
        'full_name', other.full_name,
        'avatar_url', other.avatar_url,
        'is_verified', other.is_verified,
        'area', other.area,
        'city', other.city,
        'rating', other.rating,
        'response_rate', other.response_rate
      ) as other_user
    from public.conversations c
    join public.listings l on l.id = c.listing_id
    join public.profiles other
      on other.id = case when c.buyer_id = v_user_id then c.seller_id else c.buyer_id end
    where (c.buyer_id = v_user_id and not c.is_archived_by_buyer)
       or (c.seller_id = v_user_id and not c.is_archived_by_seller)
    order by coalesce(c.last_message_at, c.created_at) desc
    limit v_limit
  ) t;

  return v_items;
end;
$$;

revoke execute on function public.get_my_conversations(integer) from public, anon;
grant execute on function public.get_my_conversations(integer) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. MARK ALL CONVERSATIONS READ
-- -----------------------------------------------------------------------------

create or replace function public.mark_all_conversations_read()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  update public.conversations
    set buyer_unread_count = 0
    where buyer_id = v_user_id and buyer_unread_count > 0;

  update public.conversations
    set seller_unread_count = 0
    where seller_id = v_user_id and seller_unread_count > 0;
end;
$$;

revoke execute on function public.mark_all_conversations_read() from public, anon;
grant execute on function public.mark_all_conversations_read() to authenticated;
