-- Phase 8, item 7 (first part) and item 4 (migration 0026): live figures, price versions with a
-- start date, history and undo, feature flags (banner and paused services) and the retention
-- rule for ID documents. Who may call each admin function is in admin_roles.test.sql.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 super · 04 finance · 06 customer · 07 rider (rejected long ago) · 08 rider (pending)
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000086' || x)::uuid, 'authenticated', 'authenticated',
       'tools' || x || '@example.test', now(), false, now(), now()
  from unnest(array['01', '04', '06', '07', '08', '09']) x;
insert into profiles (user_id, role, provider_kind, full_name)
select id,
       case when right(id::text, 2) in ('01', '04') then 'admin' when right(id::text, 2) in ('07', '08', '09') then 'provider' else 'passenger' end::user_role,
       case when right(id::text, 2) in ('07', '08', '09') then 'rider' end::provider_kind,
       'Tools ' || right(id::text, 2)
  from auth.users where id::text like '00000000-0000-4000-a000-0000000086%';
insert into admin_roles (user_id, role) values
  ('00000000-0000-4000-a000-000000008601', 'super_admin'), ('00000000-0000-4000-a000-000000008604', 'finance');

create function pg_temp.act(x text, code_min int default 1) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000086' || x, 'role', 'authenticated',
           'aal', 'aal2', 'is_anonymous', false,
           'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - code_min * 60)))::text, true);
$$;
create function pg_temp.try(q text) returns text language plpgsql as $$
declare s text; h text;
begin
  execute q;
  return 'ok';
exception when others then
  get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint;
  return s || ':' || coalesce(h, '');
end $$;
grant execute on function pg_temp.try(text) to authenticated, anon;

-- ---------------------------------------------------------------- live figures
set local role authenticated;
select pg_temp.act('04');
select ok(admin_live() ?& array['online_riders', 'open_requests', 'unanswered_rate_24h', 'avg_wait_s_24h', 'revenue_today_xaf',
                                'pending_verifications', 'open_flags', 'pending_approvals'],
          'finance sees the live figures (riders online, open requests, unanswered rate, wait, revenue, pending files)');
reset role;

-- ---------------------------------------------------------------- prices
-- The migration turned the rules present at that time into versions (in the lab the seed adds rules
-- later). A type without any version keeps using the old table, then the defaults.
insert into pricing_rules (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier, updated_at)
select 'truck', 1234, 300, 50, 2000, 1, now() + interval '1 minute'
 where not exists (select 1 from pricing_versions where vehicle_type = 'truck');
select is((fare_rule('truck') ->> 'base_fare')::int,
          coalesce((select base_fare from pricing_versions where vehicle_type = 'truck' and cancelled_at is null and effective_from <= now()
                     order by effective_from desc, created_at desc limit 1), 1234),
          'a type without a version keeps the old price (no change for customers when the migration runs)');
-- The price in force, as the console reads it (fare_rule itself is closed to signed-in users).
create function pg_temp.cur(k text) returns numeric language sql as
  'select (x -> ''current'' ->> k)::numeric from jsonb_array_elements(public.admin_pricing()) x where x ->> ''vehicle_type'' = ''moto''';
grant execute on function pg_temp.cur(text) to authenticated;
set local role authenticated;
select pg_temp.act('01');
select is(pg_temp.try($$ select admin_schedule_pricing('moto', 300, 100, 25, 500, 1, now() - interval '1 day') $$), '22023:start_date',
          'a change cannot start in the past');
select is(pg_temp.try($$ select admin_schedule_pricing('moto', 300, 100, 25, 500, 1, now() + interval '200 days') $$), '22023:start_date',
          'nor more than 180 days ahead');
