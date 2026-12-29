-- =============================================================================
-- Performance Verification Queries (EXPLAIN ANALYZE)
-- Run against a seeded staging database to verify index usage.
-- =============================================================================

-- 1. Active listings newest feed (should use idx_listings_active_created)
explain analyze
select id, title, price_paise, area, city, created_at
from public.listings
where status = 'active'
order by created_at desc, id desc
limit 20;

-- 2. Nearby listings within 20 km using PostGIS GIST index (idx_listings_active_location)
explain analyze
select id, title, price_paise,
       round((extensions.st_distance(location, extensions.st_setsrid(extensions.st_makepoint(77.5946, 12.9716), 4326)::extensions.geography) / 1000.0)::numeric, 1) as distance_km
from public.listings
where status = 'active'
  and extensions.st_dwithin(
    location,
    extensions.st_setsrid(extensions.st_makepoint(77.5946, 12.9716), 4326)::extensions.geography,
    20000
  )
order by distance_km asc
limit 20;

-- 3. Full-text search (should use idx_listings_active_fts)
explain analyze
select id, title, price_paise
from public.listings
where status = 'active'
  and search_vector @@ websearch_to_tsquery('english', 'iphone')
limit 20;

-- 4. Conversation messages cursor pagination (should use idx_messages_conversation_created)
explain analyze
select id, sender_id, message_type, body, created_at
from public.messages
where conversation_id = '00000000-0000-0000-0000-000000000001'
order by created_at desc, id desc
limit 30;
