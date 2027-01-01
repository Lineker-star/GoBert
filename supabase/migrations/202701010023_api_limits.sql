-- Phase 6 (API attacks), findings from the Test Lab attack job (scripts/lab/api-attack.mjs):
--   1. estimate_fare() is callable by anyone, unused by the apps, and answers 500 to bad input.
--   2. set_online() stores any position, even outside Cameroon.
--   3. save_application() merges every save into the stored application, so it can grow without limit.
--   4. Rate limits answer 400 with no Retry-After, and the public functions (quotes, nearby riders,
--      search, public profiles, reviews) have no limit at all. The assistant's knowledge search stays
--      STABLE (it can never write, tested in assistant_search.test.sql), so it cannot count calls
--      itself; it uses no paid AI and reads only the public knowledge table.
--   5. PostGIS installed ~700 functions in the public schema, and the API lets visitors call every one
--      (OWASP ZAP: 330 server errors, a false "SQL injection" on addauth()). The app's own functions
--      use PostGIS with their owner's rights, so API callers need none of them directly.
-- Additive: no table or column is dropped or rewritten.

-- ---------------------------------------------------------------- 1. estimate_fare: server only
revoke execute on function estimate_fare(geography, geography, vehicle_type, uuid) from public, anon, authenticated;
grant execute on function estimate_fare(geography, geography, vehicle_type, uuid) to service_role;

-- ---------------------------------------------------------------- 2. rider positions stay in the service area
-- Cameroon with a margin of about 10 km, so a rider near a border is not refused.
create or replace function in_service_area(p_lat double precision, p_lng double precision) returns boolean
language sql immutable set search_path = public as $$
  select p_lat between 1.55 and 13.2 and p_lng between 8.3 and 16.3;
$$;

create or replace function set_online(p_online boolean, p_lat double precision default null, p_lng double precision default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); p providers;
begin
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and not in_service_area(p_lat, p_lng)) then
    raise exception 'position outside the service area' using errcode = '22023', hint = 'outside_service_area';
  end if;
  select * into p from providers where owner_user_id = uid;
  if not found then return false; end if;
  if p_online and p.verification_status <> 'approved' then return false; end if;
  update providers set is_online = p_online, last_seen_at = now(),
         lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng),
         last_location = case when p_lat is not null and p_lng is not null
                              then st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography else last_location end
   where id = p.id;
  return true;
end $$;

-- ---------------------------------------------------------------- 3. applications have a size limit once merged
create or replace function save_application(p_step int, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); a provider_applications; v_merged jsonb;
begin
  if not exists (select 1 from profiles where user_id = uid and role = 'provider') then
    raise exception 'only rider and service provider accounts can apply';
  end if;
  if p_data is not null and jsonb_typeof(p_data) <> 'object' then raise exception 'invalid application' using errcode = '22023'; end if;
  -- Text fields and document paths only (the photos themselves are in storage): 16,000 characters is plenty.
  v_merged := coalesce((select data from provider_applications where user_id = uid), '{}') || coalesce(p_data, '{}');
  if length(v_merged::text) > 16000 then raise exception 'application too large' using errcode = '22023'; end if;
  insert into provider_applications (user_id, step, data)
  values (uid, least(greatest(coalesce(p_step, 0), 0), 20), coalesce(p_data, '{}'))
  on conflict (user_id) do update
    set step = excluded.step, data = provider_applications.data || excluded.data, updated_at = now()
  returning * into a;
  return jsonb_build_object('id', a.user_id, 'user_id', a.user_id, 'step', a.step, 'data', a.data, 'status', a.status,
                            'provider_id', a.provider_id, 'created_at', a.created_at, 'updated_at', a.updated_at);
end $$;

-- ---------------------------------------------------------------- 4. rate limits: 429 with Retry-After
-- One counter per key (a user id, or a hashed internet address), action and time window.
-- PostgREST turns sqlstate PGRST into an HTTP answer: status 429, the Retry-After header, and a
-- body whose hint "rate_limited" the apps already show as a clear message in French and English.
-- The hint is also set on the exception for callers inside the database.
create or replace function rate_hit(p_action text, p_key uuid, p_max int, p_window interval) returns void
language plpgsql security definer set search_path = public as $$
declare v_n int; v_bucket timestamptz := date_bin(p_window, now(), timestamptz '2020-01-01'); v_wait int;
begin
  if p_key is null then return; end if;
  insert into rate_limits as r (user_id, action, bucket) values (p_key, p_action, v_bucket)
  on conflict (user_id, action, bucket) do update set n = r.n + 1 returning r.n into v_n;
  if v_n = 1 then delete from rate_limits where user_id = p_key and bucket < now() - interval '2 days'; end if;
  if v_n > p_max then
    v_wait := greatest(1, ceil(extract(epoch from (v_bucket + p_window - now())))::int);
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'P0001', 'message', 'rate limit reached',
                                  'details', 'retry after ' || v_wait || ' seconds', 'hint', 'rate_limited')::text,
      detail = json_build_object('status', 429, 'status_text', 'Too Many Requests',
                                 'headers', json_build_object('Retry-After', v_wait::text))::text,
      hint = 'rate_limited';
  end if;
