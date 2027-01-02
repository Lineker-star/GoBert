-- Phase 7: bookings, money and race conditions (migration 0024). The parallel versions of these
-- checks (50 requests at once, 20 rounds) run in the Test Lab "race" job (scripts/lab/race-lab.mjs).
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 c1, 02 c2, 08 c3 customers · 03 r1, 04 r2, 05 r3 riders · 06 admin · 07 business owner
insert into auth.users (instance_id, id, aud, role, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000090' || x)::uuid, 'authenticated', 'authenticated',
       '2376900090' || x, false, now(), now()
  from unnest(array['01', '02', '03', '04', '05', '06', '07', '08']) x;
insert into profiles (user_id, role, provider_kind, full_name, phone)
select id, case when right(id::text, 2) in ('03', '04', '05', '07') then 'provider' when right(id::text, 2) = '06' then 'admin' else 'passenger' end::user_role,
       case when right(id::text, 2) in ('03', '04', '05') then 'rider' when right(id::text, 2) = '07' then 'business' end::provider_kind,
       'Test ' || right(id::text, 2), '+' || phone
  from auth.users where id::text like '00000000-0000-4000-a000-0000000090%';
insert into admin_roles (user_id, role) values ('00000000-0000-4000-a000-000000009006', 'super_admin');
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, vehicle, services, is_online, lat, lng, last_seen_at)
select ('00000000-0000-4000-a000-0000000091' || x)::uuid, ('00000000-0000-4000-a000-0000000090' || x)::uuid,
       case when x = '07' then 'business' else 'rider' end::provider_kind, 'Rider ' || x, 'approved', '+2376900090' || x, 'Bertoua',
       case when x <> '07' then '{"type":"moto"}'::jsonb end, case when x = '07' then array['rent'] else array['moto', 'express'] end,
       x <> '07', 4.5776, 13.6848, now()
  from unnest(array['03', '04', '05', '07']) x;
insert into rental_vehicles (id, provider_id, type, brand, model, plate, seats, price_per_hour_xaf, price_per_day_xaf, with_driver, deposit_xaf)
values ('00000000-0000-4000-a000-000000009201', '00000000-0000-4000-a000-000000009107', 'car', 'Test', 'Car', 'LT 900 AA', 5, 3000, 20000, false, 50000);

create temp table q as select quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id' as id;
create temp table ids (name text primary key, id uuid);
grant select on q to authenticated;
grant select, insert, update on ids to authenticated;

