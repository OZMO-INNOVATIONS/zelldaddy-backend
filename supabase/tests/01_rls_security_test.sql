-- =============================================================================
-- pgTAP / SQL Test Suite 01: RLS & Security Verification
-- Run with: supabase test db (requires local Supabase + pgTAP)
-- =============================================================================
begin;

select plan(6);

-- Test 1: Every table in public schema has RLS enabled
select is(
  (select count(*)::int from pg_tables t
   join pg_class c on c.relname = t.tablename
   join pg_namespace n on n.oid = c.relnamespace and n.nspname = t.schemaname
   where t.schemaname = 'public' and c.relrowsecurity = false),
  0,
  'All public tables must have RLS enabled'
);

-- Test 2: All 12 ZellDaddy categories are seeded
select is(
  (select count(*)::int from public.categories),
  12,
  'All 12 ZellDaddy categories must exist'
);

-- Test 3: settle_verified_payment is NOT executable by anon or authenticated
select is(
  has_function_privilege('authenticated', 'public.settle_verified_payment(text,text,text,jsonb)', 'execute'),
  false,
  'authenticated must NOT execute settle_verified_payment'
);

select is(
  has_function_privilege('anon', 'public.settle_verified_payment(text,text,text,jsonb)', 'execute'),
  false,
  'anon must NOT execute settle_verified_payment'
);

-- Test 4: Server-side platform fees seeded correctly (₹1 = 100 paise, ₹19 = 1900 paise)
select is(
  (select (value #>> '{}')::int from public.platform_settings where key = 'listing_fee_paise'),
  100,
  'listing_fee_paise must be 100 (₹1)'
);

select is(
  (select (value #>> '{}')::int from public.platform_settings where key = 'boost_fee_paise'),
  1900,
  'boost_fee_paise must be 1900 (₹19)'
);

select * from finish();
rollback;
