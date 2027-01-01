-- Phase 7 (booking, money and race conditions). What this changes:
--   1. One active trip per rider and per customer, enforced by partial unique indexes (not only by
--      checks in accept_trip, which a second code path could skip).
--   2. A double tap or a network retry creates one booking / parcel / rental request: the apps send a
--      client key, and each customers requests are serialised (this also closes the race on the
--      "2 open requests" limit, P1-19).
--   3. Rentals: an exclusion constraint (vehicle + period) refuses two confirmed rentals that overlap.
--   4. Impossible changes: a trip can no longer be completed without being started.
--   5. Trip start PIN (optional, the owners decision of 2 Jan 2027): the passenger sees 4 digits; the rider
--      types them to start. Starting without it is allowed but flagged, and the passenger is not asked
--      for a review. 5 wrong PINs lock the PIN for that trip.
--   6. Fraud flags for review (never an automatic ban): impossible speed, rider accepting their own
--      booking, same phone as the customer, repeated cancellations, start without PIN, PIN locked.
--   7. Payments: GoBert takes no payment; cash, MTN MoMo and Orange Money are paid to the rider directly
--      (the apps and the legal pages say so), so nothing changes there. The old create_trip(), which
--      priced a client-given distance and is unused by the apps, is retired.
--   8. Cash commission: a double-entry ledger (every transaction sums to zero, append-only), rate and
--      debt limit in finance_settings (0 % at launch, the owners decision), rider statement, corrections
--      and payments only by an admin with a reason (audited), a daily reconciliation.
--   9. Unanswered requests: the search radius widens after 45 s and 90 s; pg_cron now expires them
--      every minute (the job in 0001 was never scheduled because pg_cron was not installed).
--  10. A suspended, rejected or blocked provider can no longer start or continue work not yet under
--      way: their accepted trips and parcels are cancelled and the customers told (F-03 / P1-8).
-- Additive: no table or column is dropped or rewritten. Functions whose arguments change are
-- dropped and recreated (create_trip_quoted, create_rental_request).

create extension if not exists btree_gist with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- ---------------------------------------------------------------- 1-3. columns, indexes, constraint
alter table bookings add column if not exists client_key uuid;
alter table bookings add column if not exists pin_verified boolean;
-- The PIN lives outside the bookings table: riders may read their own bookings rows, and must never
-- be able to read the PIN from them. Nothing but the functions below can reach schema private.
create table if not exists private.trip_pins (
  booking_id uuid primary key references public.bookings (id) on delete cascade,
  pin text not null check (pin ~ '^[0-9]{4}$'),
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now()
);
alter table private.trip_pins enable row level security;
revoke all on private.trip_pins from public, anon, authenticated;
alter table parcels add column if not exists client_key uuid;
alter table rental_requests add column if not exists client_key uuid;

create unique index if not exists bookings_client_key on bookings (passenger_user, client_key) where client_key is not null;
create unique index if not exists parcels_client_key on parcels (sender_user, client_key) where client_key is not null;
create unique index if not exists rental_requests_client_key on rental_requests (customer_user, client_key) where client_key is not null;

create unique index if not exists bookings_one_active_rider on bookings (provider_id)
  where status in ('accepted', 'arriving', 'in_progress');
create unique index if not exists bookings_one_active_passenger on bookings (passenger_user)
  where status in ('accepted', 'arriving', 'in_progress');

alter table rental_requests add constraint rental_requests_no_overlap
  exclude using gist (vehicle_id with =, daterange(start_date, end_date, '[]') with &&)
  where (status in ('confirmed', 'active'));

comment on column bookings.client_key is 'Random key sent by the app with a booking: a retry with the same key returns the same booking.';
comment on table private.trip_pins is '4 digits shown only to the passenger (get_trip); the rider types them to start the trip (start_trip).';
comment on column bookings.pin_verified is 'null = not started; true = started with the PIN; false = started without it (flagged).';

-- ---------------------------------------------------------------- 4. status changes
create or replace function guard_status_change() returns trigger
language plpgsql set search_path = public as $$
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
      ('arriving', 'in_progress'), ('arriving', 'cancelled'),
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

-- ---------------------------------------------------------------- 6. fraud flags
create table if not exists fraud_flags (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('impossible_speed', 'self_booking', 'same_phone', 'repeated_cancellations', 'pin_skipped', 'pin_locked')),
  subject uuid not null,
  provider_id uuid references providers (id) on delete set null,
  ref_id uuid,
  details jsonb not null default '{}',
  day date not null default ((now() at time zone 'Africa/Douala')::date),
  status text not null default 'open' check (status in ('open', 'dismissed', 'confirmed')),
  note text check (length(note) <= 500),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists fraud_flags_once on fraud_flags (kind, subject, coalesce(ref_id, '00000000-0000-0000-0000-000000000000'::uuid), day);
create index if not exists fraud_flags_open on fraud_flags (created_at desc) where status = 'open';
create index if not exists fraud_flags_provider on fraud_flags (provider_id);
alter table fraud_flags enable row level security;
revoke all on fraud_flags from anon, authenticated;
comment on table fraud_flags is 'Signals for an admin to review. Never blocks anyone by itself.';

