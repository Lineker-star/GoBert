-- Phase 8: the admin section (migration 0025). Every admin function x every admin role, the
-- session rules (12 h, fresh code for sensitive actions), the append-only audit log, invitations,
-- role changes, the second-admin rule and the identity documents.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 super · 02 support · 03 verifier · 04 finance · 05 second super · 06 customer · 07 rider · 08 invited
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000080' || x)::uuid, 'authenticated', 'authenticated',
       'adm' || x || '@example.test', case when x <> '09' then now() end, false, now(), now()
  from unnest(array['01', '02', '03', '04', '05', '06', '07', '08', '09']) x;
insert into profiles (user_id, role, provider_kind, full_name)
select id,
       case when right(id::text, 2) in ('01', '02', '03', '04', '05') then 'admin' when right(id::text, 2) = '07' then 'provider' else 'passenger' end::user_role,
       case when right(id::text, 2) = '07' then 'rider' end::provider_kind,
       'Admin ' || right(id::text, 2)
  from auth.users where id::text like '00000000-0000-4000-a000-0000000080%' and right(id::text, 2) <> '08';
insert into admin_roles (user_id, role)
select ('00000000-0000-4000-a000-0000000080' || x)::uuid, r
  from (values ('01', 'super_admin'), ('02', 'support'), ('03', 'verifier'), ('04', 'finance'), ('05', 'super_admin')) v(x, r);
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, services, is_visible)
values ('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008007', 'rider', 'Rider 07', 'pending', '+237690008107', 'Bertoua', array['moto'], true);
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name, services, is_visible)
select ('00000000-0000-4000-a000-0000000082' || lpad(i::text, 2, '0'))::uuid, null, 'rider', 'Listed ' || i, 'approved',
       '+2376900082' || lpad(i::text, 2, '0'), 'Bertoua', array['moto'], true
  from generate_series(1, 25) i;
insert into provider_documents (id, provider_id, doc_type, storage_path) values
  ('00000000-0000-4000-a000-000000008301', '00000000-0000-4000-a000-000000008107', 'id_front', '00000000-0000-4000-a000-000000008007/id_front-1.jpg'),
  ('00000000-0000-4000-a000-000000008302', '00000000-0000-4000-a000-000000008107', 'license', '00000000-0000-4000-a000-000000008006/stolen.jpg');

-- act as an account; code = minutes since the last authenticator code (null = none)
create function pg_temp.act(x text, code_min int default 1, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-0000000080' || x, 'role', 'authenticated',
           'aal', aal, 'is_anonymous', false,
           'amr', case when code_min is null then '[]'::jsonb
                       else jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - code_min * 60)) end)::text, true);
$$;
-- sqlstate:hint of a statement, or 'ok'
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

-- ---------------------------------------------------------------- the permission table is complete
create temp table expected (fn text primary key, roles text[], reauth boolean);
insert into expected values
  ('admin_overview', '{support,verifier,finance}', false), ('admin_counts', '{support,verifier,finance}', false),
  ('admin_stats', '{support,verifier,finance}', false), ('admin_cities', '{support,verifier,finance}', false),
  ('admin_fare_preview', '{support,verifier,finance}', false), ('admin_activity', '{support,verifier,finance}', false),
  ('admin_approvals', '{support,verifier,finance}', false),
  ('admin_users', '{support,verifier}', false), ('admin_queue', '{support,verifier}', false),
  ('admin_provider_detail', '{support,verifier}', false), ('admin_fraud_flags', '{support,verifier}', false),
  ('admin_review_flag', '{support,verifier}', false),
  ('admin_reviews', '{support}', false), ('admin_hide_review', '{support}', false), ('admin_cancel_trip', '{support}', false),
  ('admin_block_user', '{support}', true),
  ('admin_decide', '{verifier}', true), ('admin_create_provider', '{verifier}', true), ('admin_update_provider', '{verifier}', false),
  ('admin_set_media', '{verifier}', false), ('admin_review_media', '{verifier}', false), ('admin_set_visibility', '{verifier}', false),
  ('admin_open_document', '{verifier}', false),
  ('admin_finance', '{finance}', false), ('finance_adjust', '{finance}', true),
  ('admin_decide_approval', '{verifier,finance}', true),
  ('admin_set_pricing', '{}', true), ('admin_save_city', '{}', true), ('admin_set_finance', '{}', true), ('admin_audit_log', '{}', false),
  ('admin_list_admins', '{}', false), ('admin_set_admin_role', '{}', true), ('admin_reset_mfa_for', '{}', true),
  ('admin_invite', '{}', true), ('admin_revoke_invite', '{}', false), ('admin_ai_settings', '{}', false), ('admin_set_ai', '{}', true),
  -- 0026
  ('admin_live', '{support,verifier,finance}', false), ('admin_pricing', '{}', false), ('admin_schedule_pricing', '{}', true),
  ('admin_undo_pricing', '{}', true), ('admin_flags', '{}', false), ('admin_set_flag', '{}', true), ('admin_retention', '{}', false),
  -- 0027
  ('admin_check_document', '{verifier}', false), ('admin_duplicates', '{support,verifier}', false),
  ('admin_expiring_documents', '{support,verifier}', false), ('admin_sms_outbox', '{support,verifier}', false),
  -- 0028
  ('admin_incidents', '{support}', false), ('admin_incident', '{support}', false), ('admin_update_incident', '{support}', false),
  ('admin_alerts', '{support,verifier,finance}', false);

