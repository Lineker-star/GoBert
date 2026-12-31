-- Phase 5: accounts and sessions, called straight against the database with the public key.
--   item 8:  only the holder of a guest session can move that guest's trips to an account
--   item 10: choosing "rider" (?role=rider) when signing up grants nothing
--   item 6:  a suspended (blocked) account loses access at once, with the same session
-- Runs in the Test Lab with `supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 guest G1, 02 guest G2, 03 new account A, 04 account B, 05 new "rider" R, 06 account to block.
create temp table who (name text primary key, uid uuid, claims jsonb);
insert into who (name, uid) values
  ('g1', '00000000-0000-4000-a000-000000005001'), ('g2', '00000000-0000-4000-a000-000000005002'),
  ('a',  '00000000-0000-4000-a000-000000005003'), ('b',  '00000000-0000-4000-a000-000000005004'),
  ('r',  '00000000-0000-4000-a000-000000005005'), ('x',  '00000000-0000-4000-a000-000000005006');
update who set claims = jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', 'aal1', 'is_anonymous', name in ('g1', 'g2'));
grant select on who to authenticated;

insert into auth.users (instance_id, id, aud, role, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000'::uuid, uid, 'authenticated', 'authenticated',
       case when name not in ('g1', 'g2') then '2376900050' || right(uid::text, 2) end, name in ('g1', 'g2'), now(), now()
  from who;
insert into profiles (user_id, role, full_name, phone)
select uid, 'passenger', 'Test ' || name, '+2376900050' || right(uid::text, 2) from who where name in ('b', 'x');

-- One trip per guest.
insert into bookings (id, passenger_user, passenger_name, passenger_phone, vehicle_type, status,
                      pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, fare_estimate_xaf, distance_m, payment_method, city) values
  ('00000000-0000-4000-a000-000000005201', '00000000-0000-4000-a000-000000005001', 'G1', '+237690005001', 'moto', 'requested', 4.578, 13.685, 4.568, 13.695, 1000, 1500, 'cash', 'Bertoua'),
  ('00000000-0000-4000-a000-000000005202', '00000000-0000-4000-a000-000000005002', 'G2', '+237690005002', 'moto', 'requested', 4.578, 13.685, 4.568, 13.695, 1000, 1500, 'cash', 'Bertoua');

create function pg_temp.act(p text) returns void language sql as $$
  select set_config('request.jwt.claims', (select claims::text from who where name = p), true);
$$;
create temp table codes (name text primary key, code text);
grant all on codes to authenticated;

set local role authenticated;

-- ------------------------------------------------------------------ item 8: guest -> account
select pg_temp.act('g1');
insert into codes values ('g1', create_guest_transfer());
select isnt((select code from codes where name = 'g1'), null, 'a guest gets a one-time transfer code');
select ok((select length(code) = 32 from codes where name = 'g1'), 'the code is 128 random bits');
select pg_temp.act('g2');
insert into codes values ('g2', create_guest_transfer());

select pg_temp.act('b');
select is(create_guest_transfer(), null, 'a registered account cannot make a transfer code');
select is(redeem_guest_transfer('00000000000000000000000000000000'), 0, 'a made-up code moves nothing');
select is(redeem_guest_transfer(null), 0, 'no code moves nothing');

select pg_temp.act('g2');
select throws_ok($$ select redeem_guest_transfer((select code from codes where name = 'g1')) $$, '28000', null,
  'a guest cannot redeem another guest''s code');

select pg_temp.act('a');
select is(redeem_guest_transfer((select code from codes where name = 'g1')), 1, 'the account redeems the code of the guest it came from');
select pg_temp.act('b');
select is(redeem_guest_transfer((select code from codes where name = 'g1')), 0, 'a code works only once');

reset role;
select is((select passenger_user::text from bookings where id = '00000000-0000-4000-a000-000000005201'),
          '00000000-0000-4000-a000-000000005003', 'guest 1''s trip now belongs to account A');
select is((select passenger_user::text from bookings where id = '00000000-0000-4000-a000-000000005202'),
          '00000000-0000-4000-a000-000000005002', 'guest 2''s trip was not touched');

-- An expired code moves nothing.
update guest_transfers set expires_at = now() - interval '1 second';
set local role authenticated;
select pg_temp.act('b');
select is(redeem_guest_transfer((select code from codes where name = 'g2')), 0, 'an expired code moves nothing');
reset role;
select is((select passenger_user::text from bookings where id = '00000000-0000-4000-a000-000000005202'),
          '00000000-0000-4000-a000-000000005002', 'guest 2''s trip stays with guest 2');
set local role authenticated;

-- ------------------------------------------------------------------ item 10: "rider" grants nothing
select pg_temp.act('r');
select throws_ok($$ select register_profile('admin', 'Mallory', null, 'Bertoua', 'fr') $$, 'P0001', 'invalid account type',
  'nobody can sign up as admin');
select throws_ok($$ select register_profile('provider', 'Mallory', null, 'Bertoua', 'fr') $$, 'P0001', 'invalid account type',
  'the raw role name is refused too');
select lives_ok($$ select register_profile('rider', 'Test Rider', null, 'Bertoua', 'fr') $$, 'signing up as a rider works');
reset role;
select is((select role::text from profiles where user_id = '00000000-0000-4000-a000-000000005005'), 'provider', 'the profile is a provider profile');
select is((select count(*)::int from providers where owner_user_id = '00000000-0000-4000-a000-000000005005'), 0,
  'but no rider listing exists until an application is approved');
set local role authenticated;
select pg_temp.act('r');
select is(my_provider_id(), null, 'the new rider owns no listing');
select is(is_admin(), false, 'and is not an admin');
select is(set_online(true, 4.578, 13.685), false, 'cannot go online');
select is(accept_trip('00000000-0000-4000-a000-000000005202'), false, 'cannot accept a trip');
select lives_ok($$ select register_profile('customer', 'Test Rider', null, 'Bertoua', 'fr') $$,
  'a second sign-up call only updates the name and city ...');
reset role;
select is((select role::text from profiles where user_id = '00000000-0000-4000-a000-000000005005'), 'provider',
  '... but the account type never changes afterwards');
set local role authenticated;

-- ------------------------------------------------------------------ item 6: suspension is immediate
select pg_temp.act('x');
select is(is_registered(), true, 'before suspension the account is registered');
reset role;
update profiles set is_blocked = true where user_id = '00000000-0000-4000-a000-000000005006';
set local role authenticated;
select pg_temp.act('x');  -- same token, nothing refreshed
select is(is_registered(), false, 'the same session is no longer registered once blocked');
select throws_ok($$ select register_profile('customer', 'Test X', null, 'Bertoua', 'fr') $$, '42501', null,
  'a blocked account cannot call account functions');
select is((select count(*)::int from profiles), 1, 'a blocked account still reads its own profile (the app shows "account blocked")');
select throws_ok($$ select create_guest_transfer() $$, '42501', null, 'nor any other function that needs a signed-in user');
reset role;

select * from finish();
rollback;
