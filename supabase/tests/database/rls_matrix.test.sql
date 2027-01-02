-- Phase 4: every table x every caller x select / insert / update / delete, then the attacks of the
-- hardening plan (item 3), all called the way an attacker would: straight against the database
-- with the public key, ignoring the website. Runs in the Test Lab with `supabase test db`.
--
-- The matrix: each caller must see exactly the rows the access rules allow (own rows, and other
-- people's rows never), and must not be able to insert, update or delete anything (since Phase 8 the
-- admin console changes AI settings through admin_set_ai only).
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ------------------------------------------------------------------ callers
-- uid suffix: 01 customer A, 02 customer B, 03 guest, 04 rider live, 05 rider offline,
-- 06 rider pending, 07 rider suspended, 08 business, 09 admin, 10 blocked customer.
create temp table who (name text primary key, uid uuid, pid uuid, adm boolean, claims jsonb);
insert into who (name, uid, pid, adm) values
  ('anon',            null, null, false),
  ('guest',           '00000000-0000-4000-a000-000000004003', null, false),
  ('customer_a',      '00000000-0000-4000-a000-000000004001', null, false),
  ('customer_b',      '00000000-0000-4000-a000-000000004002', null, false),
  ('rider_live',      '00000000-0000-4000-a000-000000004004', '00000000-0000-4000-a000-000000004104', false),
  ('rider_offline',   '00000000-0000-4000-a000-000000004005', '00000000-0000-4000-a000-000000004105', false),
  ('rider_pending',   '00000000-0000-4000-a000-000000004006', '00000000-0000-4000-a000-000000004106', false),
  ('rider_suspended', '00000000-0000-4000-a000-000000004007', '00000000-0000-4000-a000-000000004107', false),
  ('business',        '00000000-0000-4000-a000-000000004008', '00000000-0000-4000-a000-000000004108', false),
  ('admin_no_2fa',    '00000000-0000-4000-a000-000000004009', null, false),
  ('admin',           '00000000-0000-4000-a000-000000004009', null, true),
  ('blocked',         '00000000-0000-4000-a000-000000004010', null, false);
update who set claims = case
  when name = 'anon' then '{"role":"anon"}'::jsonb
  else jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', case when name = 'admin' then 'aal2' else 'aal1' end,
                          'is_anonymous', name = 'guest',
                          'amr', case when name = 'admin' then jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)) else '[]'::jsonb end) end;
grant select on who to anon, authenticated;  -- the attack section below reads the callers' claims

insert into auth.users (instance_id, id, aud, role, email, is_anonymous, created_at, updated_at)
select distinct '00000000-0000-0000-0000-000000000000'::uuid, uid, 'authenticated', 'authenticated',
       case when name <> 'guest' then name || '@example.test' end, name = 'guest', now(), now()
  from who where uid is not null and name <> 'admin_no_2fa';

insert into profiles (user_id, role, provider_kind, full_name, phone, is_blocked)
select uid,
       case when name like 'rider%' or name = 'business' then 'provider' when name = 'admin' then 'admin' else 'passenger' end::user_role,
       case when name like 'rider%' then 'rider' when name = 'business' then 'business' end::provider_kind,
       'Test ' || name, '+2376000040' || right(uid::text, 2), name = 'blocked'
  from who where uid is not null and name not in ('guest', 'admin_no_2fa');
insert into admin_roles (user_id, role) select user_id, 'super_admin' from profiles where role = 'admin' and full_name = 'Test admin';

insert into providers (id, owner_user_id, profile_id, kind, display_name, verification_status, phone, whatsapp, accepts_direct_calls,
                       city_name, lat, lng, is_online, last_seen_at, services, service, vehicle, business)