select set_eq($$ select fn, roles, reauth from private.admin_permissions $$, $$ select fn, roles, reauth from expected $$,
  'the role of every admin function is the agreed one (a change here is a change of who may do what)');
select is_empty($$ select p.proname::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.prosrc like '%require_admin()%' and p.proname <> 'require_admin'
                      and p.proname not in (select fn from private.admin_permissions) $$,
  'every function that checks for an admin has a row in the permission table');
select ok(not exists (select 1 from pg_proc where proname = 'admin_reset_own_mfa'), 'the e-mail reset of two-factor is gone (P1-2)');
select ok(not has_table_privilege('authenticated', 'private.admin_permissions', 'select'), 'nobody reads or changes the permission table');

-- ---------------------------------------------------------------- every function x every caller
-- Each function is called with null arguments: a refused caller gets 42501 from require_admin()
-- before anything else runs; an allowed caller gets anything else (a validation error is fine).
create temp table matrix (fn text, sig text, who text, expect_ok boolean, got text);
grant select, insert on matrix to authenticated;
create temp table callers (who text, x text, role text);
insert into callers values ('super', '01', 'super_admin'), ('support', '02', 'support'), ('verifier', '03', 'verifier'),
                           ('finance', '04', 'finance'), ('customer', '06', null), ('rider', '07', null);
grant select on callers, expected to authenticated;

do $$
declare f record; c record; q text; r text;
begin
  for f in select p.oid::regprocedure::text as sig, p.proname::text as fn,
                  (select string_agg('null::' || format_type(t, null), ', ' order by o)
                     from unnest(p.proargtypes::oid[]) with ordinality a(t, o)) as args
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in (select fn from expected) loop
    for c in select * from callers loop
      perform pg_temp.act(c.x);
      q := format('select public.%I(%s)', f.fn, coalesce(f.args, ''));
      perform set_config('role', 'authenticated', true);
      r := pg_temp.try(q);
      perform set_config('role', 'postgres', true);
      insert into matrix values (f.fn, f.sig, c.who,
        coalesce(c.role = 'super_admin' or c.role = any ((select roles from expected where fn = f.fn)::text[]), false), r);
    end loop;
  end loop;
end $$;

select is((select count(distinct sig)::int from matrix), 53, 'all 53 admin function signatures were called');
select is_empty($$ select sig || ' as ' || who || ': ' || got from matrix
                    where expect_ok and got like '42501:%' $$,
  'every allowed role gets past the role check');
select is_empty($$ select sig || ' as ' || who || ': ' || got from matrix
                    where not expect_ok and got not like '42501:%' $$,
  'every other role, customers and riders included, is refused (42501)');
select is((select count(*)::int from matrix where who in ('customer', 'rider') and got = '42501:admin_session'),
          (select count(*)::int from matrix where who in ('customer', 'rider')), 'non-admins are refused as non-admins');

-- ---------------------------------------------------------------- sessions
set local role authenticated;
select pg_temp.act('01', 11 * 60);
select is((admin_overview() -> 'overview') is not null, true, 'a code 11 hours old still opens the console');
select is(pg_temp.try($$ select admin_decide('00000000-0000-4000-a000-000000008107', 'approve') $$), '42501:reauth_required',
  'a sensitive action needs a fresh authenticator code');
select pg_temp.act('01', 13 * 60);
select is(pg_temp.try('select admin_overview()'), '42501:admin_session', 'after 12 hours the admin session is over');
select pg_temp.act('01', null);
select is(pg_temp.try('select admin_overview()'), '42501:admin_session', 'aal2 without an authenticator code is refused');
select pg_temp.act('01', 1, 'aal1');
select is(pg_temp.try('select admin_overview()'), '42501:admin_session', 'a password-only session is refused');
select is((admin_me() ->> 'admin')::boolean, false, 'admin_me reports the missing code step');
select pg_temp.act('01', 1);
select is(admin_me() ->> 'role', 'super_admin', 'admin_me gives the role');