create or replace function raise_flag(p_kind text, p_subject uuid, p_provider uuid, p_ref uuid, p_details jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into fraud_flags (kind, subject, provider_id, ref_id, details)
  select p_kind, p_subject, p_provider, p_ref, coalesce(p_details, '{}') where p_subject is not null
  on conflict do nothing;
$$;

create or replace function flag_cancellations(p_user uuid, p_provider uuid) returns void
language plpgsql security definer set search_path = public as $$
declare n int; v_max int := case when p_provider is null then 4 else 3 end;
begin
  select count(*) into n from booking_events e join bookings b on b.id = e.booking_id
   where e.actor = p_user::text and e.status = 'cancelled' and e.created_at > now() - interval '24 hours' and b.accepted_at is not null;
  -- Riders: 3 cancellations after accepting in 24 h. Customers: 4.
  if n >= v_max then
    perform raise_flag('repeated_cancellations', p_user, p_provider, null, jsonb_build_object('count_24h', n));
  end if;
end $$;

-- ---------------------------------------------------------------- 8. ledger
create table if not exists finance_settings (
  id boolean primary key default true check (id),
  commission_pct numeric(5, 2) not null default 0 check (commission_pct between 0 and 50),
  debt_limit_xaf integer not null default 10000 check (debt_limit_xaf between 0 and 10000000),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into finance_settings (id) values (true) on conflict (id) do nothing;
alter table finance_settings enable row level security;
revoke all on finance_settings from anon, authenticated;

create table if not exists ledger_entries (
  id bigint generated always as identity primary key,
  tx_id uuid not null,
  account text not null check (account in ('rider', 'commission', 'adjustment', 'cash_received')),
  provider_id uuid not null references providers (id),
  amount_xaf bigint not null check (amount_xaf <> 0 and abs(amount_xaf) <= 100000000),
  kind text not null check (kind in ('commission', 'correction', 'payment')),
  ref_kind text check (ref_kind in ('trip', 'parcel', 'rental')),
  ref_id uuid,
  reason text check (length(reason) <= 300),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists ledger_entries_provider on ledger_entries (provider_id, created_at desc);
create index if not exists ledger_entries_tx on ledger_entries (tx_id);
create unique index if not exists ledger_commission_once on ledger_entries (ref_kind, ref_id, account) where kind = 'commission';
alter table ledger_entries enable row level security;
revoke all on ledger_entries from anon, authenticated;
comment on table ledger_entries is 'Double-entry, append-only. Account rider > 0 = the rider owes GoBert. Every tx_id sums to zero.';

-- Security definer: the check runs at commit as the caller (a rider completing a trip), who may not
-- read the ledger; it must still see every entry of the transaction.
create or replace function ledger_balanced() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select coalesce(sum(amount_xaf), 0) from ledger_entries where tx_id = new.tx_id) <> 0 then
    raise exception 'ledger transaction % does not balance', new.tx_id using errcode = '23514';
  end if;
  return null;
end $$;
drop trigger if exists ledger_balanced on ledger_entries;
create constraint trigger ledger_balanced after insert on ledger_entries
  deferrable initially deferred for each row execute function ledger_balanced();

create or replace function ledger_append_only() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'ledger entries cannot be changed or removed; post a correction' using errcode = '42501';
end $$;
drop trigger if exists ledger_append_only on ledger_entries;
create trigger ledger_append_only before update or delete on ledger_entries
  for each row execute function ledger_append_only();
drop trigger if exists ledger_no_truncate on ledger_entries;
create trigger ledger_no_truncate before truncate on ledger_entries
  for each statement execute function ledger_append_only();

create table if not exists finance_checks (
  id bigint generated always as identity primary key,
  checked_at timestamptz not null default now(),
  entries bigint not null,
  total_xaf bigint not null,
  unbalanced_tx integer not null,
  ok boolean not null
);
alter table finance_checks enable row level security;
revoke all on finance_checks from anon, authenticated;

create or replace function rider_balance(p_provider uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount_xaf), 0)::bigint from ledger_entries where account = 'rider' and provider_id = p_provider;
$$;

create or replace function provider_over_limit(p_provider uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select rider_balance(p_provider) > (select debt_limit_xaf from finance_settings where id);
$$;

create or replace function ledger_post_commission(p_ref_kind text, p_ref_id uuid, p_provider uuid, p_gross integer) returns void
language plpgsql security definer set search_path = public as $$
declare v_pct numeric; v_c bigint; v_tx uuid := gen_random_uuid();
begin
  select commission_pct into v_pct from finance_settings where id;
  v_c := round(greatest(coalesce(p_gross, 0), 0) * coalesce(v_pct, 0) / 100.0);
  if v_c <= 0 or p_provider is null then return; end if;
  if exists (select 1 from ledger_entries where kind = 'commission' and ref_kind = p_ref_kind and ref_id = p_ref_id) then return; end if;
  insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind, ref_kind, ref_id)
  values (v_tx, 'rider', p_provider, v_c, 'commission', p_ref_kind, p_ref_id),
         (v_tx, 'commission', p_provider, -v_c, 'commission', p_ref_kind, p_ref_id);
end $$;

create or replace function finance_reconcile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'entries', (select count(*) from ledger_entries),
    'total_xaf', (select coalesce(sum(amount_xaf), 0) from ledger_entries),
    'unbalanced_tx', (select count(*) from (select tx_id from ledger_entries group by tx_id having sum(amount_xaf) <> 0) x));
$$;

create or replace function finance_reconcile_daily() returns void
language plpgsql security definer set search_path = public as $$
declare r jsonb := finance_reconcile();
begin
  insert into finance_checks (entries, total_xaf, unbalanced_tx, ok)
  values ((r ->> 'entries')::bigint, (r ->> 'total_xaf')::bigint, (r ->> 'unbalanced_tx')::int,
          (r ->> 'total_xaf')::bigint = 0 and (r ->> 'unbalanced_tx')::int = 0);
end $$;