select w.pid, w.uid, (select id from profiles where user_id = w.uid),
       case when w.name = 'business' then 'business' else 'rider' end::provider_kind, 'Test ' || w.name,
       case w.name when 'rider_pending' then 'pending' when 'rider_suspended' then 'suspended' else 'approved' end::verification_status,
       '+2376000041' || right(w.uid::text, 2), '+2376000042' || right(w.uid::text, 2), true,
       'Bertoua', 4.5774 + 0.001 * right(w.uid::text, 1)::int, 13.6846, w.name = 'rider_live',
       case when w.name = 'rider_live' then now() else now() - interval '3 days' end,
       case when w.name = 'business' then array['rent', 'express'] else array['moto', 'express'] end,
       case when w.name = 'business' then 'rent' else 'moto' end,
       case when w.name <> 'business' then jsonb_build_object('type', 'moto', 'brand', 'TestBrand', 'model', 'T1', 'plate', 'LT 0' || right(w.uid::text, 2) || ' AA') end,
       case when w.name = 'business' then jsonb_build_object('name', 'Test Transport', 'registration_number', 'RC/TEST/1') end
  from who w where w.pid is not null;

-- ------------------------------------------------------------------ rows in every table, owned by different callers
insert into bookings (id, passenger_user, passenger_name, passenger_phone, provider_id, vehicle_type, status,
                      pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, fare_estimate_xaf, distance_m, payment_method, city, created_at) values
  ('00000000-0000-4000-a000-000000004201', '00000000-0000-4000-a000-000000004001', 'Test A', '+237600004001', '00000000-0000-4000-a000-000000004104', 'moto', 'accepted', 4.578, 13.685, 4.568, 13.695, 1000, 1500, 'cash', 'Bertoua', now()),
  ('00000000-0000-4000-a000-000000004202', '00000000-0000-4000-a000-000000004002', 'Test B', '+237600004002', null, 'moto', 'requested', 4.578, 13.685, 4.568, 13.695, 1000, 1500, 'cash', 'Bertoua', now()),
  ('00000000-0000-4000-a000-000000004203', '00000000-0000-4000-a000-000000004003', 'Test guest', '+237600004003', '00000000-0000-4000-a000-000000004105', 'moto', 'completed', 4.578, 13.685, 4.568, 13.695, 1000, 1500, 'cash', 'Bertoua', now()),
  ('00000000-0000-4000-a000-000000004204', '00000000-0000-4000-a000-000000004002', 'Test B', '+237600004002', '00000000-0000-4000-a000-000000004104', 'moto', 'completed', 4.578, 13.685, 4.568, 13.695, 1500, 2000, 'cash', 'Bertoua', now() - interval '1 day');

insert into parcels (id, sender_user, sender_name, sender_phone, receiver_name, receiver_phone, pickup, dropoff, size, fare_xaf, otp, status, provider_id, city) values
  ('00000000-0000-4000-a000-000000004301', '00000000-0000-4000-a000-000000004001', 'Test A', '+237600004001', 'Receiver A', '+237600004901', '{"lat":4.578,"lng":13.685}', '{"lat":4.568,"lng":13.695}', 'small', 800, '1234', 'accepted', '00000000-0000-4000-a000-000000004108', 'Bertoua'),
  ('00000000-0000-4000-a000-000000004302', '00000000-0000-4000-a000-000000004002', 'Test B', '+237600004002', 'Receiver B', '+237600004902', '{"lat":4.578,"lng":13.685}', '{"lat":4.568,"lng":13.695}', 'small', 800, '5678', 'requested', null, 'Bertoua');

insert into rental_vehicles (id, provider_id, type, brand, model, plate, price_per_day_xaf, available) values
  ('00000000-0000-4000-a000-000000004401', '00000000-0000-4000-a000-000000004108', 'car', 'TestCar', 'M1', 'LR 001 BB', 15000, true);
