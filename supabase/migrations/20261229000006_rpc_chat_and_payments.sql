-- =============================================================================
-- Migration 06: Chat, Offers, and Atomic Payment Settlement RPCs
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. START OR GET CONVERSATION (unique per listing + buyer)
-- -----------------------------------------------------------------------------

create or replace function public.start_or_get_chat(p_listing_id uuid)
returns public.conversations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_listing public.listings%rowtype;
  v_conv public.conversations%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_listing
  from public.listings
  where id = p_listing_id;

  if not found or v_listing.status not in ('active', 'sold', 'paused') then
    raise exception 'Listing is not available for chat' using errcode = 'P0002';
  end if;

  if v_listing.seller_id = v_user_id then
    raise exception 'Cannot start a conversation with yourself' using errcode = '22023';
  end if;

  if private.is_blocked_between(v_user_id, v_listing.seller_id) then
    raise exception 'Conversation unavailable due to block settings' using errcode = '42501';
  end if;

  -- Try existing first
  select * into v_conv
  from public.conversations
  where listing_id = p_listing_id and buyer_id = v_user_id;

  if found then
    return v_conv;
  end if;

  -- Insert atomically; handle race condition via unique constraint
  insert into public.conversations (listing_id, buyer_id, seller_id)
  values (p_listing_id, v_user_id, v_listing.seller_id)
  on conflict (listing_id, buyer_id) do update
    set updated_at = now()
  returning * into v_conv;

  return v_conv;
end;
$$;