-- The riders own statement: balance, limit and the last entries of their account.
create or replace function my_statement(p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pid uuid; s finance_settings; v_bal bigint;
begin
  perform require_registered();
  pid := my_provider_id();
  if pid is null then return null; end if;
  select * into s from finance_settings where id;
  v_bal := rider_balance(pid);
  return jsonb_build_object(
    'balance_xaf', v_bal, 'limit_xaf', s.debt_limit_xaf, 'commission_pct', s.commission_pct,
    'blocked', v_bal > s.debt_limit_xaf,
    'entries', coalesce((select jsonb_agg(jsonb_build_object('at', e.created_at, 'kind', e.kind, 'ref_kind', e.ref_kind,
                                                            'ref_id', e.ref_id, 'amount_xaf', e.amount_xaf, 'reason', e.reason)
                                          order by e.created_at desc, e.id desc)
                           from (select * from ledger_entries where account = 'rider' and provider_id = pid
                                  order by created_at desc, id desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) e), '[]'));
end $$;

-- Corrections and cash received, by an admin only, with a reason. Returns the new balance.
create or replace function finance_adjust(p_provider uuid, p_amount integer, p_kind text, p_reason text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_tx uuid := gen_random_uuid(); v_reason text := nullif(left(trim(coalesce(p_reason, '')), 300), '');
begin
  perform require_admin();
  if p_kind not in ('correction', 'payment') then raise exception 'invalid kind' using errcode = '22023'; end if;
  if v_reason is null or length(v_reason) < 5 then raise exception 'a reason is required' using errcode = '22023'; end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 10000000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  if p_kind = 'payment' and p_amount < 0 then raise exception 'a payment is a positive amount received' using errcode = '22023'; end if;
  if not exists (select 1 from providers where id = p_provider) then raise exception 'provider not found' using errcode = '22023'; end if;
  if p_kind = 'payment' then
    insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind, reason, created_by)
    values (v_tx, 'rider', p_provider, -p_amount, 'payment', v_reason, auth.uid()),
           (v_tx, 'cash_received', p_provider, p_amount, 'payment', v_reason, auth.uid());
  else
    insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind, reason, created_by)
    values (v_tx, 'rider', p_provider, p_amount, 'correction', v_reason, auth.uid()),
           (v_tx, 'adjustment', p_provider, -p_amount, 'correction', v_reason, auth.uid());
  end if;
  perform audit('finance_' || p_kind, 'provider', p_provider, jsonb_build_object('amount_xaf', p_amount, 'reason', v_reason));
  return rider_balance(p_provider);
end $$;