create function pg_temp.act(x text, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000090' || x, 'role', 'authenticated',
                    'aal', aal, 'is_anonymous', false, 'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
$$;
create function pg_temp.trip(k uuid default null, ph text default null, pay text default 'cash') returns uuid language sql as $$
  select (create_trip_quoted((select id from q), '{"lat":4.5776,"lng":13.6848,"label":"A"}', '{"lat":4.5895,"lng":13.6963,"label":"B"}',
          p_payment => pay, p_passenger_phone => ph, p_vtype => 'moto', p_client_key => k) ->> 'id')::uuid;
$$;
create function pg_temp.id(n text) returns uuid language sql as $$ select id from ids where name = n $$;
create function pg_temp.flags(k text, x text) returns int language sql security definer as $$
  select count(*)::int from fraud_flags where kind = k and subject = ('00000000-0000-4000-a000-0000000090' || x)::uuid;
$$;

-- ---------------------------------------------------------------- privileges
select ok(not has_function_privilege('authenticated', 'create_trip(text, jsonb, jsonb, text, text, text, text, integer, uuid)', 'execute'),
  'the old create_trip (price from a client distance) is retired');
select ok(not has_function_privilege('anon', 'start_trip(uuid, text)', 'execute'), 'visitors cannot start a trip');
select ok(not has_function_privilege('authenticated', 'raise_flag(text, uuid, uuid, uuid, jsonb)', 'execute'), 'nobody can raise or forge a flag');
select ok(not has_function_privilege('authenticated', 'ledger_post_commission(text, uuid, uuid, integer)', 'execute'), 'nobody can post to the ledger');
select ok(not has_function_privilege('authenticated', 'release_provider_work(uuid)', 'execute'), 'nobody can cancel a provider''s work directly');
select ok(not has_table_privilege('authenticated', 'fraud_flags', 'select') and not has_table_privilege('authenticated', 'ledger_entries', 'select')
          and not has_table_privilege('authenticated', 'ledger_entries', 'insert') and not has_table_privilege('authenticated', 'finance_settings', 'update'),
  'flags, ledger and finance settings are not reachable through the API');
select ok((select prosecdef from pg_proc where proname = 'ledger_balanced'),
  'the balance check runs at commit with the right to read the ledger (the caller may not read it)');
select is((select count(*)::int from cron.job where jobname in ('gobert-expire-trips', 'gobert-ledger-check')), 2,
  'unanswered requests expire every minute and the ledger is checked daily');

-- ---------------------------------------------------------------- payments and double taps
set local role authenticated;
select pg_temp.act('01');
insert into ids values ('t1', pg_temp.trip('11111111-1111-4111-8111-111111111111', null, 'mtn_momo'));
select is((get_trip(pg_temp.id('t1')) ->> 'payment_method'), 'mtn_momo', 'paying the rider by MoMo is kept as chosen');
select is(pg_temp.trip('11111111-1111-4111-8111-111111111111'), pg_temp.id('t1'), 'a retry with the same key returns the same booking');
select is((select count(*)::int from my_trips() x, jsonb_array_elements(x) e where e ->> 'status' = 'requested'), 1, 'and creates nothing new');
select ok((select (get_trip(pg_temp.id('t1')) ->> 'start_pin') is null), 'no PIN shown before a rider accepts');

-- ---------------------------------------------------------------- accepting: one winner, one active trip each
select pg_temp.act('03');
select is(accept_trip(pg_temp.id('t1')), true, 'rider 1 accepts');
select pg_temp.act('04');
select is(accept_trip(pg_temp.id('t1')), false, 'rider 2 loses the race');
select ok((select (get_trip(pg_temp.id('t1')) ->> 'start_pin') is null), 'another rider never sees the PIN');
select pg_temp.act('03');
select ok((select (get_trip(pg_temp.id('t1')) ->> 'start_pin') is null), 'the assigned rider never sees the PIN');
select ok(not exists (select 1 from jsonb_array_elements(provider_trips()) e where e ? 'start_pin'), 'nor in their trip list');
select throws_ok($$ select pin from private.trip_pins $$, '42501', null, 'nor by reading the PIN table directly');
select ok(not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bookings' and column_name ~ 'pin$'),
  'the PIN is not a column of bookings (which riders may read)');
select pg_temp.act('01');
select ok((select get_trip(pg_temp.id('t1')) ->> 'start_pin' ~ '^[0-9]{4}$'), 'the passenger sees a 4-digit PIN');
select throws_ok($$ select pg_temp.trip() $$, '22023', 'you already have a trip in progress', 'one active trip per customer');
select pg_temp.act('02');
insert into ids values ('t2', pg_temp.trip());
select pg_temp.act('03');
select is(accept_trip(pg_temp.id('t2')), false, 'a rider on a trip cannot accept another');
reset role;
select throws_ok($$ update bookings set provider_id = '00000000-0000-4000-a000-000000009103', status = 'accepted' where id = (select id from ids where name = 't2') $$,
  '23505', null, 'the database refuses a second active trip for a rider');
select throws_ok($$ insert into bookings (passenger_user, vehicle_type, status, provider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng)
                    values ('00000000-0000-4000-a000-000000009001', 'moto', 'accepted', '00000000-0000-4000-a000-000000009104', 4.5, 13.6, 4.6, 13.7) $$,
  '23505', null, 'and a second active trip for a customer');

-- ---------------------------------------------------------------- impossible changes
set local role authenticated;
select pg_temp.act('04');
select is(accept_trip(pg_temp.id('t2')), true, 'rider 2 accepts customer 2''s trip');
select is(set_trip_status(pg_temp.id('t2'), 'completed'), false, 'a trip cannot be completed before it starts');
reset role;
select throws_ok($$ update bookings set status = 'completed' where id = (select id from ids where name = 't2') $$, '23514', null,
  'the database refuses accepted -> completed');
select throws_ok($$ update bookings set status = 'requested' where id = (select id from ids where name = 't2') $$, '23514', null,
  'and going back to requested');

-- ---------------------------------------------------------------- the start PIN
set local role authenticated;
select pg_temp.act('03');
select is(start_trip(pg_temp.id('t1'), '0000') ->> 'error', 'wrong_pin', 'a wrong PIN does not start the trip (PINs are 1000-9999)');
reset role;
select is((select status::text from bookings where id = pg_temp.id('t1')), 'accepted', 'still accepted');
create temp table pin as select pin as start_pin from private.trip_pins where booking_id = (select id from ids where name = 't1');
grant select on pin to authenticated;
set local role authenticated;
select pg_temp.act('04');
select is(start_trip(pg_temp.id('t1'), (select start_pin from pin)) ->> 'error', 'not_allowed', 'another rider cannot start it, even with the PIN');
select pg_temp.act('03');
select is(start_trip(pg_temp.id('t1'), (select start_pin from pin)), '{"ok": true, "verified": true}'::jsonb, 'the right PIN starts the trip');
select pg_temp.act('01');
select ok((select (get_trip(pg_temp.id('t1')) ->> 'start_pin') is null and (get_trip(pg_temp.id('t1')) ->> 'pin_verified')::boolean),
  'once started the PIN is no longer shown');
select pg_temp.act('03');
select is(set_trip_status(pg_temp.id('t1'), 'completed'), true, 'the rider completes the trip');
select is(set_trip_status(pg_temp.id('t1'), 'cancelled'), false, 'a completed trip cannot be cancelled');
select pg_temp.act('01');
select is(set_trip_status(pg_temp.id('t1'), 'cancelled'), false, 'not by the passenger either');
reset role;
select throws_ok($$ update bookings set status = 'cancelled' where id = (select id from ids where name = 't1') $$, '23514', null,
  'the database refuses completed -> cancelled');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000009001' and kind = 'rate_request'), 1,
  'a trip started with the PIN asks the passenger for a review');
