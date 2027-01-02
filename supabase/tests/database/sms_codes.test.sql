-- Phase 5: sign-in codes (migration 202612310020_sms_codes.sql). Runs in the Test Lab.
-- The hook and phone-verify call these functions with the service key; nobody else may.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ------------------------------------------------------------------ who may call
select ok(not has_function_privilege('anon', 'sms_issue(text,text,text,text)', 'execute'), 'visitors cannot store codes');
select ok(not has_function_privilege('authenticated', 'sms_issue(text,text,text,text)', 'execute'), 'signed-in users cannot store codes');
select ok(not has_function_privilege('anon', 'sms_attempt(text,text,text)', 'execute'), 'visitors cannot try codes in the database');
select ok(not has_function_privilege('authenticated', 'sms_attempt(text,text,text)', 'execute'), 'signed-in users cannot try codes in the database');
select ok(has_function_privilege('service_role', 'sms_attempt(text,text,text)', 'execute'), 'the edge functions can');
select ok(not has_schema_privilege('anon', 'private', 'usage') and not has_schema_privilege('authenticated', 'private', 'usage'),
  'the private schema is closed to visitors and users');

-- ------------------------------------------------------------------ issuing
select is(sms_issue('h1', '+237 690 00 60 01', 'mac-1', 'enc-1'), 'ok', 'a Cameroonian number gets a code');
select is(sms_issue('h1', '+237690006001', 'mac-x', 'enc-x'), 'replay', 'the same hook call cannot be replayed');
select is(sms_issue('h2', '+33612345678', 'mac', 'enc'), 'country', 'a French number is refused');
select is(sms_issue('h3', '+1 202 555 0100', 'mac', 'enc'), 'country', 'a US number is refused');
select is(sms_issue('h4', '+2366 000 0000', 'mac', 'enc'), 'ok', 'Central African Republic is served');
select is(sms_issue('h5', '+2356 000 0000', 'mac', 'enc'), 'ok', 'Chad is served');
select is(sms_issue('h6', '+2416 000 0000', 'mac', 'enc'), 'ok', 'Gabon is served');
select is(sms_issue('h7', '+2348 000 000 000', 'mac', 'enc'), 'ok', 'Nigeria is served');
select is(sms_issue('h8', '12', 'mac', 'enc'), 'bad_phone', 'a too-short number is refused');
select is(sms_issue('', '+237690006001', 'mac', 'enc'), 'bad_request', 'a call without id is refused');
select is(sms_issue('h9', '+237690006001', '', 'enc'), 'bad_request', 'a call without code is refused');

-- A new code replaces the earlier one.
select is(sms_issue('h10', '+237690006001', 'mac-2', 'enc-2'), 'ok', 'a second code for the same number');
select is((select count(*)::int from private.sms_codes where phone = '237690006001' and used_at is null), 1,
  'only the newest code is alive');
select is(sms_attempt('237690006001', 'mac-1', '10.0.0.1') ->> 'reason', 'invalid', 'the replaced code no longer works');

-- Per number: 5 an hour.
select is(sms_issue('h11', '+237690006001', 'mac-3', 'enc-3'), 'ok', '3rd code this hour');
select is(sms_issue('h12', '+237690006001', 'mac-4', 'enc-4'), 'ok', '4th code this hour');
select is(sms_issue('h13', '+237690006001', 'mac-5', 'enc-5'), 'ok', '5th code this hour');
select is(sms_issue('h14', '+237690006001', 'mac-6', 'enc-6'), 'phone_limit', 'the 6th code in an hour is refused');
-- Per number: 10 a day (older codes, outside the last hour).
insert into private.sms_codes (phone, code_hmac, otp_enc, expires_at, created_at, used_at)
select '237690006002', 'old', 'old', now(), now() - interval '3 hours', now() from generate_series(1, 10);
select is(sms_issue('h15', '+237690006002', 'mac', 'enc'), 'phone_limit', 'the 11th code in a day is refused');

-- ------------------------------------------------------------------ trying a code (5 tries)
select is(sms_issue('h20', '+237690006003', 'right', 'sealed-otp'), 'ok', 'fresh code for the try tests');
select is(sms_attempt('237690006003', 'wrong', '10.0.0.2') ->> 'reason', 'invalid', 'try 1 wrong');
select is(sms_attempt('237690006003', 'wrong', '10.0.0.3') ->> 'reason', 'invalid', 'try 2 wrong (another address)');
select is(sms_attempt('+237 690 00 60 03', 'right', '10.0.0.4'), '{"ok": true, "otp_enc": "sealed-otp"}'::jsonb,
  'try 3 right: the sealed Supabase code comes back');