create or replace function admin_set_finance(p_commission_pct numeric, p_debt_limit_xaf integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_commission_pct is null or p_commission_pct not between 0 and 50 or p_debt_limit_xaf is null or p_debt_limit_xaf not between 0 and 10000000 then
    raise exception 'invalid settings' using errcode = '22023';
  end if;
  update finance_settings set commission_pct = p_commission_pct, debt_limit_xaf = p_debt_limit_xaf, updated_at = now(), updated_by = auth.uid() where id;
  perform audit('finance_settings', 'finance', null, jsonb_build_object('commission_pct', p_commission_pct, 'debt_limit_xaf', p_debt_limit_xaf));
  return true;
end $$;

create or replace function admin_finance() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object(
    'settings', (select to_jsonb(s) - 'id' - 'updated_by' from finance_settings s where id),
    'reconcile', finance_reconcile(),
    'last_check', (select to_jsonb(c) from finance_checks c order by checked_at desc limit 1),
    'balances', coalesce((select jsonb_agg(jsonb_build_object('provider_id', p.id, 'name', p.display_name, 'balance_xaf', b.bal) order by b.bal desc)
                            from (select provider_id, sum(amount_xaf) as bal from ledger_entries where account = 'rider'
                                   group by provider_id having sum(amount_xaf) <> 0 order by 2 desc limit 200) b
                            join providers p on p.id = b.provider_id), '[]'));
end $$;

-- ---------------------------------------------------------------- 9. dispatch radius widens with time
create or replace function dispatch_radius_at(p_vtype text, p_created timestamptz) returns integer
language sql stable set search_path = public as $$
  select (dispatch_radius(p_vtype) * case when p_created < now() - interval '90 seconds' then 2.0
                                          when p_created < now() - interval '45 seconds' then 1.5 else 1.0 end)::integer;
$$;

-- ---------------------------------------------------------------- 2 + 5 + 7. creating a trip
drop function if exists create_trip_quoted(text, jsonb, jsonb, text, text, text, text, uuid, text);
create function create_trip_quoted(p_quote text, p_pickup jsonb, p_dropoff jsonb, p_payment text default 'cash',
                                   p_passenger_name text default null, p_passenger_phone text default null, p_notes text default null,
                                   p_rider uuid default null, p_vtype text default null, p_client_key uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); q jsonb; b bookings; v_rider uuid; v_vtype text;
  plat float8 := (p_pickup ->> 'lat')::float8; plng float8 := (p_pickup ->> 'lng')::float8;
  dlat float8 := (p_dropoff ->> 'lat')::float8; dlng float8 := (p_dropoff ->> 'lng')::float8;
begin
  -- One booking at a time per customer: retries wait here, then find the booking already made.
  perform pg_advisory_xact_lock(hashtextextended('trip:' || uid::text, 0));
  if p_client_key is not null then
    select * into b from bookings where passenger_user = uid and client_key = p_client_key;
    if found then
      return booking_json(b) || jsonb_build_object('provider', null, 'provider_phone', null, 'replayed', true);
    end if;
  end if;
  if p_payment is null or p_payment not in ('cash', 'mtn_momo', 'orange_money') then p_payment := 'cash'; end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat, plng) or not in_service_area(dlat, dlng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  q := fare_quote_verify(p_quote);
  v_vtype := q ->> 'vehicle_type';
  if (p_vtype is not null and p_vtype <> v_vtype)
     or round(plat::numeric, 6) <> (q ->> 'plat')::numeric or round(plng::numeric, 6) <> (q ->> 'plng')::numeric
     or round(dlat::numeric, 6) <> (q ->> 'dlat')::numeric or round(dlng::numeric, 6) <> (q ->> 'dlng')::numeric then
    raise exception 'quote does not match the trip' using errcode = 'GQ003', hint = 'quote_mismatch';
  end if;
  if v_vtype not in ('moto', 'taxi', 'tricycle', 'truck') then raise exception 'invalid vehicle type'; end if;
  if exists (select 1 from bookings where passenger_user = uid and status in ('accepted', 'arriving', 'in_progress')) then
    raise exception 'you already have a trip in progress' using errcode = '22023', hint = 'trip_in_progress';
  end if;
  if (select count(*) from bookings where passenger_user = uid and status = 'requested' and created_at > now() - interval '2 minutes') >= 2 then
    raise exception 'you already have a pending request';
  end if;
  perform check_rate('trip', 20, interval '1 hour');
  -- A chosen rider is honoured only if they can really take the trip now.
  if p_rider is not null then
    select p.id into v_rider from providers p
     where p.id = p_rider and provider_is_shown(p) and provider_is_live(p) and p.vehicle ->> 'type' = v_vtype
       and p.owner_user_id is distinct from uid and distance_m(p.lat, p.lng, plat, plng) <= dispatch_radius(v_vtype);
  end if;
  insert into bookings (passenger_user, passenger_name, passenger_phone, vehicle_type, pickup_lat, pickup_lng, pickup_label,
                        dropoff_lat, dropoff_lng, dropoff_label, pickup, dropoff, status, fare_estimate_xaf, distance_m, eta_min,
                        payment_method, notes, city, requested_provider, client_key)
  values (uid, nullif(left(trim(p_passenger_name), 80), ''), nullif(left(trim(p_passenger_phone), 25), ''), v_vtype::vehicle_type,
          plat, plng, left(coalesce(p_pickup ->> 'label', ''), 200),
          dlat, dlng, left(coalesce(p_dropoff ->> 'label', ''), 200),
          st_setsrid(st_makepoint(plng, plat), 4326)::geography, st_setsrid(st_makepoint(dlng, dlat), 4326)::geography,
          'requested', (q ->> 'total_xaf')::integer, (q ->> 'distance_m')::integer, (q ->> 'eta_min')::integer,
          p_payment::payment_method, left(p_notes, 300), nearest_city(plat, plng), v_rider, p_client_key)
  returning * into b;
  insert into private.trip_pins (booking_id, pin) values (b.id, new_delivery_code());
  insert into booking_events (booking_id, status, actor) values (b.id, 'requested', uid::text);
  return booking_json(b) || jsonb_build_object('provider', null, 'provider_phone', null);
end $$;

-- Unused by the apps, and it priced a distance sent by the caller: retired.
revoke execute on function create_trip(text, jsonb, jsonb, text, text, text, text, integer, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- 2. parcels and rentals: one per key
create or replace function create_parcel(x jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); r parcels;
  v_key uuid := case when x ->> 'client_key' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (x ->> 'client_key')::uuid end;
  plat float8 := (x -> 'pickup' ->> 'lat')::float8; plng float8 := (x -> 'pickup' ->> 'lng')::float8;
  dlat float8 := (x -> 'dropoff' ->> 'lat')::float8; dlng float8 := (x -> 'dropoff' ->> 'lng')::float8;
begin
  perform pg_advisory_xact_lock(hashtextextended('parcel:' || uid::text, 0));
  if v_key is not null then
    select * into r from parcels where sender_user = uid and client_key = v_key;
    if found then return parcel_json(r, true) || '{"replayed": true}'; end if;
  end if;
  if coalesce(x ->> 'size', '') not in ('small', 'medium', 'large') then x := x || '{"size":"small"}'; end if;
  if coalesce(trim(x ->> 'sender_name'), '') = '' or coalesce(trim(x ->> 'receiver_name'), '') = ''
     or coalesce(trim(x ->> 'sender_phone'), '') = '' or coalesce(trim(x ->> 'receiver_phone'), '') = '' then
    raise exception 'sender and receiver required';
  end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat, plng) or not in_service_area(dlat, dlng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  perform check_rate('parcel', 15, interval '1 hour');
  insert into parcels (sender_user, sender_name, sender_phone, receiver_name, receiver_phone, pickup, dropoff, size, notes, fare_xaf, otp, city, client_key)
  values (uid, left(trim(x ->> 'sender_name'), 80), left(trim(x ->> 'sender_phone'), 25),
          left(trim(x ->> 'receiver_name'), 80), left(trim(x ->> 'receiver_phone'), 25),
          jsonb_build_object('lat', plat, 'lng', plng, 'label', left(coalesce(x -> 'pickup' ->> 'label', ''), 200)),
          jsonb_build_object('lat', dlat, 'lng', dlng, 'label', left(coalesce(x -> 'dropoff' ->> 'label', ''), 200)),
          x ->> 'size', left(x ->> 'notes', 300),
          (fare_parcel(x ->> 'size', plat, plng, dlat, dlng) ->> 'total_xaf')::integer, new_delivery_code(), nearest_city(plat, plng), v_key)
  returning * into r;
  return parcel_json(r, true);
end $$;

drop function if exists create_rental_request(uuid, text, text, date, date, boolean);
create function create_rental_request(p_vehicle uuid, p_name text, p_phone text, p_start date, p_end date, p_with_driver boolean,
                                      p_client_key uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := require_user(); v rental_vehicles; r rental_requests;
begin
  perform pg_advisory_xact_lock(hashtextextended('rental:' || uid::text, 0));
  if p_client_key is not null then
    select * into r from rental_requests where customer_user = uid and client_key = p_client_key;
    if found then return rental_request_json(r) || '{"replayed": true}'; end if;
  end if;
  select * into v from rental_vehicles where id = p_vehicle;
  if not found or not v.available or not provider_is_approved(v.provider_id) then raise exception 'vehicle unavailable'; end if;
  if exists (select 1 from providers where id = v.provider_id and owner_user_id = uid) then raise exception 'you cannot rent your own vehicle'; end if;
  if p_end is null or p_start is null or p_end < p_start or p_start < current_date or p_end > p_start + 180 or p_start > current_date + 365 then
    raise exception 'invalid dates';
  end if;
  if exists (select 1 from rental_requests x where x.vehicle_id = v.id and x.status in ('confirmed', 'active')
                and x.start_date <= p_end and x.end_date >= p_start) then
    raise exception 'vehicle unavailable on these dates';
  end if;
  if length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) not between 8 and 15 then raise exception 'phone required'; end if;
  perform check_rate('rental', 10, interval '1 hour');
  insert into rental_requests (vehicle_id, vehicle_label, provider_id, customer_user, customer_name, phone, start_date, end_date,
                               with_driver, total_xaf, deposit_xaf, client_key)
  values (v.id, v.brand || ' ' || v.model, v.provider_id, uid, coalesce(nullif(left(trim(p_name), 80), ''), 'Client'), left(trim(p_phone), 25),
          p_start, p_end, coalesce(p_with_driver, false), (p_end - p_start + 1) * v.price_per_day_xaf, v.deposit_xaf, p_client_key)
  returning * into r;
  perform notify_user((select owner_user_id from providers where id = v.provider_id), 'rental_requested',
                      jsonb_build_object('vehicle', r.vehicle_label, 'customer', r.customer_name));
  return rental_request_json(r);
end $$;

create or replace function parcel_json(x parcels, p_with_otp boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(x) - 'otp' - 'otp_attempts' - 'sender_user' - 'photo_url' - 'client_key') || jsonb_build_object(
    'sender_user_id', x.sender_user, 'photo', x.photo_url,
    'otp', case when p_with_otp then x.otp end,
    'code_locked', x.otp_attempts >= 5,
    'rating', review_stars('parcel', x.id),
    'provider_name', (select display_name from providers where id = x.provider_id));
$$;

create or replace function rental_request_json(r rental_requests) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(r) - 'client_key') || jsonb_build_object('customer_user_id', r.customer_user, 'rating', review_stars('rental', r.id),
    'provider_name', (select display_name from providers where id = r.provider_id));
$$;

-- ---------------------------------------------------------------- 1 + 6 + 8 + 9. accepting a trip
create or replace function accept_trip(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; b bookings; v_rider_phone text; v_cust_phones text[];
begin
  perform require_registered();
  -- Locking the rider first means they cannot accept two trips at the same moment.
  select * into p from providers where owner_user_id = auth.uid() for update;
  if not found or p.verification_status <> 'approved' or not p.is_online or p.vehicle is null then return false; end if;
  if provider_over_limit(p.id) then return false; end if;
  if exists (select 1 from bookings where provider_id = p.id and status in ('accepted', 'arriving', 'in_progress')) then return false; end if;
  select * into b from bookings where id = p_id for update;          -- row lock: single winner
  if not found or b.status <> 'requested' or b.provider_id is not null or b.created_at < now() - interval '3 minutes' then return false; end if;
  if b.passenger_user = auth.uid() then                                -- no trips with yourself (fake ratings)
    perform raise_flag('self_booking', auth.uid(), p.id, p_id);
    return false;
  end if;
  if b.vehicle_type::text is distinct from p.vehicle ->> 'type' then return false; end if;
  if not trip_open_to(b, p.id) then return false; end if;
  if distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) > dispatch_radius_at(b.vehicle_type::text, b.created_at) * 1.25 then return false; end if;
  if exists (select 1 from bookings where passenger_user = b.passenger_user and status in ('accepted', 'arriving', 'in_progress')) then return false; end if;
  -- Same phone number as the customer: allowed (family, a shared phone) but worth a look.
  v_rider_phone := right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 9);
  v_cust_phones := array[right(regexp_replace(coalesce(b.passenger_phone, ''), '\D', '', 'g'), 9),
                         right(regexp_replace(coalesce((select phone from profiles where user_id = b.passenger_user), ''), '\D', '', 'g'), 9)];
  if length(v_rider_phone) = 9 and v_rider_phone = any (v_cust_phones) then
    perform raise_flag('same_phone', auth.uid(), p.id, p_id);
  end if;
  begin
    update bookings set provider_id = p.id, status = 'accepted', accepted_at = now(), updated_at = now() where id = p_id;
  exception when unique_violation then
    return false;                                                       -- one active trip per rider / per customer
  end;
  insert into booking_events (booking_id, status, actor) values (p_id, 'accepted', p.id::text);
  -- The customers other open requests are no longer needed: the first rider to accept wins.
  with other as (
    update bookings set status = 'cancelled', updated_at = now()
     where passenger_user = b.passenger_user and status = 'requested' and id <> p_id returning id)
  insert into booking_events (booking_id, status, actor) select id, 'cancelled', 'system' from other;
  perform notify_user(b.passenger_user, 'booking_accepted', jsonb_build_object('provider', p.display_name));
  return true;