set local role authenticated;
select pg_temp.act('01');
select is(rate_trip(pg_temp.id('t1'), 5, 'Bien'), true, 'the passenger rates');
select is(rate_trip(pg_temp.id('t1'), 4, 'Bien'), true, 'and may change the rating');
select pg_temp.act('03');
select is(rate_trip(pg_temp.id('t1'), 5), false, 'the rider cannot rate their own trip');
reset role;
select is((select count(*)::int from reviews where ref_id = pg_temp.id('t1')), 1, 'one review per trip, never two');

-- Starting without the PIN: allowed, flagged, and no review request.
set local role authenticated;
select pg_temp.act('04');
select is(start_trip(pg_temp.id('t2'), null), '{"ok": true, "verified": false}'::jsonb, 'a rider may start without the PIN');
select is(set_trip_status(pg_temp.id('t2'), 'completed'), true, 'and complete');
reset role;
select is(pg_temp.flags('pin_skipped', '04'), 1, 'the start without PIN is flagged');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000009002' and kind = 'rate_request'), 0,
  'and the passenger is not asked for a review');

-- Five wrong PINs lock it.
set local role authenticated;
select pg_temp.act('01');
insert into ids values ('t3', pg_temp.trip());
select pg_temp.act('03');
select is(accept_trip(pg_temp.id('t3')), true, 'rider 1 accepts a new trip');
select is((select string_agg(start_trip(pg_temp.id('t3'), 'x') ->> 'error', ',') from generate_series(1, 6)),
  'wrong_pin,wrong_pin,wrong_pin,wrong_pin,pin_locked,pin_locked', 'five wrong PINs lock it');
reset role;
create temp table pin3 as select pin as start_pin from private.trip_pins where booking_id = (select id from ids where name = 't3');
grant select on pin3 to authenticated;
set local role authenticated;
select pg_temp.act('03');
select is(start_trip(pg_temp.id('t3'), (select start_pin from pin3)) ->> 'error', 'pin_locked', 'even the right PIN is refused after that');
reset role;
select is(pg_temp.flags('pin_locked', '03'), 1, 'a locked PIN is flagged');

-- ---------------------------------------------------------------- fraud signals
set local role authenticated;
select pg_temp.act('03');
select is(set_trip_status(pg_temp.id('t3'), 'cancelled'), true, 'rider 1 cancels (1)');
insert into ids values ('self', pg_temp.trip());
select is(accept_trip(pg_temp.id('self')), false, 'a rider cannot accept their own booking');
reset role;
select is(pg_temp.flags('self_booking', '03'), 1, 'and the attempt is flagged');
set local role authenticated;
select pg_temp.act('03');
select is(set_trip_status(pg_temp.id('self'), 'cancelled'), true, 'their own request is cancelled');
select pg_temp.act('02');
insert into ids values ('same', pg_temp.trip(null, '+237 690 009 003'));
select pg_temp.act('03');
select is(accept_trip(pg_temp.id('same')), true, 'a trip for the rider''s own phone number is accepted');
reset role;
select is(pg_temp.flags('same_phone', '03'), 1, 'but flagged');
set local role authenticated;
select pg_temp.act('03');
select is(set_trip_status(pg_temp.id('same'), 'cancelled'), true, 'rider 1 cancels (2)');
select pg_temp.act('08');
insert into ids values ('t4', pg_temp.trip());
select pg_temp.act('03');
select is(accept_trip(pg_temp.id('t4')), true, 'rider 1 accepts again');
select is(set_trip_status(pg_temp.id('t4'), 'cancelled'), true, 'rider 1 cancels (3)');
reset role;
select is(pg_temp.flags('repeated_cancellations', '03'), 1, 'three cancellations after accepting in a day are flagged');
select is((select is_blocked from profiles where user_id = '00000000-0000-4000-a000-000000009003'), false, 'flags never block anyone');

