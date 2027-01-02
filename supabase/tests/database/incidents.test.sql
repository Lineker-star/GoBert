-- Phase 8, disputes, incidents and SOS (migration 0028): who may report, the SOS alert, the
-- support file (take, note, resolve), the reporter's messages and the alarm counter.
-- Who may call each admin function is in admin_roles.test.sql.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 super · 02 support · 06 customer · 07 rider · 08 stranger
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000091' || x)::uuid, 'authenticated', 'authenticated',
       'inc' || x || '@example.test', now(), false, now(), now()
  from unnest(array['01', '02', '06', '07', '08']) x;
insert into profiles (user_id, role, provider_kind, full_name)
select id,
       case right(id::text, 2) when '01' then 'admin' when '02' then 'admin' when '07' then 'provider' else 'passenger' end::user_role,
       case when right(id::text, 2) = '07' then 'rider' end::provider_kind,
       'Inc ' || right(id::text, 2)
  from auth.users where id::text like '00000000-0000-4000-a000-0000000091%';
insert into admin_roles (user_id, role) values
  ('00000000-0000-4000-a000-000000009101', 'super_admin'), ('00000000-0000-4000-a000-000000009102', 'support');
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone) values
  ('00000000-0000-4000-a000-000000009207', '00000000-0000-4000-a000-000000009107', 'rider', 'Rider Inc', 'approved', '+237690000077');
insert into bookings (id, passenger_user, provider_id, vehicle_type, status) values
  ('00000000-0000-4000-a000-000000009301', '00000000-0000-4000-a000-000000009106', '00000000-0000-4000-a000-000000009207', 'moto', 'in_progress'),
  ('00000000-0000-4000-a000-000000009302', '00000000-0000-4000-a000-000000009106', '00000000-0000-4000-a000-000000009207', 'moto', 'completed');

create function pg_temp.act(x text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000091' || x, 'role', 'authenticated',
           'aal', 'aal2', 'is_anonymous', false,
           'amr', jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60)))::text, true);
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
grant execute on function pg_temp.try(text) to authenticated;
create temp table ids (k text primary key, id uuid);
grant select, insert on ids to authenticated;

-- ---------------------------------------------------------------- reports
set local role authenticated;
select pg_temp.act('06');
insert into ids select 'dispute', report_incident('00000000-0000-4000-a000-000000009302', 'dispute', 'The rider asked for 500 more than the fare.');
select ok((select id from ids where k = 'dispute') is not null, 'the customer reports a problem on a past trip');
select is(pg_temp.try($$ select report_incident('00000000-0000-4000-a000-000000009302', 'dispute', 'short') $$), '22023:description',
          'a description under 10 characters is refused');
select is(pg_temp.try($$ select report_incident('00000000-0000-4000-a000-000000009302', 'sos', 'not through this door') $$), '22023:',
          'an SOS cannot be filed as a report');
select pg_temp.act('07');
insert into ids select 'lost', report_incident('00000000-0000-4000-a000-000000009302', 'lost_item', 'The customer left a black bag on the seat.');
select ok((select id from ids where k = 'lost') is not null, 'the rider of the trip can report too');
select pg_temp.act('08');
select is(pg_temp.try($$ select report_incident('00000000-0000-4000-a000-000000009302', 'dispute', 'I was never on this trip at all.') $$), '42501:',
          'someone outside the trip cannot report on it');
select pg_temp.act('06');
select is(jsonb_array_length(my_incidents()), 1, 'each person sees only their own reports');
reset role;
select is((select reporter_side || '/' || priority from incidents where id = (select id from ids where k = 'lost')), 'provider/normal',
          'the side and priority are recorded');
select is((select count(*)::int from notifications where kind = 'incident_received'
            and user_id in ('00000000-0000-4000-a000-000000009106', '00000000-0000-4000-a000-000000009107')), 2,
          'each reporter is told the report was received');

-- rate limit: five a day
set local role authenticated;
select pg_temp.act('06');
select report_incident('00000000-0000-4000-a000-000000009302', 'other', 'Another problem number ' || n) from generate_series(1, 4) n;
select is(pg_temp.try($$ select report_incident('00000000-0000-4000-a000-000000009302', 'other', 'One report too many today.') $$), 'PGRST:rate_limited',
          'a sixth report in a day is refused');