select is(pg_temp.try($$ select admin_schedule_pricing('moto', -1, 100, 25, 500, 1) $$), '22023:', 'negative prices are refused');
reset role;
create temp table v (name text primary key, id uuid);
grant select, insert on v to authenticated;
set local role authenticated;
select pg_temp.act('01');
insert into v values ('a', admin_schedule_pricing('moto', 310, 101, 26, 510, 1.2, null, 'lab A'));
select is(pg_temp.cur('base_fare')::int, 310, 'a change that starts now is used for fares at once');
insert into v values ('b', admin_schedule_pricing('moto', 320, 102, 27, 520, 1.3, now() + interval '2 days', 'lab B'));
select is(pg_temp.cur('base_fare')::int, 310, 'a scheduled change is not used before its start date');
select is(jsonb_array_length((select x -> 'versions' from jsonb_array_elements(admin_pricing()) x where x ->> 'vehicle_type' = 'moto')) >= 2,
          true, 'the history lists the versions');
select is(admin_undo_pricing((select id from v where name = 'b'), 'lab cancel') ->> 'status', 'cancelled', 'a scheduled change can be cancelled');
reset role;
select is((select cancelled_at is not null from pricing_versions where id = (select id from v where name = 'b')), true,
          'the cancelled change stays in the history');
set local role authenticated;
select pg_temp.act('01');
insert into v values ('c', admin_schedule_pricing('moto', 330, 103, 28, 530, 1.4, null, 'lab C'));
select is(pg_temp.cur('base_fare')::int, 330, 'the newest change is in force');
select is(pg_temp.try(format('select admin_undo_pricing(%L, %L)', (select id from v where name = 'a'), 'lab')), '22023:not_current',
          'an older version cannot be undone (only the one in force or a scheduled one)');
select is(pg_temp.try(format('select admin_undo_pricing(%L, %L)', (select id from v where name = 'c'), '')), '22023:',
          'undo needs a reason');
select is(admin_undo_pricing((select id from v where name = 'c'), 'lab undo') ->> 'status', 'undone', 'the change in force can be undone');
select is(pg_temp.cur('base_fare')::int, 310, 'undo brings back the previous price');
select is(pg_temp.cur('night_multiplier'), 1.2, 'all of it, night rate included');
reset role;
select is((select count(*)::int from pricing_versions where id in (select id from v)), 3, 'nothing was deleted');
set local role authenticated;
select pg_temp.act('01', 30);
select is(pg_temp.try($$ select admin_schedule_pricing('moto', 300, 100, 25, 500, 1) $$), '42501:reauth_required',
          'a price change needs a fresh authenticator code');
reset role;
select is((select count(*)::int from audit_log where action in ('pricing_schedule', 'pricing_cancel', 'pricing_undo')
             and actor = '00000000-0000-4000-a000-000000008601'), 5, 'every price change, cancel and undo is in the audit log (3 changes, 1 cancel, 1 undo)');
select is((select after ->> 'base_fare' from audit_log where action = 'pricing_undo' order by created_at desc limit 1), '310',
          'with the price before and after');
select ok(not has_table_privilege('authenticated', 'pricing_versions', 'select')
          and not has_table_privilege('authenticated', 'pricing_versions', 'insert'), 'nobody reads or writes the versions table directly');

-- ---------------------------------------------------------------- flags
set local role anon;
select is((public_flags() -> 'maintenance' ->> 'enabled')::boolean, false, 'visitors read the flags (banner off)');
select is((public_flags() ->> 'rides')::boolean, true, 'rides are on');
reset role;
set local role authenticated;
select pg_temp.act('01');
select is(pg_temp.try($$ select admin_set_flag('maintenance', true, '{"message_fr": ""}', 'lab') $$), '22023:message',
          'the banner needs a French message');
select is(pg_temp.try($$ select admin_set_flag('payments', true, null, 'lab') $$), '22023:', 'only known flags');
select is(pg_temp.try($$ select admin_set_flag('rides', false, null, '') $$), '22023:', 'a change needs a reason');
select ok(admin_set_flag('maintenance', true, '{"message_fr": "Maintenance ce soir 22 h", "message_en": "Maintenance tonight 10 pm"}', 'lab'),
          'the super admin turns the banner on');
select is(public_flags() -> 'maintenance' ->> 'message_en', 'Maintenance tonight 10 pm', 'everyone sees the message');
select ok(admin_set_flag('rides', false, null, 'lab pause'), 'the super admin pauses rides');
reset role;
select throws_ok($$ insert into bookings (vehicle_type, status) values ('moto', 'requested') $$, 'P0001', null,
                 'a paused service refuses new requests in the database');