-- Impossible speed: Bertoua to Douala (about 400 km) in 10 seconds.
update providers set last_seen_at = now() - interval '10 seconds' where id = '00000000-0000-4000-a000-000000009103';
set local role authenticated;
select pg_temp.act('03');
select is(set_online(true, 4.0511, 9.7679), true, 'the position is stored');
reset role;
select is(pg_temp.flags('impossible_speed', '03'), 1, 'and flagged as an impossible speed');
update providers set lat = 4.5776, lng = 13.6848 where id = '00000000-0000-4000-a000-000000009103';

-- ---------------------------------------------------------------- the search widens, then expires
select is(dispatch_radius_at('moto', now()), 8000, 'moto requests first reach riders within 8 km');
select is(dispatch_radius_at('moto', now() - interval '60 seconds'), 12000, '12 km after 45 seconds');
select is(dispatch_radius_at('moto', now() - interval '100 seconds'), 16000, '16 km after 90 seconds');
insert into bookings (passenger_user, vehicle_type, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, created_at)
values ('00000000-0000-4000-a000-000000009008', 'moto', 'requested', 4.5, 13.6, 4.6, 13.7, now() - interval '5 minutes');
select ok(expire_stale_trips() >= 1, 'a request older than 2 minutes expires');
select is((select count(*)::int from bookings where status = 'requested' and created_at < now() - interval '2 minutes'), 0, 'none stays searching');

-- ---------------------------------------------------------------- suspension stops work not yet under way
set local role authenticated;
select pg_temp.act('01');
insert into ids values ('t5', pg_temp.trip());
select pg_temp.act('05');
select is(accept_trip(pg_temp.id('t5')), true, 'rider 3 accepts');
select pg_temp.act('06', 'aal2');
select is(admin_decide('00000000-0000-4000-a000-000000009105', 'suspend', 'test'), true, 'an admin suspends rider 3');
reset role;
select is((select status::text from bookings where id = pg_temp.id('t5')), 'cancelled', 'their accepted trip is cancelled');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000009001' and kind = 'booking_cancelled_provider'), 1,
  'and the passenger is told');
set local role authenticated;
select pg_temp.act('05');
select is(accept_trip(pg_temp.id('t5')), false, 'a suspended rider cannot accept');
reset role;
update providers set verification_status = 'approved', is_online = true where id = '00000000-0000-4000-a000-000000009105';
set local role authenticated;
select pg_temp.act('08');
insert into ids values ('t6', pg_temp.trip());
select pg_temp.act('05');
select is(accept_trip(pg_temp.id('t6')), true, 'rider 3, approved again, accepts');
select is(start_trip(pg_temp.id('t6')) ->> 'ok', 'true', 'and starts');
select pg_temp.act('06', 'aal2');
select is(admin_decide('00000000-0000-4000-a000-000000009105', 'suspend', 'test 2'), true, 'suspended during the trip');
select pg_temp.act('05');
select is(set_trip_status(pg_temp.id('t6'), 'completed'), true, 'the trip under way can still be finished (passenger on board)');

-- ---------------------------------------------------------------- rentals
select pg_temp.act('01');
insert into ids values ('r1', (create_rental_request('00000000-0000-4000-a000-000000009201', 'C1', '+237690009001', current_date + 10, current_date + 12, false,
                                                     '22222222-2222-4222-8222-222222222222') ->> 'id')::uuid);
select is((create_rental_request('00000000-0000-4000-a000-000000009201', 'C1', '+237690009001', current_date + 10, current_date + 12, false,
                                 '22222222-2222-4222-8222-222222222222') ->> 'id')::uuid, pg_temp.id('r1'), 'a rental retry returns the same request');
select ok(not (create_rental_request('00000000-0000-4000-a000-000000009201', 'C1', '+237690009001', current_date + 10, current_date + 12, false,
                                     '22222222-2222-4222-8222-222222222222') ? 'client_key'), 'the key is not echoed back');