end $$;

create or replace function incoming_requests() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p providers; v_type text;
begin
  perform expire_stale_trips();
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not p.is_online or p.vehicle is null then return '[]'; end if;
  -- Heartbeat, at most one write a minute (the app polls every few seconds).
  if p.last_seen_at is null or p.last_seen_at < now() - interval '1 minute' then
    update providers set last_seen_at = now() where id = p.id;
  end if;
  if provider_over_limit(p.id) then return '[]'; end if;
  v_type := p.vehicle ->> 'type';
  if exists (select 1 from bookings where provider_id = p.id and status in ('accepted', 'arriving', 'in_progress')) then return '[]'; end if;
  return coalesce((select jsonb_agg(booking_json(x.b) || jsonb_build_object(
                            'passenger_phone', mask_phone((x.b).passenger_phone), 'pickup_distance_m', x.d,
                            'direct', coalesce((x.b).requested_provider = p.id, false))
                          order by ((x.b).requested_provider = p.id) desc nulls last, x.d, (x.b).created_at)
                     from (select b, distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) as d from bookings b
                            where b.status = 'requested' and b.provider_id is null
                              and b.created_at > now() - interval '2 minutes'
                              and b.vehicle_type::text = v_type
                              and b.passenger_user is distinct from p.owner_user_id
                              and not (p.id = any (b.declined_by))
                              and b.pickup_lat between p.lat - 0.5 and p.lat + 0.5 and b.pickup_lng between p.lng - 0.5 and p.lng + 0.5
                              and trip_open_to(b, p.id)) x
                    where x.d <= dispatch_radius_at(v_type, (x.b).created_at)), '[]');
end $$;