select is(sms_attempt('237690006003', 'right', '10.0.0.4') ->> 'reason', 'invalid', 'a code works only once');

select is(sms_issue('h21', '+237690006004', 'right', 'sealed'), 'ok', 'fresh code for the brute-force test');
select is(sms_attempt('237690006004', 'w1', '10.0.1.1') ->> 'reason', 'invalid', 'wrong 1');
select is(sms_attempt('237690006004', 'w2', '10.0.1.2') ->> 'reason', 'invalid', 'wrong 2');
select is(sms_attempt('237690006004', 'w3', '10.0.1.3') ->> 'reason', 'invalid', 'wrong 3');
select is(sms_attempt('237690006004', 'w4', '10.0.1.4') ->> 'reason', 'invalid', 'wrong 4');
select is(sms_attempt('237690006004', 'w5', '10.0.1.5') ->> 'reason', 'locked', 'the 5th wrong try kills the code');
select is(sms_attempt('237690006004', 'right', '10.0.1.6') ->> 'reason', 'invalid', 'after that even the right code fails');
select is((select attempts from private.sms_codes where phone = '237690006004' order by id desc limit 1), 5, '5 tries were counted');

-- Expired codes fail.
select is(sms_issue('h22', '+237690006005', 'right', 'sealed'), 'ok', 'fresh code for the expiry test');
update private.sms_codes set expires_at = now() - interval '1 second' where phone = '237690006005';
select is(sms_attempt('237690006005', 'right', '10.0.2.1') ->> 'reason', 'invalid', 'an expired code fails');

-- Unknown numbers get the same answer as a wrong code (no enumeration).
select is(sms_attempt('237699999999', 'whatever', '10.0.3.1'), '{"ok": false, "reason": "invalid"}'::jsonb,
  'a number with no code gets the same answer as a wrong code');

-- One address: 30 tries every 10 minutes.
select is((select count(*)::int from (select sms_attempt('2376900070' || lpad(i::text, 2, '0'), 'x', '10.9.9.9') ->> 'reason' r
                                        from generate_series(1, 30) i) t where r = 'invalid'), 30, '30 tries from one address are answered');
select is(sms_attempt('237690007099', 'x', '10.9.9.9') ->> 'reason', 'rate', 'the 31st try from that address is refused');

-- ------------------------------------------------------------------ daily budget (200) and the alert
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-000000006009', 'authenticated', 'authenticated', 'adm6@example.test', now(), now());
insert into profiles (user_id, role, full_name) values ('00000000-0000-4000-a000-000000006009', 'admin', 'Test admin');
insert into admin_roles (user_id, role) values ('00000000-0000-4000-a000-000000006009', 'super_admin');
update private.sms_daily set sent = 200 where day = (now() at time zone 'Africa/Douala')::date;
select is(sms_issue('h30', '+237690008001', 'mac', 'enc'), 'budget', 'past 200 texts today, the next one is refused');
select is(sms_issue('h31', '+237690008002', 'mac', 'enc'), 'budget', 'and the one after');
select is((select count(*)::int from notifications where user_id = '00000000-0000-4000-a000-000000006009' and kind = 'sms_budget'), 1,
  'the admin is alerted exactly once');
select is((select count(*)::int from audit_log where action = 'sms_budget_reached'), 1, 'the event is in the audit log once');
select is((select sent from private.sms_daily where day = (now() at time zone 'Africa/Douala')::date), 200, 'refused texts are not counted as sent');

-- ------------------------------------------------------------------ admin_sms_today
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000006009","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$ select admin_sms_today() $$, '42501', null, 'an admin without 2FA cannot read the SMS counters');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-000000006009","role":"authenticated","aal":"aal2","amr":[{"method":"totp","timestamp":9999999999}]}', true);
select is((admin_sms_today() ->> 'budget')::int, 200, 'an admin with 2FA can');
select ok(admin_sms_today()::text !~ '[0-9]{9}', 'and sees no phone number');
reset role;

select * from finish();
rollback;