-- ---------------------------------------------------------------- audit log: append-only, with address and before / after
select set_config('request.headers', '{"x-real-ip":"10.1.2.3"}', true);
select pg_temp.act('03', 1);
select is(admin_decide('00000000-0000-4000-a000-000000008107', 'request_changes', 'photo blurred'), true, 'the verifier asks for changes');
select is(pg_temp.try($$ select admin_decide('00000000-0000-4000-a000-000000008107', 'suspend', 'x') $$), '22023:bad_transition',
  'a profile waiting for changes cannot be suspended (decisions follow the states, P1-10)');
select is(pg_temp.try($$ select admin_decide('00000000-0000-4000-a000-000000008107', 'approve') $$), '22023:bad_transition',
  'nor approved before the applicant sends it again');
reset role;
select ok(exists (select 1 from audit_log where action = 'row_update' and entity = 'providers' and entity_id = '00000000-0000-4000-a000-000000008107'
                    and before ->> 'verification_status' = 'pending' and after ->> 'verification_status' = 'changes_requested'
                    and actor_role = 'verifier' and ip = '10.1.2.3'),
  'the change is logged with who, role, before, after and the address');
select throws_ok($$ update audit_log set action = 'x' $$, '42501', null, 'even the database owner cannot edit the audit log');
select throws_ok($$ delete from audit_log $$, '42501', null, 'nor delete from it');
select throws_ok($$ truncate audit_log $$, '42501', null, 'nor empty it');
select ok(not has_table_privilege('service_role', 'audit_log', 'delete') and not has_table_privilege('authenticated', 'audit_log', 'insert')
          and not has_table_privilege('authenticated', 'audit_log', 'truncate'), 'no API role may write or delete audit rows');
set local role authenticated;
select pg_temp.act('01', 1);
select ok(jsonb_array_length(admin_audit_log(50)) > 0 and (admin_audit_log(50) -> 0) ? 'before', 'the super admin reads the log with before / after');

-- ---------------------------------------------------------------- roles: no self-promotion, last super admin
select is(pg_temp.try($$ select admin_set_admin_role('00000000-0000-4000-a000-000000008001', 'support', 'test reason') $$), '42501:self',
  'nobody changes their own role');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-000000008002')::text, true);
select throws_ok($$ update admin_roles set role = 'super_admin' where user_id = '00000000-0000-4000-a000-000000008002' $$, '42501', null,
  'a session cannot raise a role by writing the table, even with table rights');
set local role authenticated;
select pg_temp.act('01', 1);
select is(admin_set_admin_role('00000000-0000-4000-a000-000000008005', 'finance', 'second super not needed'), true, 'a super admin changes another admin''s role');
select pg_temp.act('05', 1);
select is(pg_temp.try($$ select admin_list_admins() $$), '42501:admin_role', 'the new role applies at once');
reset role;
select set_config('request.jwt.claims', '', true);
select throws_ok($$ update admin_roles set role = 'support' where user_id = '00000000-0000-4000-a000-000000008001' $$, '42501', null,
  'the last super admin cannot be demoted, even by the database owner');
select throws_ok($$ update profiles set is_blocked = true where user_id = '00000000-0000-4000-a000-000000008001' $$, '42501', null,
  'nor blocked');
set local role authenticated;
select pg_temp.act('02', 1);
select is(pg_temp.try($$ select admin_block_user('00000000-0000-4000-a000-000000008003', true, 'test reason') $$), '42501:admin_role',
  'support cannot block an admin');
select ok(admin_block_user('00000000-0000-4000-a000-000000008006', true, 'test reason'), 'support blocks a customer');

-- ---------------------------------------------------------------- invitations
select pg_temp.act('01', 1);
select ok(admin_invite('ADM08@example.test', 'verifier') is not null, 'a super admin invites a verifier');
select ok(admin_invite('adm09@example.test', 'support') is not null, 'and someone whose e-mail is not confirmed');
select ok(admin_invite('adm07@example.test', 'support') is not null, 'and a rider');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-000000008006', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(admin_accept_invite(), false, 'someone not invited gets nothing');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-000000008009', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(admin_accept_invite(), false, 'an unconfirmed e-mail address gets nothing');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-000000008007', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(pg_temp.try('select admin_accept_invite()'), '22023:', 'a rider account cannot become an admin');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-4000-a000-000000008008', 'role', 'authenticated', 'aal', 'aal1')::text, true);
select is(admin_accept_invite(), true, 'the invited, confirmed address joins');
select is(admin_accept_invite(), false, 'an invitation works once');
reset role;
select is((select role from admin_roles where user_id = '00000000-0000-4000-a000-000000008008'), 'verifier', 'with the invited role');
set local role authenticated;