insert into rental_requests (id, vehicle_id, vehicle_label, provider_id, customer_user, customer_name, phone, start_date, end_date, total_xaf, status) values
  ('00000000-0000-4000-a000-000000004501', '00000000-0000-4000-a000-000000004401', 'TestCar M1', '00000000-0000-4000-a000-000000004108', '00000000-0000-4000-a000-000000004001', 'Test A', '+237600004001', current_date + 10, current_date + 11, 30000, 'requested'),
  ('00000000-0000-4000-a000-000000004502', '00000000-0000-4000-a000-000000004401', 'TestCar M1', '00000000-0000-4000-a000-000000004108', '00000000-0000-4000-a000-000000004002', 'Test B', '+237600004002', current_date + 20, current_date + 21, 30000, 'confirmed');

insert into notifications (user_id, title, kind) values
  ('00000000-0000-4000-a000-000000004001', 'A', 'test'), ('00000000-0000-4000-a000-000000004002', 'B', 'test'), ('00000000-0000-4000-a000-000000004004', 'R', 'test');
insert into reviews (kind, ref_id, provider_id, author, stars) values
  ('trip', '00000000-0000-4000-a000-000000004201', '00000000-0000-4000-a000-000000004104', '00000000-0000-4000-a000-000000004001', 5),
  ('trip', '00000000-0000-4000-a000-000000004204', '00000000-0000-4000-a000-000000004104', '00000000-0000-4000-a000-000000004002', 4);
insert into rider_alerts (user_id, vehicle_type, lat, lng) values
  ('00000000-0000-4000-a000-000000004001', 'moto', 4.578, 13.685), ('00000000-0000-4000-a000-000000004002', 'moto', 4.578, 13.685);
insert into provider_applications (user_id, provider_id, data) values
  ('00000000-0000-4000-a000-000000004006', '00000000-0000-4000-a000-000000004106', '{}'), ('00000000-0000-4000-a000-000000004004', '00000000-0000-4000-a000-000000004104', '{}');
insert into provider_documents (provider_id, doc_type, storage_path) values
  ('00000000-0000-4000-a000-000000004106', 'id_card', '00000000-0000-4000-a000-000000004006/id.jpg'),
  ('00000000-0000-4000-a000-000000004104', 'id_card', '00000000-0000-4000-a000-000000004004/id.jpg');
insert into payments (booking_id, method, amount_xaf) values
  ('00000000-0000-4000-a000-000000004201', 'cash', 1000), ('00000000-0000-4000-a000-000000004204', 'cash', 1500);
insert into payout_requests (provider_id, amount_xaf) values
  ('00000000-0000-4000-a000-000000004104', 500), ('00000000-0000-4000-a000-000000004108', 700);
insert into wallet_ledger (provider_id, entry_type, amount_xaf) values
  ('00000000-0000-4000-a000-000000004104', 'credit', 1000), ('00000000-0000-4000-a000-000000004108', 'credit', 2000);
insert into booking_offers (booking_id, provider_id) values
  ('00000000-0000-4000-a000-000000004202', '00000000-0000-4000-a000-000000004104'), ('00000000-0000-4000-a000-000000004202', '00000000-0000-4000-a000-000000004105');