select pg_temp.act('02');
insert into ids values ('r2', (create_rental_request('00000000-0000-4000-a000-000000009201', 'C2', '+237690009002', current_date + 11, current_date + 11, false) ->> 'id')::uuid);
select pg_temp.act('07');
select is(respond_rental(pg_temp.id('r1'), true), true, 'the business confirms the first request');
select throws_ok($$ select respond_rental((select id from ids where name = 'r2'), true) $$, 'P0001', 'vehicle unavailable on these dates',
  'an overlapping request cannot be confirmed');
reset role;
select throws_ok($$ update rental_requests set status = 'confirmed' where id = (select id from ids where name = 'r2') $$, '23P01', null,
  'the database refuses two confirmed rentals on the same days');
select is((select count(*)::int from rental_requests where vehicle_id = '00000000-0000-4000-a000-000000009201'), 2, 'two requests, one confirmed');

-- ---------------------------------------------------------------- parcels: one per key, code never shown to the courier
create temp table parcel_in as select '{"sender_name":"S","sender_phone":"+237690009001","receiver_name":"R","receiver_phone":"+237690009099",
  "pickup":{"lat":4.5776,"lng":13.6848},"dropoff":{"lat":4.5895,"lng":13.6963},"client_key":"33333333-3333-4333-8333-333333333333"}'::jsonb as x;
grant select on parcel_in to authenticated;
set local role authenticated;
select pg_temp.act('01');
insert into ids values ('p1', (create_parcel((select x from parcel_in)) ->> 'id')::uuid);
select is((create_parcel((select x from parcel_in)) ->> 'id')::uuid, pg_temp.id('p1'), 'a parcel retry returns the same parcel');
select is((select count(*)::int from jsonb_array_elements(my_parcels())), 1, 'only one parcel exists');
select pg_temp.act('04');
select is(accept_parcel(pg_temp.id('p1')), true, 'a courier accepts the parcel');
select ok((get_parcel(pg_temp.id('p1')) ->> 'otp') is null and not (get_parcel(pg_temp.id('p1')) ? 'client_key'), 'the courier never sees the delivery code');
select ok(not exists (select 1 from jsonb_array_elements(provider_parcels()) e where e ->> 'otp' is not null), 'not in their list either');
select is(pickup_parcel(pg_temp.id('p1')), true, 'picked up');
select is((select count(*)::int from generate_series(1, 7) g where deliver_parcel(pg_temp.id('p1'), '0') ), 0, 'wrong codes never deliver');
reset role;
select is((select otp_attempts from parcels where id = pg_temp.id('p1')), 5, 'attempts stop at 5');
create temp table otp as select otp from parcels where id = (select id from ids where name = 'p1');
grant select on otp to authenticated;
set local role authenticated;
select pg_temp.act('04');
select is(deliver_parcel(pg_temp.id('p1'), (select otp from otp)), false, 'after 5 wrong codes even the right one is refused');
select pg_temp.act('01');
select ok(renew_parcel_code(pg_temp.id('p1')) ->> 'otp' ~ '^[0-9]{4}$', 'the sender makes a new code');
reset role;
drop table otp;
create temp table otp as select otp from parcels where id = (select id from ids where name = 'p1');
grant select on otp to authenticated;

-- ---------------------------------------------------------------- ledger (10 % for this test; 0 % in production)
set local role authenticated;
select pg_temp.act('01');
select throws_ok($$ select admin_set_finance(10, 1000) $$, '42501', null, 'a customer cannot change the commission');
select pg_temp.act('06', 'aal2');
select is(admin_set_finance(10, 1000), true, 'an admin sets 10 % and a 1,000 XAF limit');
select pg_temp.act('04');
select is(deliver_parcel(pg_temp.id('p1'), (select otp from otp)), true, 'the new code delivers');
reset role;
select is((select rider_balance('00000000-0000-4000-a000-000000009104')), (select round(fare_xaf * 0.10)::bigint from parcels where id = pg_temp.id('p1')),
  'the courier owes 10 % of the parcel fare');
select is((select count(*)::int from ledger_entries where ref_id = pg_temp.id('p1')), 2, 'two entries');
set local role authenticated;
select pg_temp.act('04');
select is(deliver_parcel(pg_temp.id('p1'), (select otp from otp)), false, 'delivering twice does nothing');
select ok((my_statement() ->> 'balance_xaf')::int > 0 and jsonb_array_length(my_statement() -> 'entries') = 1, 'the rider sees their balance and statement');
select pg_temp.act('02');
select is(my_statement(), null, 'a customer has no statement');
select throws_ok($$ select finance_adjust('00000000-0000-4000-a000-000000009104', 100, 'payment', 'cash at office') $$, '42501', null,
  'only an admin records a payment');