-- ---------------------------------------------------------------- 4 + 5 + 8 + 10. trip progress
create or replace function start_trip(p_id uuid, p_pin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bookings; pid uuid; v_pin private.trip_pins; v_attempts int;
begin
  perform require_registered();
  pid := my_provider_id();
  if pid is null or not exists (select 1 from providers where id = pid and verification_status = 'approved') then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;
  select * into b from bookings where id = p_id for update;
  if not found or b.provider_id is distinct from pid or b.status not in ('accepted', 'arriving') then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;
  if coalesce(trim(p_pin), '') = '' then
    update bookings set status = 'in_progress', started_at = now(), pin_verified = false, updated_at = now() where id = p_id;
    insert into booking_events (booking_id, status, actor, payload) values (p_id, 'in_progress', auth.uid()::text, '{"pin": false}');
    perform raise_flag('pin_skipped', auth.uid(), pid, p_id);
    return jsonb_build_object('ok', true, 'verified', false);
  end if;
  select * into v_pin from private.trip_pins where booking_id = p_id for update;
  if not found or v_pin.attempts >= 5 then
    return jsonb_build_object('ok', false, 'error', 'pin_locked', 'attempts_left', 0);
  end if;
  if trim(p_pin) is distinct from v_pin.pin then
    update private.trip_pins set attempts = attempts + 1 where booking_id = p_id returning attempts into v_attempts;
    if v_attempts >= 5 then perform raise_flag('pin_locked', auth.uid(), pid, p_id); end if;
    return jsonb_build_object('ok', false, 'error', case when v_attempts >= 5 then 'pin_locked' else 'wrong_pin' end,
                              'attempts_left', greatest(5 - v_attempts, 0));
  end if;
  update bookings set status = 'in_progress', started_at = now(), pin_verified = true, updated_at = now() where id = p_id;
  insert into booking_events (booking_id, status, actor, payload) values (p_id, 'in_progress', auth.uid()::text, '{"pin": true}');
  return jsonb_build_object('ok', true, 'verified', true);
end $$;

create or replace function set_trip_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
declare b bookings; pid uuid := my_provider_id(); is_passenger boolean; is_rider boolean; can_work boolean;
begin
  perform require_user();
  select * into b from bookings where id = p_id for update;
  if not found then return false; end if;
  is_passenger := coalesce(b.passenger_user = auth.uid(), false);
  is_rider := pid is not null and b.provider_id = pid;
  can_work := is_rider and exists (select 1 from providers where id = pid and verification_status = 'approved');
  if p_status = 'cancelled' and (is_passenger or is_rider or is_admin()) and b.status in ('requested', 'accepted', 'arriving') then
    update bookings set status = 'cancelled', updated_at = now() where id = p_id;
    insert into booking_events (booking_id, status, actor) values (p_id, 'cancelled', auth.uid()::text);
    if b.status in ('accepted', 'arriving') and (is_passenger or is_rider) then
      perform flag_cancellations(auth.uid(), case when is_rider then pid end);
    end if;
    return true;
  elsif can_work and p_status = 'arriving' and b.status = 'accepted' then
    update bookings set status = 'arriving', arrived_at = now(), updated_at = now() where id = p_id;
  elsif can_work and p_status = 'in_progress' and b.status in ('accepted', 'arriving') then
    -- Older app versions start here, without the PIN: allowed, flagged.
    update bookings set status = 'in_progress', started_at = now(), pin_verified = false, updated_at = now() where id = p_id;
    perform raise_flag('pin_skipped', auth.uid(), pid, p_id);
  elsif is_rider and p_status = 'completed' and b.status = 'in_progress' then
    -- A trip under way can still be finished by a rider suspended meanwhile (the passenger is on board).
    update bookings set status = 'completed', completed_at = now(), fare_final_xaf = fare_estimate_xaf, updated_at = now() where id = p_id;
    update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + b.fare_estimate_xaf where id = pid;
    perform ledger_post_commission('trip', p_id, pid, b.fare_estimate_xaf);
    if coalesce(b.pin_verified, false) then
      perform notify_user(b.passenger_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = pid)));
    end if;
  else
    return false;
  end if;
  insert into booking_events (booking_id, status, actor) values (p_id, p_status::booking_status, auth.uid()::text);
  return true;
end $$;