-- ---------------------------------------------------------------- two-factor reset by another super admin
reset role;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values (gen_random_uuid(), '00000000-0000-4000-a000-000000008003', 'phone', 'totp', 'verified', now(), now());
set local role authenticated;
select pg_temp.act('01', 1);
select is(admin_reset_mfa_for('00000000-0000-4000-a000-000000008003', 'lost phone'), 1, 'a super admin resets another admin''s authenticator');
select is(pg_temp.try($$ select admin_reset_mfa_for('00000000-0000-4000-a000-000000008001', 'lost phone') $$), '42501:self',
  'but never their own');

-- ---------------------------------------------------------------- second admin above the threshold
select pg_temp.act('04', 1);
select is(finance_adjust('00000000-0000-4000-a000-000000008107', 60000, 'correction', 'large correction') ->> 'status', 'pending',
  'a correction above 50,000 XAF waits for a second admin');
select is(finance_adjust('00000000-0000-4000-a000-000000008107', 1000, 'correction', 'small correction') ->> 'status', 'done',
  'a small one goes through with a reason');
create temp table req as select (admin_approvals() -> 0 ->> 'id')::uuid as id;
select is(pg_temp.try(format('select admin_decide_approval(%L, true, null)', (select id from req))), '42501:same_admin',
  'the person who asked cannot approve');
select pg_temp.act('03', 1);
select is(pg_temp.try(format('select admin_decide_approval(%L, true, null)', (select id from req))), '42501:admin_role',
  'a verifier cannot approve money');
select pg_temp.act('01', 1);
select is(admin_decide_approval((select id from req), true, null) ->> 'status', 'approved', 'a second admin approves');
reset role;
select is((select sum(amount_xaf)::int from ledger_entries where account = 'rider' and provider_id = '00000000-0000-4000-a000-000000008107'), 61000,
  'the ledger holds both corrections');
select is((select sum(amount_xaf)::int from ledger_entries), 0, 'and still sums to zero');
set local role authenticated;
select pg_temp.act('03', 1);
select is(admin_set_visibility(array(select ('00000000-0000-4000-a000-0000000082' || lpad(i::text, 2, '0'))::uuid from generate_series(1, 21) i), false)
          ->> 'status', 'pending', 'hiding 21 profiles at once waits for a second admin');
select is(admin_set_visibility(array['00000000-0000-4000-a000-000000008201'::uuid], false) ->> 'status', 'done', 'hiding one does not');

-- ---------------------------------------------------------------- identity documents
select pg_temp.act('02', 1);
select is(pg_temp.try($$ select admin_open_document('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008301') $$),
  '42501:admin_role', 'support cannot open an identity document');
select pg_temp.act('03', 1);
select ok(admin_open_document('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008301') ->> 'watermark' like 'Admin 03 · %',
  'a verifier opens it, watermarked with their name');
select is(pg_temp.try($$ select admin_open_document('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008302') $$),
  '42501:doc_path', 'a path outside the applicant folder is refused (P1-11)');
reset role;
select is((select count(*)::int from audit_log where action = 'doc_view' and actor = '00000000-0000-4000-a000-000000008003'), 1, 'each view is logged');
set local role authenticated;
select pg_temp.act('03', 1);
select is((select count(*)::int from generate_series(1, 59) i
            where pg_temp.try($$ select admin_open_document('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008301') $$) = 'ok'), 59,
  '60 documents an hour');
select is(pg_temp.try($$ select admin_open_document('00000000-0000-4000-a000-000000008107', '00000000-0000-4000-a000-000000008301') $$), 'PGRST:rate_limited',
  'the 61st in the hour is refused (no bulk download)');

-- ---------------------------------------------------------------- AI settings through the function only
select pg_temp.act('01', 1);
select is(admin_set_ai(true, 'claude-sonnet-5-6', 'Be brief.') ->> 'model', 'claude-sonnet-5-6', 'the super admin changes the AI settings');
select throws_ok($$ insert into ai_settings (model) values ('x') $$, '42501', null, 'nobody writes the table directly (P1-21)');

select * from finish();
rollback;
