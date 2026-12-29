-- "Notify me when a rider is online" (migration 0016, finding L7).
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- A customer, a second customer, and an approved moto rider (offline) in Bertoua.
insert into auth.users (instance_id, id, aud, role, is_anonymous, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-0000000000c1', 'authenticated', 'authenticated', false, now(), now()),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-0000000000c2', 'authenticated', 'authenticated', true,  now(), now()),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-0000000000c3', 'authenticated', 'authenticated', false, now(), now());
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, vehicle, is_online, lat, lng)
values ('00000000-0000-4000-a000-0000000000d1', '00000000-0000-4000-a000-0000000000c3', 'rider', 'Alert Test Rider', 'approved',
        '+237690000099', 'Bertoua', '{"type":"moto"}', false, 4.5785, 13.6846);

-- Visitors without a session cannot leave an alert.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select request_rider_alert(4.5790, 13.6850, 'moto') $$, '42501', null, 'visitors cannot leave an alert');
reset role;

-- Customer 1 (registered) and customer 2 (guest session) each leave an alert near the rider.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-a000-0000000000c1"}', true);
select is((request_rider_alert(4.5790, 13.6850, 'moto') ->> 'available')::boolean, false, 'no rider online: the alert is stored');
select is((request_rider_alert(4.5791, 13.6851, 'moto') ->> 'available')::boolean, false, 'asking again replaces the alert');
select is((select count(*) from rider_alerts)::int, 1, 'a customer sees only their own single alert');
select throws_ok($$ insert into rider_alerts (user_id, vehicle_type, lat, lng) values ('00000000-0000-4000-a000-0000000000c1', 'moto', 4.5, 13.6) $$,
  '42501', null, 'alerts cannot be written directly');
select throws_ok($$ select request_rider_alert(48.85, 2.35, 'moto') $$, 'P0001', null, 'outside the service area is refused');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-a000-0000000000c2","is_anonymous":true}', true);
select is((request_rider_alert(4.5780, 13.6840, 'taxi') ->> 'available')::boolean, false, 'a guest can leave an alert (taxi)');
reset role;

-- The moto rider goes online (as set_online does).
update providers set is_online = true, last_seen_at = now() where id = '00000000-0000-4000-a000-0000000000d1';

select is((select count(*) from notifications where user_id = '00000000-0000-4000-a000-0000000000c1' and kind = 'rider_available')::int, 1,
  'the waiting moto customer is notified');
select is((select params ->> 'vehicle' from notifications where user_id = '00000000-0000-4000-a000-0000000000c1' and kind = 'rider_available'),
  'moto', 'the notification names the vehicle');
select is((select count(*) from rider_alerts where user_id = '00000000-0000-4000-a000-0000000000c1')::int, 0, 'a used alert is removed');
select is((select count(*) from notifications where user_id = '00000000-0000-4000-a000-0000000000c2' and kind = 'rider_available')::int, 0,
  'the taxi customer is not notified by a moto rider');

-- With a rider online, asking again says "available" and stores nothing.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-a000-0000000000c1"}', true);
select is((request_rider_alert(4.5790, 13.6850, 'moto') ->> 'available')::boolean, true, 'a rider is already available: nothing stored');
reset role;

-- A guest must leave a phone number a rider can call; a registered customer need not.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-a000-0000000000c2","is_anonymous":true}', true);
select throws_ok($$ select create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id',
                    '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}', p_passenger_phone => '12') $$,
  'P0001', 'a phone number is required', 'a guest without a reachable phone cannot request a trip');
select ok(create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id',
            '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}', p_passenger_phone => '+237 690 00 00 01') ->> 'id' is not null,
  'a guest with a phone number can request a trip');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-a000-0000000000c1"}', true);
select ok(create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id',
            '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}') ->> 'id' is not null,
  'a registered customer is not asked for a phone here');
reset role;

select * from finish();
rollback;
