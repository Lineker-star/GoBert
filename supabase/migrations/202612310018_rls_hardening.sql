-- Database and Row Level Security hardening (Phase 4). Assumes the attacker holds the public key
-- and calls the API directly.
--
--  1. Old public policies closed: ratings (reviewer uuid + booking id), vehicles and services
--     (plates). Nothing in the apps reads these tables; definer functions are not affected.
--  2. "payments own" no longer depends on the dead anon_token claim.
--  3. No direct table writes for admins on pricing_rules, payments, payout_requests, booking_offers
--     and ai_knowledge (they went around admin_set_pricing's checks and the audit log). Edge
--     functions use the service role and are not affected. ai_settings keeps its admin policy:
--     the admin console still writes it directly (moved behind a function in Phase 8).
--  4. Every policy calls auth.uid() / is_admin() / my_provider_id() once per query
--     ((select ...) form), and each table has one permissive policy per action (advisors:
--     auth_rls_initplan, multiple_permissive_policies).
--  5. Location privacy (finding F-02): the public view of a rider shows the approximate position
--     only while the rider is live (online, seen < 10 min). An offline rider's last position, which
--     may be their home, is no longer shown, and search_providers no longer returns a distance to
--     an offline rider. Business addresses are unchanged.
--  6. Plates: the public views no longer return vehicle plates, and the directory search no longer
--     matches them. The passenger gets the plate in get_trip() once a rider has accepted. Rental
--     vehicle plates are shown to the owner and admins only; the rental_vehicles table itself is
--     readable by its owner and admins only (the apps read it through list_rentals()).
--     get_trip() also fixes an access hole found by the Phase 4 matrix test (finding P4-1): its
--     permission test was NULL for any caller without a provider row, which let any signed-in user
--     (guests included) read any trip, phone of the accepted rider included, by its id.
--  7. Real constraints: no negative money, distance or counters; valid coordinates; ratings 0-5.
--     Checked on production before writing (0 violating rows on 31 Dec 2026).
--  8. Valid status transitions enforced by a trigger on bookings, parcels and rental_requests,
--     matching the state machines of docs (Phase 1, 04 §3). Inserts are not restricted.
--  9. Indexes on the 27 foreign keys that had none.
-- 10. rls_auto_enable() (Supabase's own event-trigger function, production only) can no longer be
--     called by visitors. It cannot be called as a normal function anyway.
--
-- Additive: no table, column or data is dropped or changed; policies and functions are replaced.
-- Undo: re-create the old policies from 202611220003 / 202611250001 / 202612010008 /
-- 202612280012, re-run the old function bodies from 202612010010 / 202612010008, drop the new
-- constraints, trigger and indexes, and grant the revoked privileges back.

-- ---------------------------------------------------------------- 1-4. policies and grants

drop policy if exists "ratings read" on public.ratings;
drop policy if exists "vehicles public read approved" on public.vehicles;
drop policy if exists "services public read approved" on public.services;

revoke insert, update, delete, truncate, references, trigger
  on public.pricing_rules, public.payments, public.payout_requests, public.booking_offers, public.ai_knowledge
  from anon, authenticated;

drop policy if exists "pricing admin" on public.pricing_rules;
drop policy if exists "ai_knowledge admin write" on public.ai_knowledge;

drop policy if exists "payments admin" on public.payments;
drop policy if exists "payments own" on public.payments;
create policy "payments read" on public.payments for select using (
  booking_id in (select id from public.bookings where passenger_user = (select auth.uid()))
  or (select public.is_admin()));

drop policy if exists "booking_offers admin" on public.booking_offers;
drop policy if exists "booking_offers provider read" on public.booking_offers;
create policy "booking_offers read" on public.booking_offers for select using (
  provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "payout admin" on public.payout_requests;
drop policy if exists "payout owner read" on public.payout_requests;
create policy "payout read" on public.payout_requests for select using (
  provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "wallet owner read" on public.wallet_ledger;
create policy "wallet read" on public.wallet_ledger for select using (
  provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "ai settings admin" on public.ai_settings;
create policy "ai settings admin" on public.ai_settings for all
  using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "audit admin read" on public.audit_log;
create policy "audit admin read" on public.audit_log for select using ((select public.is_admin()));

drop policy if exists "bookings read own" on public.bookings;
create policy "bookings read own" on public.bookings for select using (
  passenger_user = (select auth.uid()) or provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "notifications read own" on public.notifications;
create policy "notifications read own" on public.notifications for select using (user_id = (select auth.uid()));

drop policy if exists "parcels read own" on public.parcels;
create policy "parcels read own" on public.parcels for select using (
  sender_user = (select auth.uid()) or provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "profiles read own" on public.profiles;
create policy "profiles read own" on public.profiles for select using (
  user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "applications read own" on public.provider_applications;
create policy "applications read own" on public.provider_applications for select using (
  user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "documents read own" on public.provider_documents;
create policy "documents read own" on public.provider_documents for select using (
  provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "providers read own" on public.providers;
create policy "providers read own" on public.providers for select using (
  owner_user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "rental requests read own" on public.rental_requests;
create policy "rental requests read own" on public.rental_requests for select using (
  customer_user = (select auth.uid()) or provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "rental vehicles public read" on public.rental_vehicles;
create policy "rental vehicles owner read" on public.rental_vehicles for select using (
  provider_id = (select public.my_provider_id()) or (select public.is_admin()));

drop policy if exists "reviews read own" on public.reviews;
create policy "reviews read own" on public.reviews for select using (
  author = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "rider alerts own read" on public.rider_alerts;
create policy "rider alerts own read" on public.rider_alerts for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------- 5-6. location and plates

create or replace function public.provider_json(p providers, p_view text default 'guest')
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'display_name', p.display_name,
    'owner_user_id', case when p_view = 'private' then p.owner_user_id end,
    'phone', case when p_view = 'private' then p.phone
                  when p_view = 'registered' and p.accepts_direct_calls then p.phone end,
    'whatsapp', case when p_view = 'private' then p.whatsapp
                     when p_view = 'registered' and p.accepts_direct_calls then p.whatsapp end,
    'city', coalesce(p.city_name, 'Bertoua'), 'bio', coalesce(p.bio, ''),
    'rating_avg', round(coalesce(p.rating_avg, 0)::numeric, 1), 'rating_count', coalesce(p.rating_count, 0),
    'trips_completed', p.trips_completed,
    'earnings_xaf', case when p_view = 'private' then p.earnings_xaf else 0 end,
    'accepts_direct_calls', coalesce(p.accepts_direct_calls, false),
    -- Owners see their own switch; everyone else sees whether the rider can really answer.
    'is_online', case when p_view = 'private' then coalesce(p.is_online, false) else coalesce(provider_is_live(p), false) end,
    'verification_status', p.verification_status,
    'review_note', case when p_view = 'private' then p.review_note end,
    'submitted_at', coalesce(p.submitted_at, p.created_at), 'reviewed_at', p.reviewed_at,
    -- The public sees an approximate position (about 100 m), and for a rider only while live: an
    -- offline rider's last position may be their home. A customer follows the exact position of
    -- their own rider through get_trip().
    'last_location', case
      when p_view = 'private' then jsonb_build_object('lat', coalesce(p.lat, 4.5774), 'lng', coalesce(p.lng, 13.6846))
      when p.kind = 'rider' and not coalesce(provider_is_live(p), false) then null
      else jsonb_build_object('lat', round(coalesce(p.lat, 4.5774)::numeric, 3), 'lng', round(coalesce(p.lng, 13.6846)::numeric, 3)) end,
    'service', coalesce(p.service, p.services[1], 'moto'), 'services', to_jsonb(p.services),
    -- The plate is for the owner, admins, and the passenger of an accepted trip (get_trip).
    'service_details', p.service_details, 'vehicle', case when p_view = 'private' then p.vehicle else p.vehicle - 'plate' end,
    -- Tax and company registration numbers are for verification only.
    'business', case when p_view = 'private' or p.business is null then p.business else p.business - 'tax_id' - 'registration_number' end,
    'schedule', p.schedule, 'photo', p.photo_url, 'photos', to_jsonb(p.photos),
    'managed_by_admin', p.managed_by_admin, 'claim_phone', case when p_view = 'private' then p.claim_phone end,
    'is_visible', case when p_view = 'private' then (p.is_visible or p.owner_user_id is not null) end,
    'is_demo', case when p_view = 'private' then p.is_demo end,
    'pending_media', case when p_view = 'private' then p.pending_media end);
$$;

create or replace function public.search_providers(p_city text default null, p_service text default null, p_kind text default null,
  p_query text default null, p_online boolean default false, p_lat double precision default null, p_lng double precision default null,
  p_limit integer default 24, p_offset integer default 0)
returns jsonb language sql stable security definer set search_path = public as $$
  with f as (
    select p as row, coalesce(provider_is_live(p), false) as live,
           -- No distance to an offline rider: repeated searches from chosen points would locate them.
           case when p_lat is not null and p_lng is not null and p.lat is not null
                     and (p.kind <> 'rider' or coalesce(provider_is_live(p), false))
                then distance_m(p.lat, p.lng, p_lat, p_lng) end as d
      from providers p
     where provider_is_shown(p)
       and (p_city is null or p.city_name = p_city)
       and (p_service is null or p_service = any (p.services))
       and (p_kind is null or p.kind::text = p_kind)
       and (not coalesce(p_online, false) or coalesce(provider_is_live(p), false))
       and (coalesce(trim(p_query), '') = ''
            or position(lower(trim(left(p_query, 60))) in lower(coalesce(p.display_name, ''))) > 0)),
  page as (
    select * from f
     order by live desc, (cardinality((f.row).photos) > 0) desc, coalesce((f.row).rating_avg, 0) desc, d nulls last, (f.row).id
     limit least(greatest(coalesce(p_limit, 24), 1), 60) offset greatest(coalesce(p_offset, 0), 0))
  select jsonb_build_object(
    'total', (select count(*) from f),
    'items', coalesce((select jsonb_agg(
        provider_json(page.row, case when is_registered() then 'registered' else 'guest' end)
          || jsonb_build_object('distance_m', round(d / 100.0) * 100)
        order by live desc, (cardinality((page.row).photos) > 0) desc, coalesce((page.row).rating_avg, 0) desc, d nulls last, (page.row).id) from page), '[]'));
$$;

create or replace function public.get_trip(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b bookings; p providers; revealed boolean; active boolean;
begin
  perform expire_stale_trips();
  select * into b from bookings where id = p_id;
  if not found then return null; end if;
  -- coalesce: for a caller who is not a provider, my_provider_id() is null, the test was null, and
  -- "if not null" does not return, so before this fix any signed-in user could read any trip by id.
  if not coalesce(b.passenger_user = auth.uid() or b.provider_id = my_provider_id() or is_admin(), false) then return null; end if;
  select * into p from providers where id = b.provider_id;
  revealed := b.status in ('accepted', 'arriving', 'in_progress', 'completed');
  active := b.status in ('accepted', 'arriving', 'in_progress');
  return booking_json(b) || jsonb_build_object(
    'provider', case when p.id is null then null else provider_json(p, 'guest')
       || case when revealed then jsonb_build_object('vehicle', p.vehicle) else '{}' end
       || case when active then jsonb_build_object('last_location', jsonb_build_object('lat', p.lat, 'lng', p.lng), 'seen_at', p.last_seen_at) else '{}' end end,
    'requested_provider_name', (select display_name from providers where id = b.requested_provider),
    'provider_phone', case when revealed then p.phone end);
end $$;

create or replace function public.rental_vehicle_json(v rental_vehicles)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(v) - 'created_at'
      - (case when v.provider_id = my_provider_id() or is_admin() then '' else 'plate' end)
      || jsonb_build_object('photo', v.photo_url)
      || coalesce((select jsonb_build_object('provider_name', p.display_name, 'city', coalesce(p.city_name, 'Bertoua'), 'provider_photo', p.photo_url,
                                             'rating_avg', round(coalesce(p.rating_avg, 0)::numeric, 1), 'rating_count', coalesce(p.rating_count, 0))
                     from providers p where p.id = v.provider_id), '{}');
$$;

-- ---------------------------------------------------------------- 7. constraints

alter table public.bookings
  add constraint bookings_amounts_check check (fare_estimate_xaf >= 0 and fare_final_xaf >= 0 and distance_m >= 0 and eta_min >= 0),
  add constraint bookings_coords_check check (
    pickup_lat between -90 and 90 and dropoff_lat between -90 and 90
    and pickup_lng between -180 and 180 and dropoff_lng between -180 and 180);
alter table public.providers
  add constraint providers_coords_check check (lat between -90 and 90 and lng between -180 and 180),
  add constraint providers_counters_check check (
    rating_avg between 0 and 5 and rating_count >= 0 and trips_completed >= 0 and earnings_xaf >= 0);
alter table public.parcels
  add constraint parcels_amounts_check check (fare_xaf >= 0 and otp_attempts >= 0);
alter table public.payments
  add constraint payments_amount_check check (amount_xaf > 0);
alter table public.payout_requests
  add constraint payout_requests_amount_check check (amount_xaf > 0),
  add constraint payout_requests_status_check check (status in ('pending', 'approved', 'paid', 'rejected'));
alter table public.pricing_rules
  add constraint pricing_rules_amounts_check check (
    base_fare >= 0 and per_km >= 0 and per_min >= 0 and min_fare >= 0 and night_multiplier >= 1 and surge_cap >= 1);
alter table public.rental_requests
  add constraint rental_requests_amounts_check check (total_xaf >= 0 and deposit_xaf >= 0);
alter table public.rider_alerts
  add constraint rider_alerts_coords_check check (lat between -90 and 90 and lng between -180 and 180);

-- ---------------------------------------------------------------- 8. status transitions

create or replace function public.guard_status_change()
returns trigger language plpgsql set search_path = public as $$
declare
  f text := old.status::text;
  t text := new.status::text;
  ok boolean;
begin
  ok := case tg_table_name
    when 'bookings' then (f, t) in (
      ('requested', 'accepted'), ('requested', 'expired'), ('requested', 'cancelled'),
      ('offered', 'accepted'), ('offered', 'expired'), ('offered', 'cancelled'),
      ('accepted', 'arriving'), ('accepted', 'in_progress'), ('accepted', 'cancelled'),
      ('arriving', 'in_progress'), ('arriving', 'completed'), ('arriving', 'cancelled'),
      ('in_progress', 'completed'), ('in_progress', 'cancelled'))
    when 'parcels' then (f, t) in (
      ('requested', 'accepted'), ('requested', 'cancelled'),
      ('accepted', 'in_transit'), ('accepted', 'delivered'), ('accepted', 'cancelled'),
      ('in_transit', 'delivered'), ('in_transit', 'cancelled'))
    when 'rental_requests' then (f, t) in (
      ('requested', 'confirmed'), ('requested', 'declined'), ('requested', 'cancelled'),
      ('confirmed', 'active'), ('confirmed', 'cancelled'),
      ('active', 'completed'))
    else false end;
  if not ok then
    raise exception 'invalid status change on %: % -> %', tg_table_name, f, t using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.guard_status_change() from public, anon, authenticated;

drop trigger if exists guard_status_change on public.bookings;
create trigger guard_status_change before update of status on public.bookings
  for each row when (old.status is distinct from new.status) execute function public.guard_status_change();
drop trigger if exists guard_status_change on public.parcels;
create trigger guard_status_change before update of status on public.parcels
  for each row when (old.status is distinct from new.status) execute function public.guard_status_change();
drop trigger if exists guard_status_change on public.rental_requests;
create trigger guard_status_change before update of status on public.rental_requests
  for each row when (old.status is distinct from new.status) execute function public.guard_status_change();

-- ---------------------------------------------------------------- 9. foreign-key indexes

create index if not exists ai_messages_conversation_id_idx on public.ai_messages (conversation_id);
create index if not exists availability_service_id_idx on public.availability (service_id);
create index if not exists booking_events_booking_id_idx on public.booking_events (booking_id);
create index if not exists booking_offers_booking_id_idx on public.booking_offers (booking_id);
create index if not exists booking_offers_provider_id_idx on public.booking_offers (provider_id);
create index if not exists bookings_passenger_id_idx on public.bookings (passenger_id);
create index if not exists bookings_requested_provider_idx on public.bookings (requested_provider);
create index if not exists bookings_service_id_idx on public.bookings (service_id);
create index if not exists guest_transfers_guest_user_idx on public.guest_transfers (guest_user);
create index if not exists payments_booking_id_idx on public.payments (booking_id);
create index if not exists payments_rental_id_idx on public.payments (rental_id);
create index if not exists payout_requests_provider_id_idx on public.payout_requests (provider_id);
create index if not exists pricing_rules_city_id_idx on public.pricing_rules (city_id);
create index if not exists provider_applications_provider_id_idx on public.provider_applications (provider_id);
create index if not exists provider_documents_provider_id_idx on public.provider_documents (provider_id);
create index if not exists providers_city_id_idx on public.providers (city_id);
create index if not exists providers_profile_id_idx on public.providers (profile_id);
create index if not exists ratings_booking_id_idx on public.ratings (booking_id);
create index if not exists rentals_renter_id_idx on public.rentals (renter_id);
create index if not exists rentals_service_id_idx on public.rentals (service_id);
create index if not exists reviews_author_idx on public.reviews (author);
create index if not exists services_provider_id_idx on public.services (provider_id);
create index if not exists services_vehicle_id_idx on public.services (vehicle_id);
create index if not exists sos_alerts_booking_id_idx on public.sos_alerts (booking_id);
create index if not exists vehicles_provider_id_idx on public.vehicles (provider_id);
create index if not exists wallet_ledger_booking_id_idx on public.wallet_ledger (booking_id);
create index if not exists wallet_ledger_provider_id_idx on public.wallet_ledger (provider_id);

-- ---------------------------------------------------------------- 10. platform function

do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