select is(pg_temp.try($$ insert into bookings (vehicle_type, status) values ('moto', 'requested') $$), 'P0001:service_paused',
          'with a message the app can show');
set local role authenticated;
select pg_temp.act('01');
select ok(admin_set_flag('rides', true, null, 'lab resume'), 'and starts them again');
reset role;
select lives_ok($$ insert into bookings (vehicle_type, status) values ('moto', 'requested') $$, 'new requests are accepted again');
select is((select count(*)::int from audit_log where action = 'flag' and actor = '00000000-0000-4000-a000-000000008601'), 3,
          'every flag change is in the audit log');
select ok(not has_table_privilege('authenticated', 'app_flags', 'update'), 'nobody writes the flags table directly');

-- ---------------------------------------------------------------- retention of ID documents
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, services, reviewed_at, updated_at)
values ('00000000-0000-4000-a000-000000008707', '00000000-0000-4000-a000-000000008607', 'rider', 'Old rejected', 'rejected',
        '+237690008707', 'Bertoua', array['moto'], now() - interval '200 days', now() - interval '200 days'),
       ('00000000-0000-4000-a000-000000008708', '00000000-0000-4000-a000-000000008608', 'rider', 'Pending', 'pending',
        '+237690008708', 'Bertoua', array['moto'], null, now() - interval '400 days'),
       ('00000000-0000-4000-a000-000000008709', '00000000-0000-4000-a000-000000008609', 'rider', 'Recent rejected', 'rejected',
        '+237690008709', 'Bertoua', array['moto'], now() - interval '20 days', now() - interval '20 days');
insert into provider_documents (id, provider_id, doc_type, storage_path) values
  ('00000000-0000-4000-a000-000000008801', '00000000-0000-4000-a000-000000008707', 'id_front', '00000000-0000-4000-a000-000000008607/id_front-1.jpg'),
  ('00000000-0000-4000-a000-000000008802', '00000000-0000-4000-a000-000000008708', 'id_front', '00000000-0000-4000-a000-000000008608/id_front-1.jpg'),
  ('00000000-0000-4000-a000-000000008803', '00000000-0000-4000-a000-000000008709', 'id_front', '00000000-0000-4000-a000-000000008609/id_front-2.jpg');
create temp table tok as select encode(value, 'hex') t from private.app_secrets where name = 'doc_retention';

select throws_ok($$ select * from doc_retention_due(repeat('0', 64)) $$, '42501', null, 'the retention list needs the retention token');
select set_eq($$ select doc_id from doc_retention_due((select t from tok)) where doc_id::text like '00000000-0000-4000-a000-0000000088%' $$,
              $$ values ('00000000-0000-4000-a000-000000008801'::uuid) $$,
              'only files of applications rejected more than 180 days ago are due (pending and recent ones are kept)');
select is(doc_retention_done((select t from tok), array['00000000-0000-4000-a000-000000008801', '00000000-0000-4000-a000-000000008802']::uuid[]), 1,
          'a file that is not due is never marked, even when asked');
select is((select storage_path is null and purged_at is not null from provider_documents where id = '00000000-0000-4000-a000-000000008801'), true,
          'the deleted file is marked and its path forgotten');
select is((select storage_path from provider_documents where id = '00000000-0000-4000-a000-000000008802'),
          '00000000-0000-4000-a000-000000008608/id_front-1.jpg', 'the pending applicant''s file is kept');
select is((select count(*)::int from audit_log where action = 'doc_purged' and diff ->> 'document' = '00000000-0000-4000-a000-000000008801'), 1,
          'each deletion is in the audit log');
set local role authenticated;
select pg_temp.act('01');
select is(pg_temp.try($$ select * from doc_retention_due(repeat('0', 64)) $$), '42501:', 'signed-in users cannot call the retention functions');
select is((admin_retention() -> 'rule' ->> 'rejected_days')::int, 180, 'the console shows the rule');
reset role;

select * from finish();
rollback;
