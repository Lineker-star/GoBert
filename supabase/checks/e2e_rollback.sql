-- End-to-end test of the GoBert v2 database API against a real project.
-- Impersonates users by setting the JWT claims PostgREST would set, runs every flow
-- through the real RPCs as role `authenticated`, and ALWAYS ends with an exception so
-- the whole transaction rolls back (nothing is left behind).
--   supabase db query --remote=<ref> --yes -f supabase/checks/e2e_rollback.sql
do $$
declare
  c uuid := gen_random_uuid();   -- registered customer
  g uuid := gen_random_uuid();   -- anonymous guest
  r uuid := gen_random_uuid();   -- rider
  r2 uuid := gen_random_uuid();  -- second rider (race)
  b uuid := gen_random_uuid();   -- business
  a uuid := gen_random_uuid();   -- admin
  out text := '';
  n int := 0;
  fails int := 0;
  rp uuid; r2p uuid; bp uuid; trip uuid; trip2 uuid; veh uuid; rent uuid; parcel uuid; code text; otp text;
  j jsonb; k jsonb; ok boolean; cnt int; msg text; trip3 uuid; parcel2 uuid; rev uuid; tok text;
  docs_r jsonb := '[{"type":"id_card","name":"a","size":1,"data_url":"","storage_path":"x/a.jpg"},{"type":"license","name":"b","size":1,"data_url":"","storage_path":"x/b.jpg"},{"type":"registration","name":"c","size":1,"data_url":"","storage_path":"x/c.jpg"}]';
  docs_b jsonb := '[{"type":"business_registration","name":"a","size":1,"data_url":"","storage_path":"x/a.jpg"},{"type":"manager_id","name":"b","size":1,"data_url":"","storage_path":"x/b.jpg"}]';
