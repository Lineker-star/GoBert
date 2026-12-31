-- Phase 5, item 9 (L11): a customer can add a rider or business side, verified separately.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 customer, 02 customer, 03 rider already, 04 guest, 05 admin, 06 blocked customer
insert into auth.users (instance_id, id, aud, role, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000080' || x)::uuid, 'authenticated', 'authenticated',
       '23769000800' || right(x, 1), x = '04', now(), now()
  from unnest(array['01', '02', '03', '04', '05', '06']) x;
insert into profiles (user_id, role, provider_kind, full_name, phone, is_blocked)
select id, case right(id::text, 2) when '03' then 'provider' when '05' then 'admin' else 'passenger' end::user_role,
       case when right(id::text, 2) = '03' then 'rider' end::provider_kind, 'Test ' || right(id::text, 2), '+' || phone, right(id::text, 2) = '06'
  from auth.users where id::text like '00000000-0000-4000-a000-0000000080%' and right(id::text, 2) <> '04';
-- A rider listing an admin prepared for customer 02's number.
insert into providers (id, kind, display_name, verification_status, phone, claim_phone, city_name)
values ('00000000-0000-4000-a000-000000008102', 'rider', 'Prepared', 'approved', '+237690008002', '+237690008002', 'Bertoua');

create function pg_temp.act(x text, anon boolean default false) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000080' || x, 'role', 'authenticated',
                    'aal', 'aal1', 'is_anonymous', anon)::text, true);
$$;

select ok(not has_function_privilege('anon', 'add_provider_role(text)', 'execute'), 'visitors cannot add a role');

set local role authenticated;
select pg_temp.act('01');
select throws_ok($$ select add_provider_role('admin') $$, 'P0001', 'invalid account type', 'nobody can add the admin role');
select throws_ok($$ select add_provider_role('provider') $$, 'P0001', 'invalid account type', 'or the raw provider role');
select is(add_provider_role('rider') ->> 'role', 'rider', 'a customer adds a rider side');
reset role;
select is((select role::text || '/' || provider_kind::text from profiles where user_id = '00000000-0000-4000-a000-000000008001'),
  'provider/rider', 'the account is now a rider account');
set local role authenticated;
select pg_temp.act('01');
select is(my_provider_id(), null, 'with no listing until an application is approved');
select is(set_online(true, 4.578, 13.685), false, 'so it cannot go online');
select lives_ok($$ select my_trips() $$, 'customer features still work');
select throws_ok($$ select add_provider_role('business') $$, '42501', null, 'a second side cannot be added');

select pg_temp.act('02');
select is(add_provider_role('rider') ->> 'role', 'rider', 'customer 02 adds a rider side');
select is(my_provider_id(), '00000000-0000-4000-a000-000000008102'::uuid, 'and claims the listing an admin prepared for that number');

select pg_temp.act('03');
select throws_ok($$ select add_provider_role('business') $$, '42501', null, 'a rider account cannot add another side');
select pg_temp.act('04', true);
select throws_ok($$ select add_provider_role('rider') $$, '28000', null, 'a guest cannot add a role');
select pg_temp.act('05');
select throws_ok($$ select add_provider_role('rider') $$, '42501', null, 'an admin account is not turned into a rider');
select pg_temp.act('06');
select throws_ok($$ select add_provider_role('rider') $$, '42501', null, 'a blocked account cannot add a role');
reset role;

select is((select count(*)::int from audit_log where action = 'add_role'), 2, 'each added side is in the audit log');

select * from finish();
rollback;