select pg_temp.act('06', 'aal2');
select throws_ok($$ select finance_adjust('00000000-0000-4000-a000-000000009104', 100, 'payment', '') $$, '22023', 'a reason is required',
  'with a reason');
select throws_ok($$ select finance_adjust('00000000-0000-4000-a000-000000009104', -100, 'payment', 'cash at office') $$, '22023', null,
  'a payment received is positive');
select ok((finance_adjust('00000000-0000-4000-a000-000000009104', 5000, 'correction', 'test debt over limit') ->> 'balance_xaf')::int > 1000,
  'a correction is posted and returns the new balance (now over the limit)');
reset role;
select is((select count(*)::int from audit_log where action in ('finance_correction', 'finance_settings')), 2, 'both finance actions are audited');
set local role authenticated;
select pg_temp.act('02');
insert into ids values ('t7', pg_temp.trip());
select pg_temp.act('04');
select is(accept_trip(pg_temp.id('t7')), false, 'over the debt limit, a rider cannot accept');
select is(incoming_requests(), '[]'::jsonb, 'and receives no requests');
select ok((my_statement() ->> 'blocked')::boolean, 'their statement says why');
select pg_temp.act('06', 'aal2');
select ok((finance_adjust('00000000-0000-4000-a000-000000009104', 6000, 'payment', 'cash paid at the office') ->> 'balance_xaf')::int <= 0, 'the rider pays');
select pg_temp.act('04');
select is(accept_trip(pg_temp.id('t7')), true, 'and can work again');
select is(start_trip(pg_temp.id('t7')) ->> 'ok', 'true', 'starts');
select is(set_trip_status(pg_temp.id('t7'), 'completed'), true, 'completes');
select is(set_trip_status(pg_temp.id('t7'), 'completed'), false, 'a double tap on complete does nothing');
reset role;
select is((select count(*)::int from ledger_entries where ref_id = pg_temp.id('t7')), 2, 'one commission for the trip');
select is((select sum(amount_xaf)::int from ledger_entries where ref_id = pg_temp.id('t7') and account = 'rider'),
          (select round(fare_final_xaf * 0.10)::int from bookings where id = pg_temp.id('t7')), 'exactly 10 % of the final fare');
select is(finance_reconcile(), jsonb_build_object('entries', (select count(*) from ledger_entries), 'total_xaf', 0, 'unbalanced_tx', 0),
  'the ledger sums to zero, every transaction balanced');
select lives_ok($$ select finance_reconcile_daily() $$, 'the daily check runs');
select is((select ok from finance_checks order by id desc limit 1), true, 'and records a clean result');
select throws_ok($$ update ledger_entries set amount_xaf = 1 $$, '42501', null, 'ledger entries cannot be changed');
select throws_ok($$ delete from ledger_entries $$, '42501', null, 'or deleted');
set constraints ledger_balanced immediate;
select throws_ok($$ insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind) values (gen_random_uuid(), 'rider', '00000000-0000-4000-a000-000000009104', 10, 'correction') $$,
  '23514', null, 'an unbalanced transaction is refused');
set constraints ledger_balanced deferred;

-- ---------------------------------------------------------------- admin review of flags
set local role authenticated;
select pg_temp.act('02');
select throws_ok($$ select admin_fraud_flags() $$, '42501', null, 'customers cannot read flags');
select pg_temp.act('06', 'aal1');
select throws_ok($$ select admin_fraud_flags() $$, '42501', null, 'nor an admin without the code step');
select pg_temp.act('06', 'aal2');
select ok(jsonb_array_length(admin_fraud_flags()) >= 6, 'an admin sees the open flags');
select throws_ok($$ select admin_review_flag((select (admin_fraud_flags() -> 0 ->> 'id')::uuid), 'dismissed', '') $$, '22023', 'a note is required',
  'dismissing needs a note');
select is(admin_review_flag((admin_fraud_flags() -> 0 ->> 'id')::uuid, 'dismissed', 'GPS glitch'), true, 'an admin dismisses a flag with a note');
reset role;
select is((select count(*)::int from audit_log where action = 'flag_dismissed'), 1, 'audited');

select * from finish();
rollback;
