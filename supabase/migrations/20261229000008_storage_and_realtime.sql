-- =============================================================================
-- Migration 08: Supabase Storage Buckets, Security Policies & Realtime Publication
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. STORAGE BUCKETS
-- -----------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  (
    'avatars',
    'avatars',
    true,
    5242880, -- 5 MiB
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'listing-images',
    'listing-images',
    true,
    8388608, -- 8 MiB
    array['image/jpeg', 'image/png', 'image/webp', 'image/heic']
  ),
  (
    'chat-attachments',
    'chat-attachments',
    false, -- strictly private, accessed via signed URLs
    10485760, -- 10 MiB
    array['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'business-assets',
    'business-assets',
    true,
    5242880, -- 5 MiB
    array['image/jpeg', 'image/png', 'image/webp']
  )
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- 2. STORAGE POLICIES (path convention: <user_id>/<filename> or <conversation_id>/<user_id>/<filename>)
-- Note: upsert requires INSERT + SELECT + UPDATE policies.
-- -----------------------------------------------------------------------------

-- Avatars: public read, owner write/replace/delete inside own folder
create policy avatars_public_read
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'avatars');

create policy avatars_owner_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy avatars_owner_update
  on storage.objects for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy avatars_owner_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Listing images: public read, owner insert/update/delete under <user_id>/<listing_id>/...
create policy listing_images_storage_public_read
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'listing-images');

create policy listing_images_storage_owner_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'listing-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy listing_images_storage_owner_update
  on storage.objects for update to authenticated
  using (
    bucket_id = 'listing-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'listing-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy listing_images_storage_owner_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'listing-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Business assets: public read, owner write inside <user_id>/...
create policy business_assets_public_read
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'business-assets');

create policy business_assets_owner_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'business-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy business_assets_owner_update
  on storage.objects for update to authenticated
  using (
    bucket_id = 'business-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'business-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy business_assets_owner_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'business-assets'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Chat attachments: PRIVATE — only conversation participants may read/upload.
-- Path convention: <conversation_id>/<sender_uid>/<uuid>.<ext>
create policy chat_attachments_participant_read
  on storage.objects for select to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (select private.is_conversation_participant(((storage.foldername(name))[1])::uuid))
  );

create policy chat_attachments_participant_insert
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and (select private.is_conversation_participant(((storage.foldername(name))[1])::uuid))
  );

-- -----------------------------------------------------------------------------
-- 3. REALTIME PUBLICATION
-- Subscribe ONLY to the tables that genuinely require realtime updates.
-- Typing indicators use ephemeral Realtime Broadcast channels (zero DB writes).
-- -----------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.messages;
    exception when duplicate_object then null; end;

    begin
      alter publication supabase_realtime add table public.conversations;
    exception when duplicate_object then null; end;

    begin
      alter publication supabase_realtime add table public.offers;
    exception when duplicate_object then null; end;

    begin
      alter publication supabase_realtime add table public.notifications;
    exception when duplicate_object then null; end;
  end if;
end;
$$;