insert into audit_log (actor, action, entity) values ('00000000-0000-4000-a000-000000004009', 'test', 'test');
insert into ai_settings (model) values ('test-model');
insert into ai_knowledge (title, content, language) values ('Test', 'Test fact', 'fr');
insert into ratings (booking_id, from_id, to_id, stars) values ('00000000-0000-4000-a000-000000004201', null, null, 5);
insert into vehicles (provider_id, plate, status) values ('00000000-0000-4000-a000-000000004104', 'LT 004 AA', 'approved');
insert into services (provider_id, status) values ('00000000-0000-4000-a000-000000004104', 'approved');
insert into availability (day_of_week) values (1);
insert into ai_conversations (id, user_id) values ('00000000-0000-4000-a000-000000004601', '00000000-0000-4000-a000-000000004001');
insert into ai_messages (conversation_id, role, content) values ('00000000-0000-4000-a000-000000004601', 'user', 'hello');
insert into booking_events (booking_id, status) values ('00000000-0000-4000-a000-000000004201', 'accepted');
insert into guest_transfers (code, guest_user) values ('test-transfer-code', '00000000-0000-4000-a000-000000004003');
insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ('00000000-0000-4000-a000-000000004001', 'https://push.example.test/1', 'k', 'a');
insert into rate_limits (user_id, action, bucket) values ('00000000-0000-4000-a000-000000004001', 'test', now());
insert into rentals default values;
insert into pricing_rules (vehicle_type, base_fare, per_km, per_min, min_fare) values ('moto', 300, 100, 25, 500) on conflict do nothing;
insert into storage.buckets (id, name, public) values ('provider-docs', 'provider-docs', false) on conflict do nothing;
insert into storage.objects (bucket_id, name) values ('provider-docs', '00000000-0000-4000-a000-000000004006/id.jpg');
insert into sos_alerts (booking_id, user_id) values ('00000000-0000-4000-a000-000000004201', '00000000-0000-4000-a000-000000004001');
insert into contact_reveals (user_id, provider_id, created_at) values ('00000000-0000-4000-a000-000000004001', '00000000-0000-4000-a000-000000004104', now() - interval '1 day');
-- Phase 7 (0024): flags, ledger and finance are reached only through functions.
insert into fraud_flags (kind, subject, provider_id) values ('pin_skipped', '00000000-0000-4000-a000-000000004004', '00000000-0000-4000-a000-000000004104');
insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind)
values ('00000000-0000-4000-a000-000000004901', 'rider', '00000000-0000-4000-a000-000000004104', 100, 'correction'),
       ('00000000-0000-4000-a000-000000004901', 'adjustment', '00000000-0000-4000-a000-000000004104', -100, 'correction');
-- Phase 8 (0025): approvals and invitations are reached only through functions.
insert into approval_requests (kind, payload, requested_by) values ('set_visibility', '{}', '00000000-0000-4000-a000-000000004009');
insert into admin_invites (email, admin_role, invited_by) values ('new@example.test', 'support', '00000000-0000-4000-a000-000000004009');
insert into finance_checks (entries, total_xaf, unbalanced_tx, ok) values (2, 0, 0, true);
-- Phase 8 (0026): price versions and flags are reached only through functions.
insert into pricing_versions (vehicle_type, base_fare, per_km, per_min, min_fare) values ('truck', 1000, 300, 50, 2000);
-- Phase 8 (0027): the SMS outbox is reached only through functions.
insert into sms_outbox (phone, body, kind) values ('237690000000', 'lab', 'provider_approved');
-- Phase 8 (0028): incidents and their notes are reached only through functions.
insert into incidents (id, kind, description) values ('00000000-0000-4000-a000-000000004a01', 'other', 'lab');
insert into incident_notes (incident_id, body) values ('00000000-0000-4000-a000-000000004a01', 'lab');

-- ------------------------------------------------------------------ the matrix: who may see which rows
-- :uid = caller's user id, :pid = caller's provider id, :adm = admin with 2FA.
create temp table expect (tbl text primary key, pred text not null);
insert into expect values
  ('ai_conversations', 'false'), ('ai_messages', 'false'), ('availability', 'false'), ('booking_events', 'false'),
  ('guest_transfers', 'false'), ('push_subscriptions', 'false'), ('rate_limits', 'false'), ('rentals', 'false'),
  ('sos_alerts', 'false'), ('ratings', 'false'), ('vehicles', 'false'), ('services', 'false'),
  ('fraud_flags', 'false'), ('ledger_entries', 'false'), ('finance_settings', 'false'), ('finance_checks', 'false'),
  ('approval_requests', 'false'), ('admin_invites', 'false'), ('admin_roles', 'false'), ('ai_settings', 'false'),
  ('pricing_versions', 'false'), ('app_flags', 'false'), ('sms_outbox', 'false'), ('incidents', 'false'), ('incident_notes', 'false'),
  ('ai_knowledge', 'true'), ('cities', 'true'), ('pricing_rules', 'true'),
  ('audit_log', ':adm'), ('contact_reveals', ':adm'),
  ('booking_offers', 'provider_id = :pid or :adm'),
  ('payout_requests', 'provider_id = :pid or :adm'),
  ('wallet_ledger', 'provider_id = :pid or :adm'),
  ('bookings', 'passenger_user = :uid or provider_id = :pid or :adm'),
  ('notifications', 'user_id = :uid'),
  -- parcels: no direct read grant at all; senders and couriers use get_parcel() / my_parcels().
  ('parcels', 'false'),
  ('payments', 'booking_id in (select id from public.bookings where passenger_user = :uid) or :adm'),
  ('profiles', 'user_id = :uid or :adm'),
  ('provider_applications', 'user_id = :uid or :adm'),
  ('provider_documents', 'provider_id = :pid or :adm'),
  ('providers', 'owner_user_id = :uid or :adm'),
  ('rental_requests', 'customer_user = :uid or provider_id = :pid or :adm'),
  ('rental_vehicles', 'provider_id = :pid or :adm'),
  ('reviews', 'author = :uid or :adm'),
  ('rider_alerts', 'user_id = :uid');

