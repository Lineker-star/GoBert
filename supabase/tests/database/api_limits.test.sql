-- Phase 6: rate limits answer 429 with Retry-After; public functions are limited per account and
-- per visitor address; rider positions stay in Cameroon; applications have a size limit;
-- estimate_fare is server only (migration 202701010023_api_limits.sql).
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- 01 customer, 02 rider (approved), 03 second customer
insert into auth.users (instance_id, id, aud, role, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('00000000-0000-4000-a000-0000000090' || x)::uuid, 'authenticated', 'authenticated',
       '23769000900' || right(x, 1), false, now(), now()
  from unnest(array['01', '02', '03']) x;
insert into profiles (user_id, role, provider_kind, full_name, phone)
select id, case right(id::text, 2) when '02' then 'provider' else 'passenger' end::user_role,
       case when right(id::text, 2) = '02' then 'rider' end::provider_kind, 'Test ' || right(id::text, 2), '+' || phone
  from auth.users where id::text like '00000000-0000-4000-a000-0000000090%';
insert into providers (id, kind, display_name, verification_status, phone, owner_user_id, profile_id, city_name)
select '00000000-0000-4000-a000-000000009102', 'rider', 'Lab Rider', 'approved', '+237690009002', id,
       (select p.id from profiles p where p.user_id = u.id), 'Douala'
  from auth.users u where u.id = '00000000-0000-4000-a000-000000009002';

create function pg_temp.act(x text) returns void language sql as $$
  select set_config('request.jwt.claims', case when x is null then '{"role":"anon"}'
                    else jsonb_build_object('sub', '00000000-0000-4000-a000-0000000090' || x, 'role', 'authenticated',
                                            'aal', 'aal1', 'is_anonymous', false)::text end, true);
$$;
create function pg_temp.request(path text, ip text) returns void language sql as $$
  select set_config('request.path', path, true),
         set_config('request.headers', case when ip is null then '{}' else json_build_object('cf-connecting-ip', ip)::text end, true);
$$;
-- Runs a statement and returns "sqlstate|message|detail|hint" of its error, or 'no error'.
create function pg_temp.err(q text) returns text language plpgsql as $$
declare s text; m text; d text; h text;
begin
  execute q;
  return 'no error';
exception when others then
  get stacked diagnostics s = returned_sqlstate, m = message_text, d = pg_exception_detail, h = pg_exception_hint;
  return s || '|' || m || '|' || coalesce(d, '') || '|' || coalesce(h, '');
end $$;
create function pg_temp.hits(n int) returns text language plpgsql as $$
begin
  for i in 1..n loop perform api_throttle(); end loop;
  return 'ok';
end $$;

-- ---------------------------------------------------------------- estimate_fare
select ok(not has_function_privilege('anon', 'estimate_fare(geography, geography, vehicle_type, uuid)', 'execute'), 'visitors cannot call estimate_fare');
select ok(not has_function_privilege('authenticated', 'estimate_fare(geography, geography, vehicle_type, uuid)', 'execute'), 'signed-in users cannot call estimate_fare');
select ok(not has_function_privilege('authenticated', 'rate_hit(text, uuid, int, interval)', 'execute'), 'nobody can call rate_hit directly');

-- ---------------------------------------------------------------- check_rate: HTTP 429 and Retry-After
-- (check_rate is internal: called here as the owner, with customer 01's identity)
select pg_temp.act('01');
select check_rate('lab', 2, interval '1 hour');
select check_rate('lab', 2, interval '1 hour');
select matches(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), '^PGRST\|', 'the third call is refused with a PostgREST error');
select matches(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), '"hint" : "rate_limited"', 'the answer keeps the hint the apps translate');
select matches(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), '"status" : 429', 'HTTP status 429');
select matches(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), '"Retry-After" : "[0-9]+"', 'with a Retry-After header in seconds');
select matches(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), '\|rate_limited$', 'and the hint for callers inside the database');
select pg_temp.act('03');
select is(pg_temp.err($$ select check_rate('lab', 2, interval '1 hour') $$), 'no error', 'another account has its own counter');

