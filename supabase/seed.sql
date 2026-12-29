-- =============================================================================
-- ZellDaddy Seed Data (Idempotent — safe to run repeatedly)
-- Seeds: 12 Categories, Subcategories, Admin Roles/Permissions, Platform Settings
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ALL 12 ZELLDADDY CATEGORIES
-- -----------------------------------------------------------------------------

insert into public.categories (name, slug, icon_key, description, is_active, is_popular, sort_order, spec_schema)
values
  ('Mobiles', 'mobiles', 'smartphone', 'Smartphones, tablets, and mobile accessories', true, true, 1,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"storage","label":"Storage","type":"text"},{"key":"ram","label":"RAM","type":"text"},{"key":"warranty","label":"Warranty","type":"boolean"}]'::jsonb),
  ('Cars', 'cars', 'directions_car', 'Used cars, SUVs, and commercial vehicles', true, true, 2,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"model","label":"Model","type":"text"},{"key":"year","label":"Year","type":"number"},{"key":"fuel_type","label":"Fuel Type","type":"text"},{"key":"km_driven","label":"KM Driven","type":"number"}]'::jsonb),
  ('Bikes', 'bikes', 'two_wheeler', 'Motorcycles, scooters, and bicycles', true, true, 3,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"year","label":"Year","type":"number"},{"key":"km_driven","label":"KM Driven","type":"number"}]'::jsonb),
  ('Electronics', 'electronics', 'devices', 'Laptops, TVs, cameras, audio, and gadgets', true, true, 4,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"warranty","label":"Warranty","type":"boolean"}]'::jsonb),
  ('Furniture', 'furniture', 'chair', 'Sofas, beds, tables, and home decor', true, false, 5,
   '[{"key":"material","label":"Material","type":"text"},{"key":"dimensions","label":"Dimensions","type":"text"}]'::jsonb),
  ('Fashion', 'fashion', 'checkroom', 'Clothing, footwear, watches, and accessories', true, false, 6,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"size","label":"Size","type":"text"},{"key":"gender","label":"Category","type":"text"}]'::jsonb),
  ('Appliances', 'appliances', 'kitchen', 'Refrigerators, washing machines, ACs, and kitchen appliances', true, false, 7,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"capacity","label":"Capacity","type":"text"},{"key":"warranty","label":"Warranty","type":"boolean"}]'::jsonb),
  ('Properties', 'properties', 'home', 'Houses, apartments, plots, and commercial spaces', true, true, 8,
   '[{"key":"listing_type","label":"Sale or Rent","type":"text"},{"key":"bhk","label":"BHK","type":"number"},{"key":"area_sqft","label":"Area (sq.ft)","type":"number"}]'::jsonb),
  ('Gaming', 'gaming', 'sports_esports', 'Consoles, games, gaming PCs, and accessories', true, false, 9,
   '[{"key":"platform","label":"Platform","type":"text"},{"key":"warranty","label":"Warranty","type":"boolean"}]'::jsonb),
  ('Sports', 'sports', 'sports_soccer', 'Fitness equipment, bicycles, and outdoor gear', true, false, 10,
   '[{"key":"brand","label":"Brand","type":"text"},{"key":"sport_type","label":"Sport","type":"text"}]'::jsonb),
  ('Books', 'books', 'menu_book', 'Textbooks, novels, competitive exam guides, and stationery', true, false, 11,
   '[{"key":"author","label":"Author","type":"text"},{"key":"edition","label":"Edition","type":"text"}]'::jsonb),
  ('Others', 'others', 'category', 'Everything else worth buying or selling locally', true, false, 12,
   '[]'::jsonb)
on conflict (slug) do update
  set name = excluded.name,
      icon_key = excluded.icon_key,
      description = excluded.description,
      is_active = excluded.is_active,
      is_popular = excluded.is_popular,
      sort_order = excluded.sort_order,
      spec_schema = excluded.spec_schema,
      updated_at = now();

-- -----------------------------------------------------------------------------
-- 2. SUBCATEGORIES
-- -----------------------------------------------------------------------------

