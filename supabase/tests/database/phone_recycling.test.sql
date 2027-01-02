-- Phase 5, item 5: a reassigned phone number must not silently inherit a rider account.
-- Simulates Supabase Auth recording a sign-in (update of auth.users.last_sign_in_at).
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 rider unused 200 days, 02 rider used 10 days ago, 03 rider who stayed signed in (session
-- refreshed 2 days ago), 04 customer unused 400 days, 05 pending rider unused 300 days, 09 admin.
insert into auth.users (instance_id, id, aud, role, phone, last_sign_in_at, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000070' || x)::uuid, 'authenticated', 'authenticated',
       '23769000700' || right(x, 1), now() - (d || ' days')::interval, now() - interval '2 years', now()
  from (values ('01', 200), ('02', 10), ('03', 200), ('04', 400), ('05', 300), ('09', 1)) v(x, d);
insert into profiles (user_id, role, provider_kind, full_name, phone)
select id, case right(id::text, 2) when '04' then 'passenger' when '09' then 'admin' else 'provider' end::user_role,
       case when right(id::text, 2) in ('04', '09') then null else 'rider' end::provider_kind, 'Test ' || right(id::text, 2), '+' || phone
  from auth.users where id::text like '00000000-0000-4000-a000-0000000070%';
insert into admin_roles (user_id, role) values ('00000000-0000-4000-a000-000000007009', 'super_admin');
insert into providers (id, owner_user_id, profile_id, kind, display_name, verification_status, phone, city_name, is_online, last_seen_at)
select ('00000000-0000-4000-a000-0000000071' || x)::uuid, ('00000000-0000-4000-a000-0000000070' || x)::uuid,
       (select id from profiles where user_id = ('00000000-0000-4000-a000-0000000070' || x)::uuid),
       'rider', 'Rider ' || x, st::verification_status, '+2376900070' || x, 'Bertoua', false, now() - (d || ' days')::interval
  from (values ('01', 'approved', 200), ('02', 'approved', 10), ('03', 'approved', 200), ('05', 'pending', 300)) v(x, st, d);
insert into auth.sessions (id, user_id, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-4000-a000-000000007003', now() - interval '150 days', now() - interval '2 days');

-- Everyone signs in now (what Supabase Auth does after a correct code).
update auth.users set last_sign_in_at = now() where id::text like '00000000-0000-4000-a000-0000000070%';

select is((select verification_status::text from providers where id = '00000000-0000-4000-a000-000000007101'), 'suspended',
  'a rider unused for 200 days is held at sign-in');
select ok((select review_note like '%ID check required%' from providers where id = '00000000-0000-4000-a000-000000007101'),
  'with a reason the rider can read');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000007001' and kind = 'provider_suspended'), 1,
  'the account holder is told');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000007009' and kind = 'provider_reverify'), 1,
  'the admin is asked to check the ID again');
select is((select count(*)::int from audit_log where action = 'hold_inactive' and entity_id = '00000000-0000-4000-a000-000000007101'), 1,
  'the hold is in the audit log');

select is((select verification_status::text from providers where id = '00000000-0000-4000-a000-000000007102'), 'approved',
  'a rider who used the app 10 days ago is not held');
select is((select verification_status::text from providers where id = '00000000-0000-4000-a000-000000007103'), 'approved',
  'a rider who stayed signed in (session refreshed 2 days ago) is not held');
select is((select verification_status::text from providers where id = '00000000-0000-4000-a000-000000007105'), 'pending',
  'a pending application is left as it is');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000007004'), 0,
  'customer accounts are not affected');

-- The held rider can do nothing until an admin approves again.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000007001","role":"authenticated","aal":"aal1"}', true);
select is(set_online(true, 4.578, 13.685), false, 'the held rider cannot go online');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000007009","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":9999999999}]}', true);
select ok(admin_decide('00000000-0000-4000-a000-000000007101', 'approve'), 'an admin approves after checking the ID');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000007001","role":"authenticated","aal":"aal1"}', true);
select is(set_online(true, 4.578, 13.685), true, 'then the rider can go online again');
reset role;

-- A second sign-in right after does not hold again.
update auth.users set last_sign_in_at = now() + interval '1 second' where id = '00000000-0000-4000-a000-000000007001';
select is((select verification_status::text from providers where id = '00000000-0000-4000-a000-000000007101'), 'approved',
  'the next sign-in does not hold the rider again');

select * from finish();
rollback;
