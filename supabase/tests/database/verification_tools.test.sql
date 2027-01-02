-- Phase 8, verification queue (migration 0027): document number and expiry, expiring list,
-- duplicates, and the result SMS (outbox, language, budget share, token).
-- Who may call each admin function is in admin_roles.test.sql.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 super · 03 verifier · 07 rider A (French) · 08 rider B (English) · 09 rider C
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000089' || x)::uuid, 'authenticated', 'authenticated',
       'verif' || x || '@example.test', now(), false, now(), now()
  from unnest(array['01', '03', '07', '08', '09']) x;
insert into profiles (user_id, role, provider_kind, full_name, language)
select id,
       case when right(id::text, 2) in ('01', '03') then 'admin' else 'provider' end::user_role,
       case when right(id::text, 2) in ('07', '08', '09') then 'rider' end::provider_kind,
       'Verif ' || right(id::text, 2), case when right(id::text, 2) = '08' then 'en' else 'fr' end
  from auth.users where id::text like '00000000-0000-4000-a000-0000000089%';
insert into admin_roles (user_id, role) values
  ('00000000-0000-4000-a000-000000008901', 'super_admin'), ('00000000-0000-4000-a000-000000008903', 'verifier');
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, services, vehicle) values
  ('00000000-0000-4000-a000-000000008a07', '00000000-0000-4000-a000-000000008907', 'rider', 'Rider A', 'pending', '+237 690 11 22 33', 'Bertoua',
   array['moto'], '{"type": "moto", "plate": "lt-123-ab"}'),
  ('00000000-0000-4000-a000-000000008a08', '00000000-0000-4000-a000-000000008908', 'rider', 'Rider B', 'pending', '+237690445566', 'Bertoua',
   array['moto'], '{"type": "moto", "plate": "LT 123 AB"}'),
  ('00000000-0000-4000-a000-000000008a09', '00000000-0000-4000-a000-000000008909', 'rider', 'Rider C', 'approved', '237690112233', 'Bertoua',
   array['moto'], '{"type": "moto", "plate": "CE-999-ZZ"}');
insert into provider_documents (id, provider_id, doc_type, storage_path) values
  ('00000000-0000-4000-a000-000000008b01', '00000000-0000-4000-a000-000000008a07', 'id_front', '00000000-0000-4000-a000-000000008907/id.jpg'),
  ('00000000-0000-4000-a000-000000008b02', '00000000-0000-4000-a000-000000008a08', 'id_front', '00000000-0000-4000-a000-000000008908/id.jpg'),
  ('00000000-0000-4000-a000-000000008b03', '00000000-0000-4000-a000-000000008a09', 'license', '00000000-0000-4000-a000-000000008909/lic.jpg');