-- ---------------------------------------------------------------- SOS
select pg_temp.act('07');
select is(pg_temp.try($$ select raise_sos('00000000-0000-4000-a000-000000009302', 4.58, 13.68) $$), '22023:not_active',
          'an SOS cannot be raised on a finished trip');
select pg_temp.act('08');
select is(pg_temp.try($$ select raise_sos('00000000-0000-4000-a000-000000009301', 4.58, 13.68) $$), '42501:',
          'someone outside the trip cannot raise an SOS on it');
select pg_temp.act('06');
insert into ids select 'sos', raise_sos('00000000-0000-4000-a000-000000009301', 4.58, 13.68);
select is(raise_sos('00000000-0000-4000-a000-000000009301', 4.59, 13.69), (select id from ids where k = 'sos'),
          'pressing SOS again updates the same alert');
select pg_temp.act('02');
select is((admin_alerts() ->> 'sos_open')::int, 1, 'the console alarm counts one open SOS');
select is((admin_live() ->> 'open_sos')::int, 1, 'the live figures show it too');
reset role;
select is((select priority || '/' || lat::text from incidents where id = (select id from ids where k = 'sos')), 'urgent/4.59',
          'the SOS is urgent and carries the latest position');
select is((select status from sos_alerts where id = (select sos_id from incidents where id = (select id from ids where k = 'sos'))), 'open',
          'the SOS alert row is open');
select is((select count(*)::int from notifications where kind = 'sos_alert'
            and user_id in ('00000000-0000-4000-a000-000000009101', '00000000-0000-4000-a000-000000009102')), 2,
          'every admin is notified of the SOS');
select is((select lat from incidents where reporter = '00000000-0000-4000-a000-000000009106' and kind = 'sos'), 4.59::double precision,
          'a position inside Cameroon is kept');

-- ---------------------------------------------------------------- the support file
set local role authenticated;
select pg_temp.act('02');
select is(admin_incidents(null) -> 0 ->> 'kind', 'sos', 'the open SOS comes first in the list');
select is((admin_update_incident((select id from ids where k = 'sos'), null, true, 'Called the customer, rider is with them.') ->> 'status'),
          'in_progress', 'taking the file moves it to in progress');
select is((admin_alerts() ->> 'sos_open')::int, 0, 'once taken, the alarm stops');
select is(pg_temp.try($$ select admin_update_incident((select id from ids where k = 'sos'), 'resolved') $$), '22023:resolution',
          'resolving needs a written resolution');
select is((admin_update_incident((select id from ids where k = 'sos'), 'resolved', false, null, 'Customer safe at home.') ->> 'status'),
          'resolved', 'support resolves with a resolution');
select is(jsonb_array_length(admin_incident((select id from ids where k = 'sos')) -> 'notes'), 1, 'the note is in the file');
select is(admin_incident((select id from ids where k = 'sos')) -> 'booking' ->> 'status', 'in_progress', 'the file shows the trip');
select is(pg_temp.try($$ select admin_update_incident((select id from ids where k = 'dispute'), 'waiting') $$), '22023:',
          'an unknown status is refused');
select is(jsonb_array_length(admin_incidents('resolved')), 1, 'the status filter works');
reset role;
select is((select status from sos_alerts where id = (select sos_id from incidents where id = (select id from ids where k = 'sos'))), 'closed',
          'resolving the SOS closes its alert');
select is((select params ->> 'resolution' from notifications where kind = 'incident_resolved'
            and user_id = '00000000-0000-4000-a000-000000009106'), 'Customer safe at home.', 'the reporter receives the resolution');
select is((select count(*)::int from audit_log where action = 'incident' and entity_id = (select id from ids where k = 'sos')), 2,
          'each change of the file is in the audit log');

-- ---------------------------------------------------------------- closed doors
select ok(not has_table_privilege('authenticated', 'incidents', 'select'), 'nobody reads incidents directly');
select ok(not has_table_privilege('authenticated', 'incident_notes', 'select'), 'nobody reads notes directly');
select ok(not has_function_privilege('anon', 'report_incident(uuid, text, text)', 'execute'), 'visitors cannot report');
select ok(not has_function_privilege('anon', 'raise_sos(uuid, double precision, double precision)', 'execute'), 'visitors cannot raise an SOS');

select * from finish();
rollback;