select set_eq(
  $$ select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
        and c.oid not in (select objid from pg_depend where deptype = 'e') $$,
  $$ select tbl from expect $$,
  'the matrix covers every table (a new table must be added here with its access rule)');

create temp table empty_tables (tbl text);
do $$ declare e record; n int; begin
  for e in select tbl from expect loop
    execute format('select count(*) from public.%I', e.tbl) into n;
    if n = 0 then insert into empty_tables values (e.tbl); end if;
  end loop;
end $$;
select is_empty($$ select tbl from empty_tables $$, 'every table holds rows, so each denial below is real');

create temp table m (who text, tbl text, action text, ok boolean, detail text);

do $$
declare
  w record; e record; pred text; col text; exp text[]; act text[]; st text; allowed boolean; a text;
begin
  for w in select * from who order by name loop
    for e in select * from expect order by tbl loop
      pred := replace(replace(replace(e.pred,
                ':uid', coalesce(quote_literal(w.uid::text) || '::uuid', 'null::uuid')),
                ':pid', coalesce(quote_literal(w.pid::text) || '::uuid', 'null::uuid')),
                ':adm', w.adm::text);
      execute format('select coalesce(array_agg(ctid::text order by ctid::text), ''{}'') from public.%I where %s', e.tbl, pred) into exp;
      select attname into col from pg_attribute where attrelid = format('public.%I', e.tbl)::regclass and attnum > 0 and not attisdropped
         and attidentity = '' and attgenerated = '' order by attnum limit 1;

      -- SELECT as the caller. No table privilege at all also means "sees nothing".
      perform set_config('request.jwt.claims', w.claims::text, true);
      perform set_config('role', case when w.name = 'anon' then 'anon' else 'authenticated' end, true);
      st := null;
      begin
        execute format('select coalesce(array_agg(ctid::text order by ctid::text), ''{}'') from public.%I', e.tbl) into act;
      exception when insufficient_privilege then act := '{}'; st := sqlstate;
      end;
      perform set_config('role', 'postgres', true);
      insert into m values (w.name, e.tbl, 'select', act = exp,
        format('sees %s rows, the rule allows %s%s', cardinality(act), cardinality(exp), coalesce(' (' || st || ')', '')));

      -- INSERT / UPDATE / DELETE as the caller; any change is rolled back at once.
      allowed := false;
      foreach a in array array['insert', 'update', 'delete'] loop
        perform set_config('role', case when w.name = 'anon' then 'anon' else 'authenticated' end, true);
        begin
          if a = 'insert' then execute format('insert into public.%I default values', e.tbl);
          elsif a = 'update' then execute format('update public.%I set %I = %I', e.tbl, col, col);
          else execute format('delete from public.%I', e.tbl);
          end if;
          get diagnostics st = row_count;
          raise exception using errcode = 'P0B01', message = 'changed:' || st;
        exception
          when sqlstate 'P0B01' then st := sqlerrm;
          when others then st := sqlstate;
        end;
        perform set_config('role', 'postgres', true);
        insert into m values (w.name, e.tbl, a,
          case when allowed then st like 'changed:%' and st <> 'changed:0' else st in ('42501', 'changed:0') end,
          st);
      end loop;
    end loop;
  end loop;