begin
  -- ---------------------------------------------------------------- fixtures (as postgres)
  insert into auth.users (instance_id, id, aud, role, email, phone, is_anonymous, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', c, 'authenticated', 'authenticated', 'e2e-c@gobert.test', null, false, now(), now()),
         ('00000000-0000-0000-0000-000000000000', g, 'authenticated', 'authenticated', null, null, true, now(), now()),
         ('00000000-0000-0000-0000-000000000000', r, 'authenticated', 'authenticated', null, '237690990001', false, now(), now()),
         ('00000000-0000-0000-0000-000000000000', r2, 'authenticated', 'authenticated', null, '237690990002', false, now(), now()),
         ('00000000-0000-0000-0000-000000000000', b, 'authenticated', 'authenticated', 'e2e-b@gobert.test', null, false, now(), now()),
         ('00000000-0000-0000-0000-000000000000', a, 'authenticated', 'authenticated', 'e2e-a@gobert.test', null, false, now(), now());
  insert into profiles (user_id, role, full_name) values (a, 'admin', 'E2E Admin');
  insert into admin_roles (user_id, role) values (a, 'super_admin');
  insert into storage.objects (bucket_id, name, owner)
  select 'public-media', u::text || '/' || f || '.jpg', u from unnest(array[r, b, c]) u, unnest(array['photo-1', 'photo-2', 'photo-3']) f;

  select decrypted_secret into tok from vault.decrypted_secrets where name = 'push_dispatch_secret';
  execute 'set local role authenticated';

  -- helper: switch identity
  -- (claims are read by auth.uid() / auth.jwt())
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);

  -- ================================================================ rider onboarding
  j := register_profile('rider', 'E2E Rider', null, 'Bertoua', 'fr');
  n := n + 1; if j ->> 'role' <> 'rider' then fails := fails + 1; out := out || ' FAIL:rider-profile'; end if;
  perform save_application(1, jsonb_build_object('kind', 'rider', 'full_name', 'E2E Rider', 'phone', '+237690990001', 'vehicle_type', 'moto'));
  begin
    perform submit_application();
    fails := fails + 1; out := out || ' FAIL:incomplete-accepted';
  exception when others then
    get stacked diagnostics msg = pg_exception_detail;
    n := n + 1; if msg not like '%plate%' or msg not like '%city%' or msg not like '%profile_photo%' or msg not like '%photos%' then fails := fails + 1; out := out || ' FAIL:missing-list(' || msg || ')'; end if;
  end;
  perform save_application(5, jsonb_build_object('brand', 'Sanya', 'model', 'SY125', 'plate', 'ES 990 E2', 'documents', docs_r,
     'services', '[{"type":"moto","title_fr":"moto","title_en":"moto","base_price_xaf":300,"zones":["Bertoua"]}]'::jsonb));
  -- someone else's file, a missing file and a link to another site are not photos
  perform save_application(5, jsonb_build_object('city', 'Yaoundé', 'profile_photo', b::text || '/photo-1.jpg',
     'photos', jsonb_build_array('https://evil.example/x.jpg', r::text || '/missing.jpg')));
  begin
    perform submit_application();
    fails := fails + 1; out := out || ' FAIL:foreign-photo';
  exception when others then
    get stacked diagnostics msg = pg_exception_detail;
    n := n + 1; if not coalesce((msg = 'profile_photo,photos'), false) then fails := fails + 1; out := out || ' FAIL:photo-check'; end if;
  end;
  perform save_application(5, jsonb_build_object('profile_photo', r::text || '/photo-1.jpg', 'photos', jsonb_build_array(r::text || '/photo-2.jpg')));
  j := submit_application(); rp := (j ->> 'id')::uuid;
  n := n + 1; if not coalesce((j ->> 'city' = 'Yaoundé' and j ->> 'photo' = r::text || '/photo-1.jpg' and jsonb_array_length(j -> 'photos') = 1), false) then fails := fails + 1; out := out || ' FAIL:media-saved'; end if;
  n := n + 1; if not coalesce((abs((j -> 'last_location' ->> 'lat')::numeric - 3.87) < 0.1), false) then fails := fails + 1; out := out || ' FAIL:placed-in-own-town'; end if;
  begin perform update_profile(null, null, 'Atlantis'); fails := fails + 1; out := out || ' FAIL:unknown-city'; exception when others then n := n + 1; end;
  perform update_profile(null, null, 'Bertoua');
  n := n + 1; if not coalesce((my_account()::text like '%Bertoua%'), false) then fails := fails + 1; out := out || ' FAIL:city-updated'; end if;
  n := n + 1; if j ->> 'verification_status' <> 'pending' then fails := fails + 1; out := out || ' FAIL:pending'; end if;
  n := n + 1; if set_online(true, 4.5776, 13.6848) then fails := fails + 1; out := out || ' FAIL:pending-online'; end if;

  -- self-approval must be impossible: refused outright (no write right) or 0 rows (no write policy)
  begin
    update providers set verification_status = 'approved' where id = rp;
    get diagnostics cnt = row_count;
  exception when insufficient_privilege then cnt := 0;
  end;
  n := n + 1; if cnt <> 0 then fails := fails + 1; out := out || ' FAIL:self-approve'; end if;
  -- self-promotion to admin must be impossible
  begin
    update profiles set role = 'admin' where user_id = r;
    get diagnostics cnt = row_count;
  exception when insufficient_privilege then cnt := 0;
  end;
  n := n + 1; if cnt <> 0 then fails := fails + 1; out := out || ' FAIL:self-admin'; end if;

  -- invisible to the public while pending
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  n := n + 1; if exists (select 1 from jsonb_array_elements(list_public_providers()) e where (e ->> 'id')::uuid = rp) then fails := fails + 1; out := out || ' FAIL:pending-visible'; end if;

  -- ================================================================ admin needs 2FA
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  begin
    perform admin_decide(rp, 'approve', null);
    fails := fails + 1; out := out || ' FAIL:admin-without-2fa';
  exception when others then n := n + 1;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  begin
    perform admin_decide(rp, 'reject', '');
    fails := fails + 1; out := out || ' FAIL:reject-without-reason';
  exception when others then n := n + 1;
  end;
  n := n + 1; if not admin_decide(rp, 'approve', null) then fails := fails + 1; out := out || ' FAIL:approve'; end if;
  n := n + 1; if (admin_overview() -> 'overview' ->> 'approved')::int < 1 then fails := fails + 1; out := out || ' FAIL:overview'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  j := update_provider_media(r::text || '/photo-3.jpg', jsonb_build_array(r::text || '/photo-2.jpg'));
  n := n + 1; if not coalesce((j ->> 'photo' = r::text || '/photo-1.jpg' and j -> 'pending_media' ->> 'photo' = r::text || '/photo-3.jpg'), false) then fails := fails + 1; out := out || ' FAIL:media-held'; end if;
  n := n + 1; if not coalesce((can_upload_media(r::text || '/abc-1.jpg') and not can_upload_media(b::text || '/abc-1.jpg') and not can_upload_media(r::text || '/x.svg')), false) then fails := fails + 1; out := out || ' FAIL:upload-rule'; end if;
  n := n + 1; if not coalesce((media_in_use(r::text || '/photo-1-thumb.jpg') and not media_in_use(r::text || '/none.jpg')), false) then fails := fails + 1; out := out || ' FAIL:in-use'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  n := n + 1; if not coalesce((get_public_provider(rp) ->> 'photo' = r::text || '/photo-1.jpg' and get_public_provider(rp) -> 'pending_media' = 'null'::jsonb), false) then fails := fails + 1; out := out || ' FAIL:public-keeps-old-photo'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  perform admin_update_provider(rp, jsonb_build_object('kind', 'rider', 'full_name', 'E2E Rider', 'phone', '+237690990001', 'city', 'Bertoua', 'vehicle_type', 'moto',
     'brand', 'Sanya', 'model', 'SY125', 'plate', 'ES 990 E2', 'bio', 'ok', 'services', '[{"type":"moto","title_fr":"moto","title_en":"moto","base_price_xaf":300,"zones":[]}]'::jsonb));
  n := n + 1; if (get_public_provider(rp) -> 'pending_media') = 'null'::jsonb then fails := fails + 1; out := out || ' FAIL:admin-edit-drops-pending'; end if;
  n := n + 1; if (admin_counts() ->> 'media')::int < 1 or jsonb_array_length(admin_queue(p_media => true)) < 1 then fails := fails + 1; out := out || ' FAIL:media-queue'; end if;
  n := n + 1; if not coalesce((admin_review_media(rp, true)), false) then fails := fails + 1; out := out || ' FAIL:media-approve'; end if;
  n := n + 1; if not coalesce((get_public_provider(rp) ->> 'photo' = r::text || '/photo-3.jpg'), false) then fails := fails + 1; out := out || ' FAIL:new-photo-live'; end if;
  j := admin_set_media(rp, r::text || '/photo-3.jpg', '[]');
  n := n + 1; if jsonb_array_length(j -> 'photos') <> 0 or j ->> 'photo' is null then fails := fails + 1; out := out || ' FAIL:admin-remove-photo'; end if;
  j := admin_set_media(rp, r::text || '/photo-3.jpg', jsonb_build_array(r::text || '/photo-2.jpg', b::text || '/photo-1.jpg'));
  n := n + 1; if jsonb_array_length(j -> 'photos') <> 1 then fails := fails + 1; out := out || ' FAIL:admin-media-owner'; end if;

  -- second rider, created and approved directly by the admin (claimed later by phone)
  j := admin_create_provider('rider', jsonb_build_object('full_name', 'E2E Rider Two', 'phone', '+237690990002', 'vehicle_type', 'moto', 'plate', 'ES 991 E2',
       'services', '[{"type":"moto","title_fr":"moto","title_en":"moto","base_price_xaf":300,"zones":["Bertoua"]}]'::jsonb), true);
  r2p := (j ->> 'id')::uuid;
  n := n + 1; if j ->> 'verification_status' <> 'approved' then fails := fails + 1; out := out || ' FAIL:admin-create'; end if;

  -- ================================================================ riders online
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not set_online(true, 4.5776, 13.6848) then fails := fails + 1; out := out || ' FAIL:approved-online'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r2, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  j := register_profile('rider', 'E2E Rider Two', null, 'Bertoua', 'fr');   -- claims the admin-created provider
  n := n + 1; if (j ->> 'provider_id')::uuid is distinct from r2p then fails := fails + 1; out := out || ' FAIL:claim-by-phone'; end if;
  perform set_online(true, 4.5777, 13.6849);

  -- ================================================================ push notifications
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  begin perform save_push_subscription('https://evil.example/fcm.googleapis.com/aaaaaaaaaaaaaaaa', repeat('A', 87), repeat('B', 22)); fails := fails + 1; out := out || ' FAIL:push-any-host'; exception when others then n := n + 1; end;
  begin perform save_push_subscription('https://fcm.googleapis.com.evil.example/aaaaaaaaaaaaaaa', repeat('A', 87), repeat('B', 22)); fails := fails + 1; out := out || ' FAIL:push-lookalike-host'; exception when others then n := n + 1; end;
  n := n + 1; if not save_push_subscription('https://fcm.googleapis.com/fcm/send/e2e-rider-one', repeat('A', 87), repeat('B', 22)) then fails := fails + 1; out := out || ' FAIL:push-save'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r2, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  perform save_push_subscription('https://fcm.googleapis.com/fcm/send/e2e-rider-two', repeat('A', 87), repeat('B', 22));
  n := n + 1; if remove_push_subscription('https://fcm.googleapis.com/fcm/send/e2e-rider-one') then fails := fails + 1; out := out || ' FAIL:push-remove-other'; end if;
  begin perform push_targets(tok, 'trip', gen_random_uuid()); fails := fails + 1; out := out || ' FAIL:push-targets-open'; exception when insufficient_privilege then n := n + 1; end;
  begin execute 'select 1 from push_subscriptions'; fails := fails + 1; out := out || ' FAIL:push-table-open'; exception when insufficient_privilege then n := n + 1; end;

  -- ================================================================ guest books without an account
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  j := estimate_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto');
  n := n + 1; if (j ->> 'fare_estimate_xaf')::int <= 0 then fails := fails + 1; out := out || ' FAIL:estimate'; end if;
  -- Booking goes through a signed quote (create_trip, which priced a caller's distance, is retired in 0024).
  j := create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id', '{"lat":4.5776,"lng":13.6848,"label":"Centre"}', '{"lat":4.5895,"lng":13.6963,"label":"Mokolo"}', 'orange_money', null, '+237699123456', 'e2e');
  trip := (j ->> 'id')::uuid;
  n := n + 1; if j ->> 'status' <> 'requested' or j ->> 'payment_method' <> 'orange_money' then fails := fails + 1; out := out || ' FAIL:create-trip'; end if;
  execute 'reset role';
  k := push_targets(tok, 'trip', trip);
  n := n + 1; if jsonb_array_length(k -> 'subs') <> 2 or k::text like '%699123456%' then fails := fails + 1; out := out || ' FAIL:push-trip-targets'; end if;
  begin perform push_targets(repeat('0', 64), 'trip', trip); fails := fails + 1; out := out || ' FAIL:push-wrong-token'; exception when insufficient_privilege then n := n + 1; end;
  begin perform push_targets(null, 'trip', trip); fails := fails + 1; out := out || ' FAIL:push-null-token'; exception when insufficient_privilege then n := n + 1; end;
  execute 'set local role authenticated';
  n := n + 1; if not coalesce(((estimate_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 1) ->> 'distance_m')::int >= 1800), false) then fails := fails + 1; out := out || ' FAIL:fare-not-tamperable'; end if;
  n := n + 1; if not coalesce((j ->> 'city' = 'Bertoua'), false) then fails := fails + 1; out := out || ' FAIL:trip-city'; end if;
  begin perform create_trip_quoted('none', '{"lat":48.85,"lng":2.35}', '{"lat":48.86,"lng":2.36}'); fails := fails + 1; out := out || ' FAIL:outside-area'; exception when others then n := n + 1; end;
  n := n + 1; if not coalesce((jsonb_array_length(list_cities()) >= 95), false) then fails := fails + 1; out := out || ' FAIL:cities'; end if;
  n := n + 1; if not coalesce((jsonb_array_length(nearby_riders(4.5776, 13.6848)) >= 2 and not exists (select 1 from jsonb_array_elements(nearby_riders(3.87, 11.52)) e where (e ->> 'id')::uuid = rp)), false) then fails := fails + 1; out := out || ' FAIL:nearby-riders'; end if;
  n := n + 1; if not coalesce(((search_providers('Bertoua', 'moto', 'rider') ->> 'total')::int >= 2 and (search_providers('Kribi') ->> 'total')::int = 0 and jsonb_array_length(search_providers(p_limit => 1) -> 'items') = 1), false) then fails := fails + 1; out := out || ' FAIL:search'; end if;
  -- guests never get phone numbers and cannot see offers
  n := n + 1; if exists (select 1 from jsonb_array_elements(list_public_providers()) e where e ->> 'phone' is not null) then fails := fails + 1; out := out || ' FAIL:guest-sees-phone'; end if;
  begin
    perform provider_offers(rp);
    fails := fails + 1; out := out || ' FAIL:guest-offers';
  exception when others then n := n + 1;
  end;

  -- ================================================================ dispatch: single winner
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  j := incoming_requests();
  n := n + 1; if not exists (select 1 from jsonb_array_elements(j) e where (e ->> 'id')::uuid = trip and e ->> 'passenger_phone' like '%•••%') then fails := fails + 1; out := out || ' FAIL:incoming-masked'; end if;
  n := n + 1; if not accept_trip(trip) then fails := fails + 1; out := out || ' FAIL:accept'; end if;
  execute 'reset role';
  n := n + 1; if push_targets(tok, 'trip', trip) is not null then fails := fails + 1; out := out || ' FAIL:push-after-accept'; end if;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', r2, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if accept_trip(trip) then fails := fails + 1; out := out || ' FAIL:double-accept'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  j := get_trip(trip);
  n := n + 1; if j ->> 'provider_phone' is null or (j -> 'provider' ->> 'id')::uuid <> rp then fails := fails + 1; out := out || ' FAIL:reveal-after-accept'; end if;

  n := n + 1; if not coalesce(((j -> 'provider' -> 'last_location' ->> 'lat') = '4.5776' and (get_public_provider(rp) -> 'last_location' ->> 'lat') = '4.578'), false) then fails := fails + 1; out := out || ' FAIL:position-privacy'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if set_trip_status(trip, 'completed') then fails := fails + 1; out := out || ' FAIL:skip-states'; end if;
  perform set_trip_status(trip, 'arriving'); perform set_trip_status(trip, 'in_progress');
  n := n + 1; if not set_trip_status(trip, 'completed') then fails := fails + 1; out := out || ' FAIL:complete'; end if;

  -- guests must sign in to rate
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  begin
    perform rate_trip(trip, 5, 'x');
    fails := fails + 1; out := out || ' FAIL:guest-rated';
  exception when others then n := n + 1;
  end;
  -- guest → account: trips move over with a one-time code
  code := create_guest_transfer();
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  perform register_profile('customer', 'E2E Customer', 'e2e-c@gobert.test', 'Bertoua', 'fr');
  n := n + 1; if redeem_guest_transfer(code) < 1 then fails := fails + 1; out := out || ' FAIL:guest-transfer'; end if;
  n := n + 1; if not rate_trip(trip, 5, 'Très bien, appelez 699 12 34 56 ou http://x.cm') then fails := fails + 1; out := out || ' FAIL:rate'; end if;
  n := n + 1; if exists (select 1 from jsonb_array_elements(list_public_providers()) e where (e ->> 'id')::uuid = rp and (e ->> 'rating_count')::int <> 1) then fails := fails + 1; out := out || ' FAIL:rating-count'; end if;
  n := n + 1; if (provider_offers(rp) -> 'provider' ->> 'phone') is not null then fails := fails + 1; out := out || ' FAIL:phone-in-listing'; end if;
  n := n + 1; if (reveal_provider_contact(rp) ->> 'phone') is null then fails := fails + 1; out := out || ' FAIL:registered-reveals-phone'; end if;

  j := provider_reviews(rp);
  n := n + 1; if not coalesce(((j ->> 'total')::int = 1 and j -> 'breakdown' ->> '5' = '1' and j -> 'items' -> 0 ->> 'author' = 'E2E C.'), false) then fails := fails + 1; out := out || ' FAIL:public-review'; end if;
  n := n + 1; if not coalesce((j -> 'items' -> 0 ->> 'comment' not like '%699%' and j -> 'items' -> 0 ->> 'comment' not like '%x.cm%'), false) then fails := fails + 1; out := out || ' FAIL:review-masked'; end if;
  ok := rate_transaction('trip', trip, 3, 'modifié');
  n := n + 1; if not coalesce((ok and (provider_reviews(rp) ->> 'total')::int = 1 and (provider_reviews(rp) ->> 'average')::numeric = 3), false) then fails := fails + 1; out := out || ' FAIL:review-edit'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r2, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((not rate_transaction('trip', trip, 1, 'x')), false) then fails := fails + 1; out := out || ' FAIL:stranger-rates'; end if;
  begin perform admin_reviews(); fails := fails + 1; out := out || ' FAIL:admin-reviews-closed'; exception when others then n := n + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  select (e ->> 'id')::uuid into rev from jsonb_array_elements(admin_reviews()) e where (e ->> 'provider_id')::uuid = rp;
  ok := admin_hide_review(rev, true, 'test');
  n := n + 1; if not coalesce((ok and (provider_reviews(rp) ->> 'total')::int = 0 and (get_public_provider(rp) ->> 'rating_count')::int = 0), false) then fails := fails + 1; out := out || ' FAIL:review-hide'; end if;
  ok := admin_hide_review(rev, false);
  n := n + 1; if not coalesce((ok and (get_public_provider(rp) ->> 'rating_count')::int = 1), false) then fails := fails + 1; out := out || ' FAIL:review-show'; end if;

  -- ================================================================ direct request, own trips
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  trip2 := (create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto') ->> 'quote_id', '{"lat":4.5776,"lng":13.6848,"label":"A"}', '{"lat":4.5895,"lng":13.6963,"label":"B"}', p_rider => r2p) ->> 'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((not exists (select 1 from jsonb_array_elements(incoming_requests()) e where (e ->> 'id')::uuid = trip2) and not accept_trip(trip2)), false) then fails := fails + 1; out := out || ' FAIL:direct-exclusive'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r2, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((exists (select 1 from jsonb_array_elements(incoming_requests()) e where (e ->> 'id')::uuid = trip2 and (e ->> 'direct')::boolean)), false) then fails := fails + 1; out := out || ' FAIL:direct-seen'; end if;
  execute 'reset role';
  k := push_targets(tok, 'trip', trip2);
  n := n + 1; if jsonb_array_length(k -> 'subs') <> 1 or k -> 'subs' -> 0 ->> 'endpoint' not like '%rider-two' or not (k ->> 'reopens')::boolean then fails := fails + 1; out := out || ' FAIL:push-direct-only'; end if;
  execute 'set local role authenticated';
  perform decline_trip(trip2);
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((accept_trip(trip2)), false) then fails := fails + 1; out := out || ' FAIL:direct-opens-after-decline'; end if;
  perform set_trip_status(trip2, 'cancelled');
  trip3 := (create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto') ->> 'quote_id', '{"lat":4.5776,"lng":13.6848,"label":"A"}', '{"lat":4.5895,"lng":13.6963,"label":"B"}') ->> 'id')::uuid;
  n := n + 1; if not coalesce((not accept_trip(trip3)), false) then fails := fails + 1; out := out || ' FAIL:own-trip'; end if;
  perform set_trip_status(trip3, 'cancelled');

  -- ================================================================ business: rentals + express
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  perform register_profile('business', 'E2E Manager', 'e2e-b@gobert.test', 'Bertoua', 'fr');
  perform save_application(5, jsonb_build_object('kind', 'business', 'full_name', 'E2E Manager', 'phone', '+237677990001',
     'city', 'Bertoua', 'profile_photo', b::text || '/photo-1.jpg', 'photos', jsonb_build_array(b::text || '/photo-2.jpg'),
     'business_name', 'E2E Location', 'business_type', 'car_rental', 'tax_id', 'M0E2E', 'registration_number', 'RC/BTA/E2E', 'documents', docs_b,
     'services', '[{"type":"rent","title_fr":"rent","title_en":"rent","base_price_xaf":15000,"zones":["Bertoua"]},{"type":"express","title_fr":"express","title_en":"express","base_price_xaf":500,"zones":["Bertoua"]}]'::jsonb,
     'fleet', '[{"type":"car","brand":"Toyota","model":"Prado","plate":"ES 100 E2","price_per_day_xaf":40000,"price_per_hour_xaf":6000,"deposit_xaf":80000,"with_driver":true,"seats":7}]'::jsonb));
  j := submit_application(); bp := (j ->> 'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if exists (select 1 from jsonb_array_elements(list_rentals()) e where (e ->> 'provider_id')::uuid = bp) then fails := fails + 1; out := out || ' FAIL:fleet-visible-pending'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  perform admin_decide(bp, 'approve', null);
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  select (e ->> 'id')::uuid into veh from jsonb_array_elements(list_rentals()) e where (e ->> 'provider_id')::uuid = bp;
  n := n + 1; if veh is null then fails := fails + 1; out := out || ' FAIL:fleet-after-approve'; end if;
  n := n + 1; if not coalesce((get_public_provider(bp)::text not like '%M0E2E%' and get_public_provider(bp)::text not like '%RC/BTA/E2E%'), false) then fails := fails + 1; out := out || ' FAIL:tax-id-private'; end if;
  n := n + 1; if not coalesce((exists (select 1 from jsonb_array_elements(list_rentals('Bertoua', bp)) e where e ->> 'city' = 'Bertoua') and not exists (select 1 from jsonb_array_elements(list_rentals('Douala')) e where (e ->> 'provider_id')::uuid = bp)), false) then fails := fails + 1; out := out || ' FAIL:rentals-by-city'; end if;
  j := create_rental_request(veh, 'E2E Customer', '+237699123456', current_date + 1, current_date + 2, true);
  rent := (j ->> 'id')::uuid;
  n := n + 1; if (j ->> 'total_xaf')::int <> 80000 then fails := fails + 1; out := out || ' FAIL:rental-total'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if respond_rental(rent, true) then fails := fails + 1; out := out || ' FAIL:other-provider-responds'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not respond_rental(rent, true) then fails := fails + 1; out := out || ' FAIL:respond'; end if;
  begin perform remove_fleet_vehicle(veh); fails := fails + 1; out := out || ' FAIL:remove-while-booked'; exception when others then n := n + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  begin perform create_rental_request(veh, 'E2E', '+237699123456', current_date + 2, current_date + 3, false); fails := fails + 1; out := out || ' FAIL:double-booking'; exception when others then n := n + 1; end;
  n := n + 1; if not coalesce((not rate_transaction('rental', rent, 5)), false) then fails := fails + 1; out := out || ' FAIL:rate-before-end'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  perform set_rental_status(rent, 'active'); perform set_rental_status(rent, 'completed');
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((exists (select 1 from jsonb_array_elements(pending_reviews()) e where (e ->> 'id')::uuid = rent)), false) then fails := fails + 1; out := out || ' FAIL:pending-review'; end if;
  ok := rate_transaction('rental', rent, 4, 'ok');
  n := n + 1; if not coalesce((ok and (get_rental_request(rent) ->> 'rating')::int = 4 and (provider_reviews(bp) ->> 'total')::int = 1), false) then fails := fails + 1; out := out || ' FAIL:rate-rental'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((remove_fleet_vehicle(veh)), false) then fails := fails + 1; out := out || ' FAIL:remove-vehicle'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((get_rental_request(rent) ->> 'vehicle_label' = 'Toyota Prado'), false) then fails := fails + 1; out := out || ' FAIL:rental-history-kept'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  j := create_parcel('{"sender_name":"E2E","sender_phone":"+237699123456","receiver_name":"Bob","receiver_phone":"+237699000777","pickup":{"lat":4.5776,"lng":13.6848,"label":"Centre"},"dropoff":{"lat":4.5895,"lng":13.6963,"label":"Mokolo"},"size":"small"}');
  parcel := (j ->> 'id')::uuid; otp := j ->> 'otp';
  n := n + 1; if otp is null then fails := fails + 1; out := out || ' FAIL:sender-otp'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if exists (select 1 from jsonb_array_elements(provider_parcels()) e where (e ->> 'id')::uuid = parcel and e ->> 'otp' is not null) then fails := fails + 1; out := out || ' FAIL:courier-sees-otp'; end if;
  n := n + 1; if not coalesce((exists (select 1 from jsonb_array_elements(provider_parcels()) e where (e ->> 'id')::uuid = parcel and e ->> 'receiver_phone' like '%•••%' and e ->> 'sender_phone' like '%•••%')), false) then fails := fails + 1; out := out || ' FAIL:parcel-contacts-masked'; end if;
  parcel2 := (create_parcel('{"sender_name":"Own","sender_phone":"+237677990001","receiver_name":"Bob","receiver_phone":"+237699000777","pickup":{"lat":4.5776,"lng":13.6848},"dropoff":{"lat":4.5895,"lng":13.6963},"size":"small"}') ->> 'id')::uuid;
  n := n + 1; if not coalesce((not accept_parcel(parcel2)), false) then fails := fails + 1; out := out || ' FAIL:own-parcel'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  parcel2 := (create_parcel('{"sender_name":"Far","sender_phone":"+237699123456","receiver_name":"Bob","receiver_phone":"+237699000777","pickup":{"lat":4.0429,"lng":9.7062},"dropoff":{"lat":4.05,"lng":9.71},"size":"small"}') ->> 'id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not coalesce((not accept_parcel(parcel2) and not exists (select 1 from jsonb_array_elements(provider_parcels()) e where (e ->> 'id')::uuid = parcel2)), false) then fails := fails + 1; out := out || ' FAIL:far-parcel'; end if;
  n := n + 1; if not accept_parcel(parcel) then fails := fails + 1; out := out || ' FAIL:accept-parcel'; end if;
  perform pickup_parcel(parcel);
  n := n + 1; if deliver_parcel(parcel, '0000') then fails := fails + 1; out := out || ' FAIL:wrong-otp'; end if;
  for cnt in 1..4 loop perform deliver_parcel(parcel, '0000'); end loop;
  n := n + 1; if not coalesce((not deliver_parcel(parcel, otp) and (get_parcel(parcel) ->> 'code_locked')::boolean), false) then fails := fails + 1; out := out || ' FAIL:code-locked'; end if;
  begin perform renew_parcel_code(parcel); fails := fails + 1; out := out || ' FAIL:courier-renews-code'; exception when others then n := n + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  otp := renew_parcel_code(parcel) ->> 'otp';
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  n := n + 1; if not deliver_parcel(parcel, otp) then fails := fails + 1; out := out || ' FAIL:deliver'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  ok := rate_transaction('parcel', parcel, 5, 'rapide');
  n := n + 1; if not coalesce((ok and (get_parcel(parcel) ->> 'rating')::int = 5 and (provider_reviews(bp) ->> 'total')::int = 2), false) then fails := fails + 1; out := out || ' FAIL:rate-parcel'; end if;
  -- rate limit: one customer cannot flood couriers
  begin
    for cnt in 1..20 loop
      perform create_parcel('{"sender_name":"Flood","sender_phone":"+237699123456","receiver_name":"Bob","receiver_phone":"+237699000777","pickup":{"lat":4.5776,"lng":13.6848},"dropoff":{"lat":4.5895,"lng":13.6963},"size":"small"}');
    end loop;
    fails := fails + 1; out := out || ' FAIL:no-rate-limit';
  exception when others then
    get stacked diagnostics msg = pg_exception_hint;
    n := n + 1; if not coalesce((msg = 'rate_limited'), false) then fails := fails + 1; out := out || ' FAIL:rate-limit-hint'; end if;
  end;
  begin perform check_rate('x', 1, interval '1 hour'); fails := fails + 1; out := out || ' FAIL:internal-function-open'; exception when others then n := n + 1; end;
  begin perform admin_save_city('Testville', 'Centre', 4, 11, 5, 3, true); fails := fails + 1; out := out || ' FAIL:city-edit-open'; exception when others then n := n + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  ok := admin_save_city('Testville', 'Centre', 4, 11, 5, 3, true);
  n := n + 1; if not coalesce((ok and list_cities()::text like '%Testville%'), false) then fails := fails + 1; out := out || ' FAIL:admin-add-city'; end if;
  ok := admin_save_city('Testville', 'Centre', 4, 11, 5, 3, false);
  n := n + 1; if not coalesce((ok and list_cities()::text not like '%Testville%'), false) then fails := fails + 1; out := out || ' FAIL:admin-pause-city'; end if;
  n := n + 1; if not coalesce((jsonb_array_length(admin_queue('approved', 'rider', 'Bertoua', 'E2E Rider')) = 2 and jsonb_array_length(admin_users(null, 'Bertoua', 'e2e-c@')) = 1), false) then fails := fails + 1; out := out || ' FAIL:admin-filters'; end if;
  begin
    execute 'select otp from parcels limit 1';
    fails := fails + 1; out := out || ' FAIL:otp-column-readable';
  exception when insufficient_privilege then n := n + 1;
  end;

  -- ================================================================ blocked accounts
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  perform admin_block_user(c, true, 'e2e');
  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated', 'is_anonymous', false, 'aal', 'aal1')::text, true);
  begin
    perform create_trip_quoted(quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto') ->> 'quote_id', '{"lat":4.5776,"lng":13.6848,"label":"A"}', '{"lat":4.5895,"lng":13.6963,"label":"B"}');
    fails := fails + 1; out := out || ' FAIL:blocked-can-book';
  exception when others then n := n + 1;
  end;

  -- ================================================================ report (and roll everything back)
  raise exception 'E2E RESULT: % checks, % failed.%', n, fails, case when out = '' then ' ALL PASSED' else out end;
end $$;