revoke execute on function public.start_or_get_chat(uuid) from public, anon;
grant execute on function public.start_or_get_chat(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. SEND MESSAGE (idempotent via client_message_id, updates preview + unread)
-- -----------------------------------------------------------------------------

create or replace function public.send_message(
  p_conversation_id uuid,
  p_message_type public.message_type default 'text',
  p_body text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_client_message_id text default null
)
returns public.messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_conv public.conversations%rowtype;
  v_msg public.messages%rowtype;
  v_other_id uuid;
  v_preview text;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not private.check_rate_limit('msg_send:' || v_user_id::text, 60, 60) then
    raise exception 'Sending messages too quickly, please slow down' using errcode = 'P0001';
  end if;

  select * into v_conv
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception 'Conversation not found' using errcode = 'P0002';
  end if;

  if v_conv.buyer_id <> v_user_id and v_conv.seller_id <> v_user_id then
    raise exception 'Forbidden: not a participant in this conversation' using errcode = '42501';
  end if;

  v_other_id := case when v_conv.buyer_id = v_user_id then v_conv.seller_id else v_conv.buyer_id end;

  if private.is_blocked_between(v_user_id, v_other_id) then
    raise exception 'Cannot send message: user is blocked' using errcode = '42501';
  end if;

  -- Idempotency check
  if p_client_message_id is not null then
    select * into v_msg
    from public.messages
    where conversation_id = p_conversation_id
      and sender_id = v_user_id
      and client_message_id = p_client_message_id;
    if found then
      return v_msg;
    end if;
  end if;

  if p_message_type = 'text' and char_length(trim(coalesce(p_body, ''))) = 0 then
    raise exception 'Message body cannot be empty' using errcode = '22023';
  end if;

  insert into public.messages (
    conversation_id, sender_id, message_type, body, metadata, client_message_id
  )
  values (
    p_conversation_id, v_user_id, p_message_type, p_body,
    coalesce(p_metadata, '{}'::jsonb), p_client_message_id
  )
  returning * into v_msg;

  v_preview := case
    when p_message_type = 'image' then 'Photo'
    when p_message_type = 'offer' then coalesce(p_body, 'Sent an offer')
    when p_message_type = 'location' then 'Shared a location'
    else left(trim(coalesce(p_body, '')), 120)
  end;

  update public.conversations
    set
      last_message_id = v_msg.id,
      last_message_preview = v_preview,
      last_message_type = p_message_type,
      last_message_at = v_msg.created_at,
      buyer_unread_count = case when v_conv.seller_id = v_user_id then buyer_unread_count + 1 else buyer_unread_count end,
      seller_unread_count = case when v_conv.buyer_id = v_user_id then seller_unread_count + 1 else seller_unread_count end
    where id = p_conversation_id;

  insert into public.notifications (user_id, type, title, body, data)
  values (
    v_other_id,
    case when p_message_type = 'offer' then 'new_offer'::public.notification_type else 'new_message'::public.notification_type end,
    case when p_message_type = 'offer' then 'New offer received' else 'New message' end,
    v_preview,
    jsonb_build_object('conversation_id', p_conversation_id, 'message_id', v_msg.id, 'listing_id', v_conv.listing_id)
  );

  return v_msg;
end;
$$;

revoke execute on function public.send_message(uuid, public.message_type, text, jsonb, text) from public, anon;
grant execute on function public.send_message(uuid, public.message_type, text, jsonb, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. MARK CONVERSATION READ
-- -----------------------------------------------------------------------------

create or replace function public.mark_conversation_read(
  p_conversation_id uuid,
  p_last_read_message_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_conv public.conversations%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_conv
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception 'Conversation not found' using errcode = 'P0002';
  end if;

  if v_conv.buyer_id <> v_user_id and v_conv.seller_id <> v_user_id then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  insert into public.message_reads (conversation_id, user_id, last_read_message_id, last_read_at)
  values (p_conversation_id, v_user_id, coalesce(p_last_read_message_id, v_conv.last_message_id), now())
  on conflict (conversation_id, user_id) do update
    set last_read_message_id = excluded.last_read_message_id,
        last_read_at = now();

  update public.conversations
    set
      buyer_unread_count = case when buyer_id = v_user_id then 0 else buyer_unread_count end,
      seller_unread_count = case when seller_id = v_user_id then 0 else seller_unread_count end
    where id = p_conversation_id;
end;
$$;

revoke execute on function public.mark_conversation_read(uuid, uuid) from public, anon;
grant execute on function public.mark_conversation_read(uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. CREATE OFFER (creates offer row + linked offer message atomically)
-- -----------------------------------------------------------------------------

create or replace function public.create_offer(
  p_conversation_id uuid,
  p_amount_paise bigint,
  p_note text default null
)
returns public.offers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_conv public.conversations%rowtype;
  v_recipient_id uuid;
  v_offer public.offers%rowtype;
  v_msg public.messages%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'Offer amount must be positive' using errcode = '22023';
  end if;

  select * into v_conv
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception 'Conversation not found' using errcode = 'P0002';
  end if;

  if v_conv.buyer_id <> v_user_id and v_conv.seller_id <> v_user_id then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  v_recipient_id := case when v_conv.buyer_id = v_user_id then v_conv.seller_id else v_conv.buyer_id end;

  if private.is_blocked_between(v_user_id, v_recipient_id) then
    raise exception 'Cannot make offer: user is blocked' using errcode = '42501';
  end if;

  -- Expire any previous pending offers in this conversation from same sender
  update public.offers
    set status = 'expired'
    where conversation_id = p_conversation_id
      and sender_id = v_user_id
      and status = 'pending';

  insert into public.offers (
    conversation_id, listing_id, sender_id, recipient_id, amount_paise, note, status
  )
  values (
    p_conversation_id, v_conv.listing_id, v_user_id, v_recipient_id, p_amount_paise, p_note, 'pending'
  )
  returning * into v_offer;

  v_msg := public.send_message(
    p_conversation_id,
    'offer',
    format('Offered ₹%s', to_char(p_amount_paise / 100.0, 'FM999999990.00')),
    jsonb_build_object('offer_id', v_offer.id, 'amount_paise', p_amount_paise, 'status', 'pending'),
    'offer:' || v_offer.id::text
  );

  update public.offers set message_id = v_msg.id where id = v_offer.id;
  v_offer.message_id := v_msg.id;

  return v_offer;
end;
$$;

revoke execute on function public.create_offer(uuid, bigint, text) from public, anon;
grant execute on function public.create_offer(uuid, bigint, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. RESPOND TO OFFER (accept / decline / counter)
-- Strictly allows ONLY the offer recipient to respond to a pending, unexpired offer.
-- -----------------------------------------------------------------------------

create or replace function public.respond_to_offer(
  p_offer_id uuid,
  p_action text, -- 'accept' | 'decline' | 'counter'
  p_counter_amount_paise bigint default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_offer public.offers%rowtype;
  v_counter_offer public.offers%rowtype;
  v_notif_type public.notification_type;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_action not in ('accept', 'decline', 'counter') then
    raise exception 'Invalid offer action: %', p_action using errcode = '22023';
  end if;

  select * into v_offer
  from public.offers
  where id = p_offer_id
  for update;

  if not found then
    raise exception 'Offer not found' using errcode = 'P0002';
  end if;

  if v_offer.recipient_id <> v_user_id then
    raise exception 'Forbidden: only the offer recipient can respond' using errcode = '42501';
  end if;

  if v_offer.status <> 'pending' then
    raise exception 'Offer is already %', v_offer.status using errcode = '22023';
  end if;

  if v_offer.expires_at <= now() then
    update public.offers set status = 'expired', responded_at = now() where id = p_offer_id;
    raise exception 'Offer has expired' using errcode = '22023';
  end if;

  if p_action = 'accept' then
    update public.offers set status = 'accepted', responded_at = now() where id = p_offer_id;
    v_notif_type := 'offer_accepted';
  elsif p_action = 'decline' then
    update public.offers set status = 'declined', responded_at = now() where id = p_offer_id;
    v_notif_type := 'offer_declined';
  elsif p_action = 'counter' then
    if p_counter_amount_paise is null or p_counter_amount_paise <= 0 then
      raise exception 'Counter offer amount must be positive' using errcode = '22023';
    end if;

    update public.offers set status = 'countered', responded_at = now() where id = p_offer_id;

    insert into public.offers (
      conversation_id, listing_id, sender_id, recipient_id,
      amount_paise, note, status, parent_offer_id
    )
    values (
      v_offer.conversation_id, v_offer.listing_id, v_user_id, v_offer.sender_id,
      p_counter_amount_paise, p_note, 'pending', v_offer.id
    )
    returning * into v_counter_offer;

    v_notif_type := 'offer_countered';
  end if;

  insert into public.notifications (user_id, type, title, body, data)
  values (
    v_offer.sender_id,
    v_notif_type,
    case p_action
      when 'accept' then 'Offer accepted!'
      when 'decline' then 'Offer declined'
      else 'Counter offer received'
    end,
    coalesce(p_note, format('Offer update for listing')),
    jsonb_build_object(
      'offer_id', v_offer.id,
      'counter_offer_id', v_counter_offer.id,
      'conversation_id', v_offer.conversation_id,
      'listing_id', v_offer.listing_id
    )
  );

  return jsonb_build_object(
    'offer_id', v_offer.id,
    'status', case p_action when 'accept' then 'accepted' when 'decline' then 'declined' else 'countered' end,
    'counter_offer_id', v_counter_offer.id
  );
end;
$$;

revoke execute on function public.respond_to_offer(uuid, text, bigint, text) from public, anon;
grant execute on function public.respond_to_offer(uuid, text, bigint, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. ATOMIC PAYMENT SETTLEMENT (service_role ONLY — called from Edge Functions)
-- Guarantees exactly-once listing activation, boost activation, and receipt issuance.
-- -----------------------------------------------------------------------------

create or replace function public.settle_verified_payment(
  p_razorpay_order_id text,
  p_razorpay_payment_id text,
  p_method text default null,
  p_gateway_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.payment_orders%rowtype;
  v_payment public.payments%rowtype;
  v_receipt_no text;
  v_tx_ref text;
  v_expiry_days integer;
  v_boost_hours integer;
  v_already_settled boolean := false;
  v_boost_end timestamptz;
begin
  -- Lock order row
  select * into v_order
  from public.payment_orders
  where razorpay_order_id = p_razorpay_order_id
  for update;

  if not found then
    raise exception 'Payment order not found for razorpay_order_id %', p_razorpay_order_id
      using errcode = 'P0002';
  end if;

  if v_order.status = 'success' then
    v_already_settled := true;
    select * into v_payment from public.payments where payment_order_id = v_order.id limit 1;
    return jsonb_build_object(
      'already_settled', true,
      'payment_id', v_payment.id,
      'order_id', v_order.id,
      'purpose', v_order.purpose,
      'listing_id', v_order.listing_id
    );
  end if;

  v_tx_ref := 'ZD-TX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  v_receipt_no := 'ZD-RCP-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  update public.payment_orders
    set status = 'success'
    where id = v_order.id;

  insert into public.payments (
    transaction_ref, payment_order_id, user_id, listing_id, purpose,
    amount_paise, currency, razorpay_order_id, razorpay_payment_id,
    method, status, idempotency_key, gateway_metadata, verified_at
  )
  values (
    v_tx_ref, v_order.id, v_order.user_id, v_order.listing_id, v_order.purpose,
    v_order.amount_paise, v_order.currency, p_razorpay_order_id, p_razorpay_payment_id,
    p_method, 'success', v_order.idempotency_key, coalesce(p_gateway_metadata, '{}'::jsonb), now()
  )
  on conflict (razorpay_payment_id) do update
    set status = 'success',
        verified_at = coalesce(public.payments.verified_at, now()),
        updated_at = now()
  returning * into v_payment;

  insert into public.transaction_receipts (
    receipt_number, payment_id, user_id, listing_id, purpose, amount_paise, currency
  )
  values (
    v_receipt_no, v_payment.id, v_order.user_id, v_order.listing_id, v_order.purpose,
    v_order.amount_paise, v_order.currency
  )
  on conflict (payment_id) do nothing;

  if v_order.purpose = 'listing_fee' and v_order.listing_id is not null then
    v_expiry_days := private.get_setting_bigint('listing_expiry_days', 60)::integer;

    update public.listings
      set status = 'active',
          published_at = coalesce(published_at, now()),
          expires_at = coalesce(expires_at, now() + make_interval(days => v_expiry_days))
      where id = v_order.listing_id
        and status = 'pending_payment';

    insert into public.listing_status_history (listing_id, from_status, to_status, changed_by, reason, metadata)
    values (
      v_order.listing_id, 'pending_payment', 'active', v_order.user_id,
      'Verified listing fee payment', jsonb_build_object('payment_id', v_payment.id)
    );

    insert into public.notifications (user_id, type, title, body, data)
    values (
      v_order.user_id, 'payment_success', 'Listing Published!',
      'Your ₹1 listing fee was verified and your listing is now live.',
      jsonb_build_object('listing_id', v_order.listing_id, 'payment_id', v_payment.id)
    );
  elsif v_order.purpose = 'listing_boost' and v_order.listing_id is not null then
    v_boost_hours := private.get_setting_bigint('boost_duration_hours', 168)::integer;
    v_boost_end := now() + make_interval(hours => v_boost_hours);

    insert into public.listing_boosts (
      listing_id, user_id, payment_id, amount_paise, starts_at, ends_at, is_active
    )
    values (
      v_order.listing_id, v_order.user_id, v_payment.id, v_order.amount_paise, now(), v_boost_end, true
    )
    on conflict (payment_id) do nothing;

    update public.listings
      set is_featured = true,
          featured_until = greatest(coalesce(featured_until, now()), v_boost_end)
      where id = v_order.listing_id;

    insert into public.notifications (user_id, type, title, body, data)
    values (
      v_order.user_id, 'listing_boosted', 'Listing Boost Activated!',
      'Your listing is now featured for higher visibility.',
      jsonb_build_object('listing_id', v_order.listing_id, 'payment_id', v_payment.id, 'featured_until', v_boost_end)
    );
  end if;

  return jsonb_build_object(
    'already_settled', v_already_settled,
    'payment_id', v_payment.id,
    'transaction_ref', v_payment.transaction_ref,
    'receipt_number', v_receipt_no,
    'order_id', v_order.id,
    'purpose', v_order.purpose,
    'listing_id', v_order.listing_id
  );
end;
$$;

-- Strictly revoke from public, anon, authenticated: ONLY service_role (Edge Functions) may execute
revoke execute on function public.settle_verified_payment(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.settle_verified_payment(text, text, text, jsonb) to service_role;