create or replace function get_trip(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bookings; p providers; revealed boolean; active boolean;
begin
  perform expire_stale_trips();
  select * into b from bookings where id = p_id;
  if not found then return null; end if;
  if not coalesce(b.passenger_user = auth.uid() or b.provider_id = my_provider_id() or is_admin(), false) then return null; end if;
  select * into p from providers where id = b.provider_id;
  revealed := b.status in ('accepted', 'arriving', 'in_progress', 'completed');
  active := b.status in ('accepted', 'arriving', 'in_progress');
  return booking_json(b) || jsonb_build_object(
    'provider', case when p.id is null then null else provider_json(p, 'guest')
       || case when revealed then jsonb_build_object('vehicle', p.vehicle) else '{}' end
       || case when active then jsonb_build_object('last_location', jsonb_build_object('lat', p.lat, 'lng', p.lng), 'seen_at', p.last_seen_at) else '{}' end end,
    'requested_provider_name', (select display_name from providers where id = b.requested_provider),
    'provider_phone', case when revealed then p.phone end,
    -- Only the passenger sees the PIN, and only until the trip starts.
    'start_pin', case when b.passenger_user = auth.uid() and b.status in ('accepted', 'arriving')
                      then (select pin from private.trip_pins where booking_id = b.id) end,
    'pin_verified', b.pin_verified);
end $$;

-- ---------------------------------------------------------------- parcels: work by approved couriers, commission
create or replace function accept_parcel(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; r parcels;
begin
  perform require_registered();
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not 'express' = any (p.services) then return false; end if;
  if provider_over_limit(p.id) then return false; end if;
  update parcels x set provider_id = p.id, status = 'accepted', updated_at = now()
   where x.id = p_id and x.status = 'requested' and x.sender_user is distinct from p.owner_user_id
     and (x.city = p.city_name or distance_m(p.lat, p.lng, (x.pickup ->> 'lat')::float8, (x.pickup ->> 'lng')::float8) <= 20000)
  returning * into r;
  if not found then return false; end if;
  perform notify_user(r.sender_user, 'parcel_accepted', jsonb_build_object('provider', p.display_name));
  return true;
end $$;

create or replace function pickup_parcel(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_registered();
  update parcels set status = 'in_transit', updated_at = now()
   where id = p_id and provider_id = my_provider_id() and status = 'accepted'
     and exists (select 1 from providers where id = my_provider_id() and verification_status = 'approved');
  return found;
end $$;

create or replace function deliver_parcel(p_id uuid, p_otp text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r parcels;
begin
  perform require_registered();
  select * into r from parcels where id = p_id and provider_id = my_provider_id() and status in ('accepted', 'in_transit') for update;
  if not found or r.otp_attempts >= 5 then return false; end if;
  if r.otp is distinct from trim(p_otp) then
    update parcels set otp_attempts = otp_attempts + 1, updated_at = now() where id = p_id returning * into r;
    if r.otp_attempts = 5 then perform notify_user(r.sender_user, 'parcel_code_locked', jsonb_build_object('receiver', r.receiver_name)); end if;
    return false;
  end if;
  update parcels set status = 'delivered', updated_at = now() where id = p_id;
  update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + r.fare_xaf where id = r.provider_id;
  perform ledger_post_commission('parcel', p_id, r.provider_id, r.fare_xaf);
  perform notify_user(r.sender_user, 'parcel_delivered', jsonb_build_object('receiver', r.receiver_name));
  perform notify_user(r.sender_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = r.provider_id)));
  return true;
end $$;

-- ---------------------------------------------------------------- 3. rentals
create or replace function respond_rental(p_id uuid, p_confirm boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare r rental_requests;
begin
  perform require_registered();
  select * into r from rental_requests where id = p_id and provider_id = my_provider_id() and status = 'requested' for update;
  if not found then return false; end if;
  if p_confirm then
    if not provider_is_approved(r.provider_id) then return false; end if;
    -- One confirmation at a time per vehicle, and never two customers on the same dates.
    perform 1 from rental_vehicles where id = r.vehicle_id for update;
    if exists (select 1 from rental_requests x where x.vehicle_id = r.vehicle_id and x.id <> r.id and x.status in ('confirmed', 'active')
                  and x.start_date <= r.end_date and x.end_date >= r.start_date) then
      raise exception 'vehicle unavailable on these dates';
    end if;
  end if;
  begin
    update rental_requests set status = case when p_confirm then 'confirmed' else 'declined' end, updated_at = now() where id = p_id;
  exception when exclusion_violation then
    raise exception 'vehicle unavailable on these dates';
  end;
  perform notify_user(r.customer_user, case when p_confirm then 'rental_confirmed' else 'rental_declined' end,
                      jsonb_build_object('vehicle', r.vehicle_label));
  return true;
end $$;

create or replace function set_rental_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r rental_requests;
begin
  perform require_user();
  if p_status = 'cancelled' then
    update rental_requests set status = 'cancelled', updated_at = now()
     where id = p_id and customer_user = auth.uid() and status in ('requested', 'confirmed') returning * into r;
  elsif p_status = 'active' then
    update rental_requests set status = 'active', updated_at = now()
     where id = p_id and provider_id = my_provider_id() and status = 'confirmed' and provider_is_approved(provider_id) returning * into r;
  elsif p_status = 'completed' then
    update rental_requests set status = 'completed', updated_at = now()
     where id = p_id and provider_id = my_provider_id() and status = 'active' returning * into r;
    if found then
      update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + r.total_xaf where id = r.provider_id;
      perform ledger_post_commission('rental', p_id, r.provider_id, r.total_xaf);
      perform notify_user(r.customer_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = r.provider_id)));
    end if;
  end if;
  return r.id is not null;
end $$;

-- ---------------------------------------------------------------- 6. impossible speed
create or replace function set_online(p_online boolean, p_lat double precision default null, p_lng double precision default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); p providers; v_m float8; v_s float8;
begin
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and not in_service_area(p_lat, p_lng)) then
    raise exception 'position outside the service area' using errcode = '22023', hint = 'outside_service_area';
  end if;
  select * into p from providers where owner_user_id = uid;
  if not found then return false; end if;
  if p_online and p.verification_status <> 'approved' then return false; end if;
  -- More than 150 km/h over more than 2 km since the last position: flag (a GPS jump or a faked position).
  if p_lat is not null and p.lat is not null and p.last_seen_at > now() - interval '1 hour' then
    v_m := distance_m(p.lat, p.lng, p_lat, p_lng);
    v_s := greatest(extract(epoch from now() - p.last_seen_at), 1);
    if v_m > 2000 and v_m / v_s * 3.6 > 150 then
      perform raise_flag('impossible_speed', uid, p.id, null,
                         jsonb_build_object('km', round((v_m / 1000)::numeric, 1), 'seconds', round(v_s::numeric), 'kmh', round((v_m / v_s * 3.6)::numeric)));
    end if;
  end if;
  update providers set is_online = p_online, last_seen_at = now(),
         lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng),
         last_location = case when p_lat is not null and p_lng is not null
                              then st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography else last_location end
   where id = p.id;
  return true;
end $$;