end $$;

select ok(ok, format('%s · %s · %s%s', who, action, tbl, case when not ok then ' -> ' || detail else '' end))
  from m order by tbl, who, array_position(array['select', 'insert', 'update', 'delete'], action);

select is((select count(*)::int from m), (select count(*)::int * 4 * (select count(*)::int from who) from expect),
  'every cell of the matrix was tested');

-- ------------------------------------------------------------------ attacks (hardening plan, Phase 4 item 3)

-- 1. A user sets their own role, verification, status, rating, balance or commission.
set local role authenticated;
select set_config('request.jwt.claims', (select claims::text from who where name = 'rider_pending'), true);
select throws_ok($$ update profiles set role = 'admin' where user_id = auth.uid() $$, '42501', null, 'a user cannot make themselves admin');
select throws_ok($$ update providers set verification_status = 'approved' where owner_user_id = auth.uid() $$, '42501', null, 'a rider cannot approve themselves');
select throws_ok($$ update providers set rating_avg = 5, rating_count = 999 where owner_user_id = auth.uid() $$, '42501', null, 'a rider cannot set their own rating');
select throws_ok($$ update providers set earnings_xaf = 1000000 where owner_user_id = auth.uid() $$, '42501', null, 'a rider cannot set their own balance');
select throws_ok($$ update wallet_ledger set amount_xaf = 1000000 $$, '42501', null, 'nobody writes the wallet ledger');
select throws_ok($$ insert into payout_requests (provider_id, amount_xaf) values (my_provider_id(), 1000000) $$, '42501', null, 'a rider cannot create a payout');

-- 2. A pending or suspended rider goes online, appears in the directory, or accepts a trip.
select is(set_online(true, 4.578, 13.685), false, 'a pending rider cannot go online');
select is(accept_trip('00000000-0000-4000-a000-000000004202'), false, 'a pending rider cannot accept a trip');
select set_config('request.jwt.claims', (select claims::text from who where name = 'rider_suspended'), true);
select is(set_online(true, 4.578, 13.685), false, 'a suspended rider cannot go online');
select is(accept_trip('00000000-0000-4000-a000-000000004202'), false, 'a suspended rider cannot accept a trip');
reset role;
select is((select count(*)::int from providers where id in ('00000000-0000-4000-a000-000000004106', '00000000-0000-4000-a000-000000004107') and is_online), 0,
  'pending and suspended riders are still offline');
select is((select status::text from bookings where id = '00000000-0000-4000-a000-000000004202'), 'requested', 'the trip is still unassigned');

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select is_empty($$ select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') i
                    where (i ->> 'id')::uuid in ('00000000-0000-4000-a000-000000004106', '00000000-0000-4000-a000-000000004107') $$,
  'pending and suspended riders are not in the directory');
select ok(get_public_provider('00000000-0000-4000-a000-000000004106') is null and get_public_provider('00000000-0000-4000-a000-000000004107') is null,
  'pending and suspended rider profiles are not public');