create function pg_temp.act(x text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000089' || x, 'role', 'authenticated',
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

-- ---------------------------------------------------------------- document checks
set local role authenticated;
select pg_temp.act('03');
select is(admin_check_document('00000000-0000-4000-a000-000000008b01', ' 1234-567.89 ', current_date + 10) ->> 'doc_number', '123456789',
          'the verifier records the number (spaces, dashes and dots removed)');
select is(pg_temp.try($$ select admin_check_document('00000000-0000-4000-a000-000000008b02', '12', null) $$), '22023:doc_number',
          'a number of fewer than 4 characters is refused');
select is(pg_temp.try($$ select admin_check_document('00000000-0000-4000-a000-000000008b02', 'AB1234', date '1990-01-01') $$), '22023:expires_on',
          'an implausible expiry date is refused');
select is((admin_check_document('00000000-0000-4000-a000-000000008b03', 'lic 9', current_date - 3) ->> 'expired')::boolean, true,
          'an expiry date in the past is reported as expired');
select ok(admin_check_document('00000000-0000-4000-a000-000000008b02', '123 456 789', current_date + 400) is not null,
          'the same number on another profile can be recorded (the verifier sees the duplicate)');
select set_eq($$ select (x ->> 'document')::uuid from jsonb_array_elements(admin_expiring_documents(30)) x
                  where x ->> 'document' like '00000000-0000-4000-a000-000000008b%' $$,
              $$ values ('00000000-0000-4000-a000-000000008b01'::uuid), ('00000000-0000-4000-a000-000000008b03'::uuid) $$,
              'the expiring list has the documents that expire within 30 days or already expired');

-- ---------------------------------------------------------------- duplicates
select set_eq($$ select x ->> 'kind' from jsonb_array_elements(admin_duplicates('00000000-0000-4000-a000-000000008a07')) x $$,
              $$ values ('plate'), ('phone'), ('document') $$,
              'the same plate, phone and document number on other profiles are found, however they were typed');
select is((select x ->> 'provider_id' from jsonb_array_elements(admin_duplicates('00000000-0000-4000-a000-000000008a07')) x where x ->> 'kind' = 'phone'),
          '00000000-0000-4000-a000-000000008a09', 'the phone match points at the other profile');
select is(jsonb_array_length(admin_duplicates('00000000-0000-4000-a000-000000008a09')), 1, 'a profile with only a shared phone shows one match');
reset role;
select is((select count(*)::int from audit_log where action = 'doc_check' and actor = '00000000-0000-4000-a000-000000008903'), 3,
          'every document check is in the audit log');

-- ---------------------------------------------------------------- result SMS
set local role authenticated;
select pg_temp.act('03');
select ok(admin_decide('00000000-0000-4000-a000-000000008a07', 'approve'), 'the verifier approves rider A');
select ok(admin_decide('00000000-0000-4000-a000-000000008a08', 'reject', 'Photo floue'), 'and rejects rider B');
reset role;
select is((select count(*)::int from sms_outbox where provider_id in ('00000000-0000-4000-a000-000000008a07', '00000000-0000-4000-a000-000000008a08')), 2,
          'each decision queues one SMS');
select is((select phone from sms_outbox where provider_id = '00000000-0000-4000-a000-000000008a07'), '237690112233',
          'to the profile''s phone, digits only');
select ok((select body like 'GoBert : votre dossier est approuvé%' from sms_outbox where provider_id = '00000000-0000-4000-a000-000000008a07'),
          'in French for a French-speaking applicant');
select ok((select body like 'GoBert: your application was not accepted. Reason: Photo floue%' from sms_outbox
            where provider_id = '00000000-0000-4000-a000-000000008a08'), 'in English, with the reason, for an English-speaking one');
update providers set display_name = 'Rider A2' where id = '00000000-0000-4000-a000-000000008a07';
select is((select count(*)::int from sms_outbox where provider_id = '00000000-0000-4000-a000-000000008a07'), 1, 'other changes send nothing');

create temp table tok as select encode(value, 'hex') t from private.app_secrets where name = 'notify_sms';
select throws_ok($$ select * from sms_outbox_claim(repeat('0', 64)) $$, '42501', null, 'the outbox needs the notify token');
-- The budget: decision messages stop at 80 % of the day's SMS budget.
insert into private.sms_daily as d (day, sent) values ((now() at time zone 'Africa/Douala')::date, floor((sms_settings() ->> 'daily_budget')::int * 0.8) - 1)
on conflict (day) do update set sent = excluded.sent;
select is((select count(*)::int from sms_outbox_claim((select t from tok), 20)), 1, 'only the room left under 80 % of the budget is used');
select is((select count(*)::int from sms_outbox where status = 'sending'), 1, 'that message is being sent');
select is((select count(*)::int from sms_outbox where status = 'pending'
             and provider_id in ('00000000-0000-4000-a000-000000008a07', '00000000-0000-4000-a000-000000008a08')), 1, 'the other waits for tomorrow');
select lives_ok(format('select sms_outbox_result(%L, %L, true)', (select t from tok), (select id from sms_outbox where status = 'sending' limit 1)),
                'the function reports the result');
select is((select count(*)::int from sms_outbox where status = 'sent'), 1, 'and the message is marked sent');
set local role authenticated;
select pg_temp.act('03');
select is(pg_temp.try($$ select * from sms_outbox_claim(repeat('0', 64)) $$), '42501:', 'signed-in users cannot call the outbox functions');
select ok(jsonb_array_length(admin_sms_outbox('00000000-0000-4000-a000-000000008a07')) = 1, 'the verifier sees the SMS sent to the profile');
select is((admin_sms_outbox('00000000-0000-4000-a000-000000008a07') -> 0 ->> 'phone'), '…2233', 'with the number masked');
reset role;

select * from finish();
rollback;