-- ---------------------------------------------------------------- api_throttle: per account
set local role authenticated;
select pg_temp.act('01');
select pg_temp.request('/rpc/quote_trip', null);
select is(pg_temp.hits(100), 'ok', '100 quotes in 10 minutes are allowed for an account');
select matches(pg_temp.err($$ select api_throttle() $$), '"status" : 429', 'the 101st is refused with 429');
select pg_temp.request('/rpc/my_trips', null);
select is(pg_temp.err($$ select pg_temp.hits(300) $$), 'no error', 'functions that are not listed are not limited here');
select pg_temp.request('/rpc/addauth', null);
select matches(pg_temp.err($$ select api_throttle() $$), '"status" : 404', 'a PostGIS function is not an API endpoint');
select pg_temp.request('/rpc/postgis_full_version', null);
select matches(pg_temp.err($$ select api_throttle() $$), '"status" : 404', 'not even its version');
select pg_temp.request('/providers', null);
select is(pg_temp.err($$ select api_throttle() $$), 'no error', 'table reads are not limited here');

-- ---------------------------------------------------------------- api_throttle: per visitor address
set local role anon;
select pg_temp.act(null);
select pg_temp.request('/rpc/quote_trip', '203.0.113.7');
select is(pg_temp.hits(600), 'ok', '600 quotes in 10 minutes from one address are allowed (shared operator addresses)');
select matches(pg_temp.err($$ select api_throttle() $$), '"status" : 429', 'the 601st from that address is refused');
select pg_temp.request('/rpc/quote_trip', '203.0.113.8');
select is(pg_temp.err($$ select api_throttle() $$), 'no error', 'another address is not affected');
select pg_temp.request('/rpc/quote_trip', null);
select is(pg_temp.err($$ select pg_temp.hits(700) $$), 'no error', 'with no trusted address header, no shared counter blocks everybody');
select pg_temp.request('/rpc/search_providers', '203.0.113.9');
select is(pg_temp.hits(600), 'ok', 'the directory search allows 600 per address');
select matches(pg_temp.err($$ select api_throttle() $$), '"status" : 429', 'and refuses the 601st');
reset role;

select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('quote_trip', 'estimate_trip', 'search_providers', 'nearby_riders', 'list_public_providers',
                                                          'list_rentals', 'get_public_provider', 'provider_reviews')
              and p.provolatile <> 'v'), 0, 'every limited function runs in a read-write transaction');
select ok(exists (select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
                   where r.rolname = 'authenticator' and 'pgrst.db_pre_request=public.api_throttle' = any(s.setconfig)),
          'the API calls api_throttle before every request');

-- ---------------------------------------------------------------- rider position
set local role authenticated;
select pg_temp.act('02');
select ok(set_online(true, 4.05, 9.7), 'a rider goes online in Douala');
select throws_ok($$ select set_online(true, 48.8566, 2.3522) $$, '22023', 'position outside the service area', 'but not in Paris');
select throws_ok($$ select set_online(true, 91, 9.7) $$, '22023', 'position outside the service area', 'or at an impossible latitude');
select throws_ok($$ select set_online(true, 4.05, null) $$, '22023', 'position outside the service area', 'or with half a position');
select ok(set_online(false), 'going offline needs no position');
reset role;
select is((select round(lat::numeric, 2) from providers where id = '00000000-0000-4000-a000-000000009102'), 4.05, 'the stored position is the Douala one');

-- ---------------------------------------------------------------- application size
set local role authenticated;
select pg_temp.act('02');
select is(save_application(1, '{"full_name":"Lab Rider"}') ->> 'step', '1', 'a normal application is saved');
select throws_ok($$ select save_application(1, jsonb_build_object('bio', repeat('x', 20000))) $$, '22023', 'application too large', 'one huge field is refused');
select save_application(1, jsonb_build_object('a', repeat('x', 7000)));
select save_application(1, jsonb_build_object('b', repeat('x', 7000)));
select throws_ok($$ select save_application(1, jsonb_build_object('c', repeat('x', 7000))) $$, '22023', 'application too large',
  'many small saves cannot grow it past the limit');
select throws_ok($$ select save_application(1, '[1,2,3]') $$, '22023', 'invalid application', 'an application is an object');
reset role;

select * from finish();
rollback;
