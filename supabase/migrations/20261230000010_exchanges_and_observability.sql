-- =============================================================================
-- Migration 10: Exchange Management, API Activity Logs & Background Jobs
-- Preserves all existing tables and extends ZellDaddy cleanly.
-- =============================================================================

do $$ begin
  create type public.exchange_status as enum (
    'pending',
    'accepted',
    'rejected',
    'completed',
    'cancelled',
    'disputed',
    'expired'
  );
exception when duplicate_object then null; end $$;

-- -----------------------------------------------------------------------------
-- 1. EXCHANGE REQUESTS
-- -----------------------------------------------------------------------------

create table if not exists public.exchange_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete restrict,
  receiver_id uuid not null references public.profiles(id) on delete restrict,
  requested_listing_id uuid not null references public.listings(id) on delete restrict,
  offered_listing_id uuid references public.listings(id) on delete restrict,
  cash_topup_paise bigint not null default 0 check (cash_topup_paise >= 0),
  message text check (message is null or char_length(message) <= 1000),
  status public.exchange_status not null default 'pending',
  expires_at timestamptz not null default (now() + interval '7 days'),
  responded_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_id <> receiver_id)
);

-- Prevent duplicate active pending exchange requests for the same listing pair & requester
create unique index if not exists idx_exchange_unique_pending
  on public.exchange_requests (requester_id, requested_listing_id, coalesce(offered_listing_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'pending';

create index if not exists idx_exchange_requester on public.exchange_requests (requester_id, created_at desc);
create index if not exists idx_exchange_receiver on public.exchange_requests (receiver_id, created_at desc);
create index if not exists idx_exchange_status on public.exchange_requests (status, created_at desc);
create index if not exists idx_exchange_requested_listing on public.exchange_requests (requested_listing_id);

drop trigger if exists trg_exchange_requests_updated_at on public.exchange_requests;
create trigger trg_exchange_requests_updated_at
  before update on public.exchange_requests
  for each row execute function public.handle_updated_at();

-- -----------------------------------------------------------------------------
-- 2. EXCHANGE ITEMS (supports multi-item exchange bundles)
-- -----------------------------------------------------------------------------

create table if not exists public.exchange_items (
  id uuid primary key default gen_random_uuid(),
  exchange_id uuid not null references public.exchange_requests(id) on delete cascade,
  listing_id uuid not null references public.listings(id) on delete restrict,
  side text not null check (side in ('offered', 'requested')),
  created_at timestamptz not null default now(),
  unique (exchange_id, listing_id)
);

create index if not exists idx_exchange_items_exchange on public.exchange_items (exchange_id);

-- -----------------------------------------------------------------------------
-- 3. EXCHANGE STATUS HISTORY (immutable audit trail)
-- -----------------------------------------------------------------------------

create table if not exists public.exchange_status_history (
  id uuid primary key default gen_random_uuid(),
  exchange_id uuid not null references public.exchange_requests(id) on delete cascade,
  from_status public.exchange_status,
  to_status public.exchange_status not null,
  changed_by uuid references public.profiles(id) on delete set null,
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists idx_exchange_history_exchange on public.exchange_status_history (exchange_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 4. API ACTIVITY LOGS (never stores tokens, OTPs, passwords, or PII)
-- -----------------------------------------------------------------------------

create table if not exists public.api_activity_logs (
  id uuid primary key default gen_random_uuid(),
  request_id text not null,
  method text not null,
  endpoint text not null,
  status_code integer not null,
  duration_ms integer not null check (duration_ms >= 0),
  error_code text,
  environment text not null default 'production',
  created_at timestamptz not null default now()
);

create index if not exists idx_api_logs_created on public.api_activity_logs (created_at desc);
create index if not exists idx_api_logs_status on public.api_activity_logs (status_code, created_at desc);

-- -----------------------------------------------------------------------------
-- 5. BACKGROUND JOBS TRACKING
-- -----------------------------------------------------------------------------

create table if not exists public.background_jobs (
  id uuid primary key default gen_random_uuid(),
  job_type text not null,
  idempotency_key text unique,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts >= 1),
  last_error text,
  scheduled_for timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_background_jobs_pending on public.background_jobs (status, scheduled_for)
  where status in ('queued', 'failed');

drop trigger if exists trg_background_jobs_updated_at on public.background_jobs;
create trigger trg_background_jobs_updated_at
  before update on public.background_jobs
  for each row execute function public.handle_updated_at();

-- -----------------------------------------------------------------------------
-- 6. ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------

alter table public.exchange_requests enable row level security;
alter table public.exchange_items enable row level security;
alter table public.exchange_status_history enable row level security;
alter table public.api_activity_logs enable row level security;
alter table public.background_jobs enable row level security;

create policy exchange_requests_select_participant
  on public.exchange_requests for select to authenticated
  using (
    requester_id = (select auth.uid())
    or receiver_id = (select auth.uid())
    or (select private.is_admin())
  );

create policy exchange_requests_insert_requester
  on public.exchange_requests for insert to authenticated
  with check (
    requester_id = (select auth.uid())
    and requester_id <> receiver_id
    and status = 'pending'
  );

create policy exchange_items_select_participant
  on public.exchange_items for select to authenticated
  using (
    exists (
      select 1 from public.exchange_requests er
      where er.id = exchange_id
        and (
          er.requester_id = (select auth.uid())
          or er.receiver_id = (select auth.uid())
          or (select private.is_admin())
        )
    )
  );

create policy exchange_history_select_participant
  on public.exchange_status_history for select to authenticated
  using (
    exists (
      select 1 from public.exchange_requests er
      where er.id = exchange_id
        and (
          er.requester_id = (select auth.uid())
          or er.receiver_id = (select auth.uid())
          or (select private.is_admin())
        )
    )
  );

-- api_activity_logs: strictly super_admin read only (writes via backend service)
create policy api_activity_logs_select_super_admin
  on public.api_activity_logs for select to authenticated
  using ((select private.is_super_admin()));

-- background_jobs: zero client policies (service_role / backend pool only)