with sub_data (category_slug, name, slug, sort_order) as (
  values
    ('mobiles', 'Smartphones', 'smartphones', 1),
    ('mobiles', 'Tablets', 'tablets', 2),
    ('mobiles', 'Smartwatches', 'smartwatches', 3),
    ('mobiles', 'Mobile Accessories', 'mobile-accessories', 4),
    ('cars', 'Hatchback', 'hatchback', 1),
    ('cars', 'Sedan', 'sedan', 2),
    ('cars', 'SUV', 'suv', 3),
    ('cars', 'Electric Cars', 'electric-cars', 4),
    ('bikes', 'Motorcycles', 'motorcycles', 1),
    ('bikes', 'Scooters', 'scooters', 2),
    ('bikes', 'Bicycles', 'bicycles', 3),
    ('electronics', 'Laptops', 'laptops', 1),
    ('electronics', 'TVs & Monitors', 'tvs-monitors', 2),
    ('electronics', 'Cameras', 'cameras', 3),
    ('electronics', 'Audio & Headphones', 'audio-headphones', 4),
    ('furniture', 'Sofas & Seating', 'sofas-seating', 1),
    ('furniture', 'Beds & Mattresses', 'beds-mattresses', 2),
    ('furniture', 'Tables & Desks', 'tables-desks', 3),
    ('furniture', 'Storage & Wardrobes', 'storage-wardrobes', 4),
    ('fashion', 'Men', 'men', 1),
    ('fashion', 'Women', 'women', 2),
    ('fashion', 'Kids', 'kids', 3),
    ('fashion', 'Watches & Jewelry', 'watches-jewelry', 4),
    ('appliances', 'Refrigerators', 'refrigerators', 1),
    ('appliances', 'Washing Machines', 'washing-machines', 2),
    ('appliances', 'Air Conditioners', 'air-conditioners', 3),
    ('appliances', 'Kitchen Appliances', 'kitchen-appliances', 4),
    ('properties', 'Apartments for Sale', 'apartments-sale', 1),
    ('properties', 'Apartments for Rent', 'apartments-rent', 2),
    ('properties', 'Houses & Villas', 'houses-villas', 3),
    ('properties', 'Plots & Land', 'plots-land', 4),
    ('gaming', 'Consoles', 'consoles', 1),
    ('gaming', 'Video Games', 'video-games', 2),
    ('gaming', 'Gaming PCs & Parts', 'gaming-pcs', 3),
    ('sports', 'Gym & Fitness', 'gym-fitness', 1),
    ('sports', 'Outdoor Gear', 'outdoor-gear', 2),
    ('sports', 'Team Sports', 'team-sports', 3),
    ('books', 'Academic & Exams', 'academic-exams', 1),
    ('books', 'Fiction & Non-Fiction', 'fiction-non-fiction', 2),
    ('others', 'Collectibles', 'collectibles', 1),
    ('others', 'Miscellaneous', 'miscellaneous', 2)
)
insert into public.subcategories (category_id, name, slug, sort_order)
select c.id, s.name, s.slug, s.sort_order
from sub_data s
join public.categories c on c.slug = s.category_slug
on conflict (category_id, slug) do update
  set name = excluded.name,
      sort_order = excluded.sort_order,
      updated_at = now();

-- -----------------------------------------------------------------------------
-- 3. ADMIN ROLES & PERMISSIONS
-- -----------------------------------------------------------------------------

insert into public.admin_roles (name, description)
values
  ('super_admin', 'Full platform access including settings, payments, and role management'),
  ('moderator', 'Listing and user moderation, report resolution, business verification'),
  ('support', 'Read-only user/listing lookup and report triage'),
  ('finance', 'Payment monitoring, refunds, and revenue analytics')
on conflict (name) do nothing;

with role_perms (role_name, permission_key) as (
  values
    ('super_admin', '*'),
    ('moderator', 'listings.moderate'),
    ('moderator', 'users.suspend'),
    ('moderator', 'reports.manage'),
    ('moderator', 'verifications.manage'),
    ('support', 'users.read'),
    ('support', 'listings.read'),
    ('support', 'reports.read'),
    ('finance', 'payments.read'),
    ('finance', 'payments.refund'),
    ('finance', 'analytics.read')
)
insert into public.admin_permissions (role_id, permission_key)
select r.id, p.permission_key
from role_perms p
join public.admin_roles r on r.name = p.role_name
on conflict (role_id, permission_key) do nothing;

-- -----------------------------------------------------------------------------
-- 4. PLATFORM SETTINGS (Server-side source of truth for fees & rules)
-- -----------------------------------------------------------------------------

insert into public.platform_settings (key, value, description, is_public)
values
  ('listing_fee_paise', '100'::jsonb, 'Fee in paise for 2nd and subsequent listings (₹1 = 100 paise)', true),
  ('boost_fee_paise', '1900'::jsonb, 'Optional listing boost fee in paise (₹19 = 1900 paise)', true),
  ('boost_duration_hours', '168'::jsonb, 'Listing boost duration in hours (7 days)', true),
  ('listing_expiry_days', '60'::jsonb, 'Default listing expiration window in days', true),
  ('max_listing_images', '10'::jsonb, 'Maximum images allowed per listing', true),
  ('require_listing_moderation', 'false'::jsonb, 'If true, new listings enter pending_review before active', false),
  ('supported_radii_km', '[5, 10, 20, 50, 100]'::jsonb, 'Allowed nearby search radii in kilometers', true)
on conflict (key) do update
  set description = excluded.description,
      is_public = excluded.is_public;