-- ---------------------------------------------------------------- 10. suspension stops work not yet under way
create or replace function release_provider_work(p_provider uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare v_name text; n int := 0; b record; x record;
begin
  select display_name into v_name from providers where id = p_provider;
  for b in select id, passenger_user from bookings where provider_id = p_provider and status in ('accepted', 'arriving') for update loop
    update bookings set status = 'cancelled', updated_at = now() where id = b.id;
    insert into booking_events (booking_id, status, actor) values (b.id, 'cancelled', 'admin');
    perform notify_user(b.passenger_user, 'booking_cancelled_provider', jsonb_build_object('provider', v_name));
    n := n + 1;
  end loop;
  for x in select id, sender_user from parcels where provider_id = p_provider and status = 'accepted' for update loop
    update parcels set status = 'cancelled', updated_at = now() where id = x.id;
    perform notify_user(x.sender_user, 'parcel_cancelled_provider', jsonb_build_object('provider', v_name));
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function admin_decide(p_id uuid, p_decision text, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; v_status verification_status;
begin
  perform require_admin();
  if p_decision not in ('approve', 'reject', 'request_changes', 'suspend') then raise exception 'invalid decision'; end if;
  if p_decision <> 'approve' and coalesce(trim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  v_status := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
                              when 'request_changes' then 'changes_requested' else 'suspended' end;
  update providers set verification_status = v_status, review_note = case when p_decision = 'approve' then null else trim(p_reason) end,
         reviewed_at = now(), reviewed_by = auth.uid(),
         is_online = case when p_decision = 'approve' then is_online else false end, updated_at = now()
   where id = p_id returning * into p;
  if not found then return false; end if;
  if p_decision = 'request_changes' then update provider_applications set status = 'draft' where provider_id = p_id; end if;
  if p_decision <> 'approve' then perform release_provider_work(p_id); end if;
  perform audit(p_decision, 'provider', p_id, jsonb_build_object('reason', p_reason));
  perform notify_user(p.owner_user_id, case p_decision when 'approve' then 'provider_approved' when 'reject' then 'provider_rejected'
                                                         when 'request_changes' then 'provider_changes_requested' else 'provider_suspended' end,
                      jsonb_build_object('reason', coalesce(p_reason, '')));
  return true;
end $$;

create or replace function admin_block_user(p_user uuid, p_blocked boolean, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_user = auth.uid() then raise exception 'you cannot block yourself'; end if;
  update profiles set is_blocked = p_blocked, updated_at = now() where user_id = p_user and role <> 'admin';
  if not found then return false; end if;
  if p_blocked then
    update providers set is_online = false where owner_user_id = p_user;
    perform release_provider_work(id) from providers where owner_user_id = p_user;
  end if;
  perform audit(case when p_blocked then 'block' else 'unblock' end, 'user', p_user, jsonb_build_object('reason', p_reason));
  return true;
end $$;

-- ---------------------------------------------------------------- 6. admin review of flags
create or replace function admin_fraud_flags(p_status text default 'open', p_limit integer default 200) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
            'id', f.id, 'kind', f.kind, 'status', f.status, 'created_at', f.created_at, 'details', f.details,
            'ref_id', f.ref_id, 'note', f.note, 'reviewed_at', f.reviewed_at,
            'subject', f.subject, 'subject_name', (select full_name from profiles where user_id = f.subject),
            'provider_id', f.provider_id, 'provider_name', (select display_name from providers where id = f.provider_id))
          order by f.created_at desc)
     from (select * from fraud_flags where p_status is null or status = p_status
            order by created_at desc limit least(greatest(coalesce(p_limit, 200), 1), 1000)) f), '[]');
end $$;

create or replace function admin_review_flag(p_id uuid, p_status text, p_note text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_note text := nullif(left(trim(coalesce(p_note, '')), 500), '');
begin
  perform require_admin();
  if p_status not in ('dismissed', 'confirmed') then raise exception 'invalid status' using errcode = '22023'; end if;
  if v_note is null or length(v_note) < 3 then raise exception 'a note is required' using errcode = '22023'; end if;
  update fraud_flags set status = p_status, note = v_note, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
  if not found then return false; end if;
  perform audit('flag_' || p_status, 'fraud_flag', p_id, jsonb_build_object('reason', v_note));
  return true;
end $$;

-- ---------------------------------------------------------------- 9. housekeeping jobs
select cron.schedule('gobert-expire-trips', '* * * * *', 'select public.expire_stale_trips()');
select cron.schedule('gobert-ledger-check', '15 1 * * *', 'select public.finance_reconcile_daily()');

-- ---------------------------------------------------------------- privileges
revoke execute on function raise_flag(text, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function flag_cancellations(uuid, uuid) from public, anon, authenticated;
revoke execute on function ledger_balanced() from public, anon, authenticated;
revoke execute on function ledger_append_only() from public, anon, authenticated;
revoke execute on function rider_balance(uuid) from public, anon, authenticated;
revoke execute on function provider_over_limit(uuid) from public, anon, authenticated;
revoke execute on function ledger_post_commission(text, uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function finance_reconcile() from public, anon, authenticated;
revoke execute on function finance_reconcile_daily() from public, anon, authenticated;
revoke execute on function release_provider_work(uuid) from public, anon, authenticated;
revoke execute on function dispatch_radius_at(text, timestamptz) from public, anon, authenticated;

revoke execute on function create_trip_quoted(text, jsonb, jsonb, text, text, text, text, uuid, text, uuid) from public, anon;
grant execute on function create_trip_quoted(text, jsonb, jsonb, text, text, text, text, uuid, text, uuid) to authenticated;
revoke execute on function create_rental_request(uuid, text, text, date, date, boolean, uuid) from public, anon;
grant execute on function create_rental_request(uuid, text, text, date, date, boolean, uuid) to authenticated;
revoke execute on function start_trip(uuid, text) from public, anon;
grant execute on function start_trip(uuid, text) to authenticated;
revoke execute on function my_statement(integer) from public, anon;
grant execute on function my_statement(integer) to authenticated;
revoke execute on function finance_adjust(uuid, integer, text, text) from public, anon;
grant execute on function finance_adjust(uuid, integer, text, text) to authenticated;
revoke execute on function admin_set_finance(numeric, integer) from public, anon;
grant execute on function admin_set_finance(numeric, integer) to authenticated;
revoke execute on function admin_finance() from public, anon;
grant execute on function admin_finance() to authenticated;
revoke execute on function admin_fraud_flags(text, integer) from public, anon;
grant execute on function admin_fraud_flags(text, integer) to authenticated;
revoke execute on function admin_review_flag(uuid, text, text) from public, anon;
grant execute on function admin_review_flag(uuid, text, text) to authenticated;

comment on function start_trip(uuid, text) is 'Rider starts the trip with the PIN of the passenger (5 tries), or without it (flagged).';
comment on function finance_adjust(uuid, integer, text, text) is 'Admin only, with a reason: correction (+/-) or cash received from the rider. Audited.';