-- 3. A customer reads another person's trip, phone number, location or documents.
set local role authenticated;
select set_config('request.jwt.claims', (select claims::text from who where name = 'customer_b'), true);
select ok(get_trip('00000000-0000-4000-a000-000000004201') is null, 'customer B cannot read customer A''s trip');
select ok(get_trip('00000000-0000-4000-a000-000000004202') is not null, 'control: customer B reads their own trip');
select set_config('request.jwt.claims', (select claims::text from who where name = 'guest'), true);
select ok(get_trip('00000000-0000-4000-a000-000000004201') is null, 'a guest cannot read someone else''s trip (finding P4-1)');
select set_config('request.jwt.claims', (select claims::text from who where name = 'rider_offline'), true);
select ok(get_trip('00000000-0000-4000-a000-000000004201') is null, 'another rider cannot read a trip assigned to someone else');
select set_config('request.jwt.claims', (select claims::text from who where name = 'customer_b'), true);
select ok(get_parcel('00000000-0000-4000-a000-000000004301') is null, 'customer B cannot read customer A''s parcel');
select ok(get_rental_request('00000000-0000-4000-a000-000000004501') is null, 'customer B cannot read customer A''s rental');
select is_empty($$ select 1 from profiles where user_id <> auth.uid() $$, 'customer B sees no other profile, so no other phone number');
select is_empty($$ select 1 from storage.objects where bucket_id = 'provider-docs' $$, 'customer B sees no identity document');
select set_config('request.jwt.claims', (select claims::text from who where name = 'rider_pending'), true);
select is((select count(*)::int from storage.objects where bucket_id = 'provider-docs'), 1, 'control: the owner does see their own document');
select set_config('request.jwt.claims', (select claims::text from who where name = 'admin'), true);
select is_empty($$ select 1 from storage.objects where bucket_id = 'provider-docs' $$,
  'an admin cannot read identity documents directly (only a logged, watermarked view)');
select set_config('request.jwt.claims', (select claims::text from who where name = 'customer_b'), true);
select ok(get_public_provider('00000000-0000-4000-a000-000000004105') -> 'last_location' = 'null'::jsonb,
  'an offline rider''s last position is not shown');
select ok((select (i ->> 'distance_m') is null from jsonb_array_elements(search_providers(p_lat => 4.5774, p_lng => 13.6846, p_limit => 60) -> 'items') i
            where (i ->> 'id')::uuid = '00000000-0000-4000-a000-000000004105'),
  'search gives no distance to an offline rider');
select is(get_public_provider('00000000-0000-4000-a000-000000004104') -> 'last_location' ->> 'lat', '4.581',
  'a live rider''s position is rounded to about 100 m');

-- 4. A user changes user_id to take over a row.
select throws_ok($$ update bookings set passenger_user = auth.uid() where id = '00000000-0000-4000-a000-000000004201' $$, '42501', null,
  'customer B cannot take over customer A''s trip');
select throws_ok($$ update parcels set sender_user = auth.uid() $$, '42501', null, 'customer B cannot take over a parcel');
select throws_ok($$ update rental_requests set customer_user = auth.uid() $$, '42501', null, 'customer B cannot take over a rental');
select is(redeem_guest_transfer('wrong-code'), 0, 'a wrong transfer code moves nothing');
reset role;
select is((select passenger_user from bookings where id = '00000000-0000-4000-a000-000000004203'), '00000000-0000-4000-a000-000000004003'::uuid,
  'the guest''s trip still belongs to the guest');

-- 5. An anonymous visitor lists all phone numbers, plates or profiles.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select is_empty($$ select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') i
                    where i ->> 'phone' is not null or i ->> 'whatsapp' is not null or i -> 'vehicle' ? 'plate' $$,
  'the directory gives visitors no phone, WhatsApp or plate');
select ok(jsonb_array_length(list_rentals()) > 0, 'control: visitors do see rental listings');
select is_empty($$ select 1 from jsonb_array_elements(list_rentals()) v where v ? 'plate' $$, 'rental listings give visitors no plate');
select is((search_providers(p_query => 'LT 004') ->> 'total')::int, 0, 'the directory cannot be searched by plate');
select is_empty($$ select 1 from profiles $$, 'visitors read no profiles');
select is_empty($$ select 1 from rental_vehicles $$, 'visitors cannot list rental vehicles (and their plates) from the table');

