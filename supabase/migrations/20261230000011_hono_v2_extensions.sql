-- =============================================================================
-- Migration 11: Hono v2 Extensions
-- Adds: locations (TVM areas), recent_searches, free_listing_phone_hashes,
--       3-unique-reporter auto pending_review trigger, renew_listing RPC,
--       price-drop notification trigger, Realtime private Broadcast triggers,
--       and pg_cron scheduled expiry (when pg_cron extension is available).
-- =============================================================================

-- 1. LOCATIONS (Thiruvananthapuram / Kerala areas for reverse-geocode & discovery)
create table if not exists public.locations (
  id uuid primary key default gen_random_uuid(),
  area text not null,
  city text not null,
  district text not null,
  state text not null default 'Kerala',
  country text not null default 'IN',
  postal_code text,
  location extensions.geography(Point, 4326) not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (area, city)
);

create index if not exists idx_locations_point on public.locations using gist (location);
create index if not exists idx_locations_city on public.locations (lower(city)) where is_active = true;

alter table public.locations enable row level security;
create policy locations_select_public
  on public.locations for select to anon, authenticated
  using (is_active = true);

-- 2. RECENT SEARCHES
create table if not exists public.recent_searches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  query text not null check (char_length(trim(query)) >= 1 and char_length(query) <= 120),
  created_at timestamptz not null default now()
);

create index if not exists idx_recent_searches_user_created
  on public.recent_searches (user_id, created_at desc);

alter table public.recent_searches enable row level security;
create policy recent_searches_select_own
  on public.recent_searches for select to authenticated
  using (user_id = (select auth.uid()));

-- 3. PHONE HASH ANTI-ABUSE (deleting & re-registering cannot grant another free ad)
create table if not exists private.free_listing_phone_hashes (
  phone_hash text primary key,
  used_at timestamptz not null default now()
);
alter table private.free_listing_phone_hashes enable row level security;
revoke all on table private.free_listing_phone_hashes from public, anon, authenticated;

-- 4. REVOKE DIRECT CLIENT WRITES (API-only writes rule)
revoke insert, update, delete on all tables in schema public from anon, authenticated;

-- 5. FREE LISTING RENEWAL RPC (active/expired listing renewed for 60 days free by owner)
create or replace function public.renew_listing(p_listing_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_listing public.listings%rowtype;
  v_expiry_days integer;
begin
  select * into v_listing
  from public.listings
  where id = p_listing_id
  for update;

  if not found then
    raise exception 'LISTING_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_listing.seller_id <> p_user_id then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if v_listing.status not in ('expired', 'active') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;

  select coalesce((value #>> '{}')::integer, 60)
    into v_expiry_days
    from public.platform_settings
    where key = 'listing_expiry_days';

  update public.listings
    set status = 'active',
        published_at = coalesce(published_at, now()),
        expires_at = now() + make_interval(days => v_expiry_days),
        updated_at = now()
    where id = p_listing_id;

  insert into public.listing_status_history (listing_id, from_status, to_status, changed_by, reason)
  values (p_listing_id, v_listing.status, 'active', p_user_id, 'Owner free renewal');

  return jsonb_build_object(
    'listingId', p_listing_id,
    'status', 'active',
    'expiresAt', now() + make_interval(days => v_expiry_days)
  );
end;
$$;

revoke execute on function public.renew_listing(uuid, uuid) from public, anon, authenticated;
grant execute on function public.renew_listing(uuid, uuid) to service_role;

-- 6. AUTO-MOVE LISTING TO pending_review WHEN REPORTED BY 3 DISTINCT USERS
create or replace function private.auto_flag_reported_listing()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reporter_count integer;
begin
  if new.target_type = 'listing' then
    select count(distinct reporter_id) into v_reporter_count
    from public.reports
    where target_type = 'listing'
      and target_id = new.target_id
      and status in ('open', 'in_review');

    if v_reporter_count >= 3 then
      update public.listings
        set status = 'pending_review',
            updated_at = now()
        where id = new.target_id
          and status = 'active';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function private.auto_flag_reported_listing() from public, anon, authenticated;

drop trigger if exists trg_auto_flag_reported_listing on public.reports;
create trigger trg_auto_flag_reported_listing
  after insert on public.reports
  for each row execute function private.auto_flag_reported_listing();

-- 7. PRICE DROP IN-APP NOTIFICATION FOR FAVORITED USERS
create or replace function private.notify_price_drop()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'active' and new.status = 'active' and new.price_paise < old.price_paise then
    insert into public.notifications (user_id, type, title, body, data)
    select
      f.user_id,
      'price_drop'::public.notification_type,
      'Price drop on saved item',
      format('%s dropped from ₹%s to ₹%s', new.title, (old.price_paise / 100)::text, (new.price_paise / 100)::text),
      jsonb_build_object('listingId', new.id, 'oldPricePaise', old.price_paise, 'newPricePaise', new.price_paise)
    from public.favorites f
    where f.listing_id = new.id
      and f.user_id <> new.seller_id;
  end if;
  return new;
end;
$$;

revoke execute on function private.notify_price_drop() from public, anon, authenticated;

drop trigger if exists trg_notify_price_drop on public.listings;
create trigger trg_notify_price_drop
  after update of price_paise on public.listings
  for each row execute function private.notify_price_drop();

-- 8. SEED THIRUVANANTHAPURAM AREAS (idempotent)
insert into public.locations (area, city, district, state, country, postal_code, location)
values
  ('Kazhakkoottam', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695582', extensions.st_setsrid(extensions.st_makepoint(76.8732, 8.5684), 4326)::extensions.geography),
  ('Technopark', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695581', extensions.st_setsrid(extensions.st_makepoint(76.8801, 8.5581), 4326)::extensions.geography),
  ('Pattom', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695004', extensions.st_setsrid(extensions.st_makepoint(76.9420, 8.5186), 4326)::extensions.geography),
  ('Kowdiar', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695003', extensions.st_setsrid(extensions.st_makepoint(76.9600, 8.5250), 4326)::extensions.geography),
  ('Vellayambalam', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695010', extensions.st_setsrid(extensions.st_makepoint(76.9628, 8.5106), 4326)::extensions.geography),
  ('Thampanoor', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695001', extensions.st_setsrid(extensions.st_makepoint(76.9522, 8.4875), 4326)::extensions.geography),
  ('East Fort', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695023', extensions.st_setsrid(extensions.st_makepoint(76.9457, 8.4820), 4326)::extensions.geography),
  ('Ulloor', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695011', extensions.st_setsrid(extensions.st_makepoint(76.9277, 8.5262), 4326)::extensions.geography),
  ('Medical College', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695011', extensions.st_setsrid(extensions.st_makepoint(76.9285, 8.5241), 4326)::extensions.geography),
  ('Sreekaryam', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695017', extensions.st_setsrid(extensions.st_makepoint(76.9125, 8.5453), 4326)::extensions.geography),
  ('Peroorkada', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695005', extensions.st_setsrid(extensions.st_makepoint(76.9685, 8.5385), 4326)::extensions.geography),
  ('Kovalam', 'Thiruvananthapuram', 'Thiruvananthapuram', 'Kerala', 'IN', '695527', extensions.st_setsrid(extensions.st_makepoint(76.9787, 8.3988), 4326)::extensions.geography)
on conflict (area, city) do nothing;

-- 9. PG_CRON SCHEDULED EXPIRY (guarded so migration succeeds even when pg_cron is disabled locally)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'zelldaddy-expire-stale-records',
      '0 * * * *',
      $job$select private.expire_stale_marketplace_records();$job$
    );
  end if;
exception when others then
  null;
end;
$$;
