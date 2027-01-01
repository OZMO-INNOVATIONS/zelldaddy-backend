-- =============================================================================
-- Migration 12: Fix anon RLS policies calling private.is_admin()
-- Separates anon (pure boolean column check) from authenticated (admin override)
-- so anonymous Data API queries never fail with "permission denied for function is_admin".
-- =============================================================================

-- Categories
drop policy if exists categories_select_public on public.categories;
create policy categories_select_anon
  on public.categories for select to anon
  using (is_active = true);
create policy categories_select_authenticated
  on public.categories for select to authenticated
  using (is_active = true or (select private.is_admin()));

-- Subcategories
drop policy if exists subcategories_select_public on public.subcategories;
create policy subcategories_select_anon
  on public.subcategories for select to anon
  using (is_active = true);
create policy subcategories_select_authenticated
  on public.subcategories for select to authenticated
  using (is_active = true or (select private.is_admin()));

-- Platform settings
drop policy if exists platform_settings_select_public_or_admin on public.platform_settings;
create policy platform_settings_select_anon
  on public.platform_settings for select to anon
  using (is_public = true);
create policy platform_settings_select_authenticated
  on public.platform_settings for select to authenticated
  using (is_public = true or (select private.is_admin()));