-- 6. A guest session gets the rights of a full account.
set local role authenticated;
select set_config('request.jwt.claims', (select claims::text from who where name = 'guest'), true);
select is_empty($$ select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') i where i ->> 'phone' is not null $$,
  'a guest sees no provider phone numbers');
select throws_ok($$ select register_profile('customer', 'Guest Person') $$, '28000', null, 'a guest cannot create a profile without signing up');
select throws_ok($$ select rate_transaction('trip', '00000000-0000-4000-a000-000000004203', 5) $$, '28000', null, 'a guest cannot post a review');
select throws_ok($$ select reveal_provider_contact('00000000-0000-4000-a000-000000004104') $$, '28000', null, 'a guest cannot get a provider''s number');

-- 7. Phone numbers are released one at a time (plan item 6): never in lists, only on request,
--    rate-limited and logged.
select ok(not has_function_privilege('anon', 'public.reveal_provider_contact(uuid)', 'execute'), 'visitors cannot ask for a number');
select set_config('request.jwt.claims', (select claims::text from who where name = 'customer_a'), true);
select is_empty($$ select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') i
                    where i ->> 'phone' is not null or i ->> 'whatsapp' is not null $$,
  'a registered customer gets no numbers in the directory');
select is(get_public_provider('00000000-0000-4000-a000-000000004104') ->> 'has_phone', 'true', 'the directory says the rider can be called');
select is(reveal_provider_contact('00000000-0000-4000-a000-000000004104') ->> 'phone', '+237600004104', 'a registered customer gets one rider''s number on request');
select ok(reveal_provider_contact('00000000-0000-4000-a000-000000004106') is null, 'no number for a rider who is not approved');
select throws_like($$ select count(reveal_provider_contact('00000000-0000-4000-a000-000000004104')) from generate_series(1, 25) $$, '%rate limit reached%',
  'numbers stop after 20 requests an hour');
select is_empty($$ select 1 from contact_reveals $$, 'a customer cannot read the release log');
reset role;
select is((select count(*)::int from contact_reveals where user_id = '00000000-0000-4000-a000-000000004001'
            and provider_id = '00000000-0000-4000-a000-000000004104' and created_at = now()), 1,
  'the release is logged');
set local role authenticated;

-- The passenger of an accepted trip does get the rider's plate.
select set_config('request.jwt.claims', (select claims::text from who where name = 'customer_a'), true);
select is(get_trip('00000000-0000-4000-a000-000000004201') -> 'provider' -> 'vehicle' ->> 'plate', 'LT 004 AA',
  'the passenger of an accepted trip sees the plate');
reset role;

-- ------------------------------------------------------------------ constraints and status changes
select throws_ok($$ update bookings set status = 'requested' where id = '00000000-0000-4000-a000-000000004204' $$, '23514', null,
  'a completed trip cannot be reopened');
select throws_ok($$ update bookings set status = 'completed' where id = '00000000-0000-4000-a000-000000004202' $$, '23514', null,
  'a requested trip cannot jump to completed');
select throws_ok($$ update parcels set status = 'delivered' where id = '00000000-0000-4000-a000-000000004302' $$, '23514', null,
  'a requested parcel cannot jump to delivered');
select throws_ok($$ update rental_requests set status = 'completed' where id = '00000000-0000-4000-a000-000000004501' $$, '23514', null,
  'a requested rental cannot jump to completed');
select lives_ok($$ update bookings set status = 'arriving' where id = '00000000-0000-4000-a000-000000004201' $$, 'accepted -> arriving is allowed');
select throws_ok($$ update bookings set fare_estimate_xaf = -1 where id = '00000000-0000-4000-a000-000000004202' $$, '23514', null, 'no negative fare');
select throws_ok($$ update providers set lat = 91 where id = '00000000-0000-4000-a000-000000004104' $$, '23514', null, 'no impossible coordinates');
select throws_ok($$ insert into payments (booking_id, amount_xaf) values ('00000000-0000-4000-a000-000000004201', 0) $$, '23514', null, 'no zero payment');

select * from finish();
rollback;