end $$;
revoke execute on function rate_hit(text, uuid, int, interval) from public, anon, authenticated;

create or replace function check_rate(p_action text, p_max int, p_window interval) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '28000'; end if;
  perform rate_hit(p_action, auth.uid(), p_max, p_window);
end $$;

-- Runs before every API request (PostgREST db-pre-request). Limits the public functions per
-- signed-in account, and per internet address for visitors with no session. The limits per
-- address are high on purpose: many phones in Cameroon share one address behind their operator.
-- The address comes only from headers the hosting platform sets (Cloudflare's cf-connecting-ip,
-- then x-real-ip); with neither, no limit applies rather than one shared counter for everybody.
create or replace function api_throttle() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_path text := current_setting('request.path', true);
  v_fn text; v_user int; v_ip int; v_hdr json; v_addr text;
begin
  if v_path is null or v_path !~ '^/rpc/[a-z_]+$' then return; end if;
  v_fn := substr(v_path, 6);
  select t.u, t.i into v_user, v_ip
    from (values ('quote_trip', 100, 600), ('estimate_trip', 100, 600), ('search_providers', 100, 600),
                 ('nearby_riders', 150, 1500), ('list_public_providers', 150, 1500), ('list_rentals', 150, 1500),
                 ('get_public_provider', 300, 2000), ('provider_reviews', 300, 2000)) t(f, u, i)
   where t.f = v_fn;
  if v_user is null then return; end if;
  if current_setting('transaction_read_only', true) = 'on' then return; end if;
  if auth.uid() is not null then
    perform rate_hit('api:' || v_fn, auth.uid(), v_user, interval '10 minutes');
    return;
  end if;
  begin
    v_hdr := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    v_hdr := null;
  end;
  v_addr := coalesce(nullif(v_hdr ->> 'cf-connecting-ip', ''), nullif(v_hdr ->> 'x-real-ip', ''));
  if v_addr is null then return; end if;
  perform rate_hit('api-ip:' || v_fn, md5('gobert-ip:' || v_addr)::uuid, v_ip, interval '10 minutes');
end $$;
revoke execute on function api_throttle() from public;
grant execute on function api_throttle() to anon, authenticated;

-- PostgREST runs a function declared stable in a read-only transaction, where no counter can be
-- written. These only read, but must be callable in a read-write one.
alter function quote_trip(double precision, double precision, double precision, double precision, text, integer) volatile;
alter function estimate_trip(double precision, double precision, double precision, double precision, text, integer) volatile;
alter function search_providers(text, text, text, text, boolean, double precision, double precision, integer, integer) volatile;
alter function nearby_riders(double precision, double precision, integer) volatile;
alter function list_public_providers(boolean, text, text) volatile;
alter function list_rentals(text, uuid, text, integer, integer) volatile;
alter function get_public_provider(uuid) volatile;
alter function provider_reviews(uuid, integer, integer) volatile;

alter role authenticator set pgrst.db_pre_request = 'public.api_throttle';
notify pgrst, 'reload config';

comment on function api_throttle() is 'PostgREST db-pre-request: rate limits for public functions (per account, or per visitor address).';
comment on function rate_hit(text, uuid, int, interval) is 'Counts one hit; raises HTTP 429 with Retry-After (sqlstate PGRST) past the limit.';

-- ---------------------------------------------------------------- 5. PostGIS functions are not API endpoints
-- Only direct calls are closed: the app's security-definer functions run PostGIS as their owner.
-- An "alter extension postgis update" recreates functions with the default grant: the Test Lab
-- attack job fails if any PostGIS function becomes callable again.
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure
             from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e'
             join pg_extension e on e.oid = d.refobjid and e.extname in ('postgis', 'postgis_topology', 'postgis_raster')
             join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind in ('f', 'p') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;
