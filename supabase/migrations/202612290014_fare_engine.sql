-- One fare engine, on the server, for every price GoBert shows or charges (finding L3: the
-- price changed in front of the user, 825 then 975 FCFA, because the app priced the trip twice).
--
-- 1. fare_compute(): the only place where a price is calculated. Integer line items in FCFA
--    (base, distance, time, night surcharge, rounding, minimum fare) that always add up to the
--    total. Rounding rule: total rounded half-up to the nearest 25 FCFA, never below the minimum
--    fare. With night_multiplier = 1 (every vehicle in production today) every price is exactly
--    the same as before this migration.
-- 2. Night fare: only between 22:00 and 06:00 in Africa/Douala AND when the admin sets a
--    night_multiplier above 1. No multiplier is changed here, so no price changes.
-- 3. quote_trip(): a signed, stateless quote (no row is written, visitors can call it), valid
--    10 minutes. The signature is an HMAC-SHA256 with a key generated inside the database
--    (private.app_secrets), never shown to anyone.
-- 4. create_trip_quoted(): books with the quote id; the stored price is the quoted one, so the
--    customer pays exactly what they saw. All the guards of create_trip() are kept.
--    (A new name rather than a create_trip() overload: old SQL callers pass create_trip's first
--    three arguments as untyped literals, which two overloads would make ambiguous.)
-- 5. Same engine behind estimate_trip() (old phones; same arguments and output keys), the legacy
--    create_trip() (it prices through estimate_trip), create_parcel(), the old estimate_fare()
--    used by the AI assistant function, and the admin preview admin_fare_preview().
-- 6. admin_set_pricing() gains an overload that also sets night_multiplier (1 to 3); the old
--    5-argument version now keeps the current night multiplier instead of resetting it.
--
-- Additive and idempotent: no table, column or row of the app is changed or dropped.
-- Undo, if ever needed:
--   drop function if exists public.create_trip_quoted(text, jsonb, jsonb, text, text, text, text, uuid, text);
--   drop function if exists public.quote_trip(double precision, double precision, double precision, double precision, text, integer);
--   drop function if exists public.admin_fare_preview(jsonb, numeric, integer, boolean);
--   drop function if exists public.admin_set_pricing(text, integer, integer, integer, integer, numeric);
--   then re-run, from 202612010010_reviews_photos_security.sql, estimate_trip() (section 9) and
--   create_parcel() (section 11); from 202611250001_account_types_verification.sql,
--   admin_set_pricing(text, int, int, int, int); from 202611220004_rpc.sql, estimate_fare();
--   then:
--   drop function if exists public.fare_quote_verify(text), public.fare_quote_sign(text),
--     public.fare_parcel(text, double precision, double precision, double precision, double precision),
--     public.fare_trip(text, double precision, double precision, double precision, double precision, integer, timestamp with time zone),
--     public.fare_trip_distance(text, integer, timestamp with time zone), public.fare_rule(text),
--     public.fare_is_night(timestamp with time zone),
--     public.fare_compute(numeric, numeric, numeric, numeric, numeric, numeric, integer, boolean);
--   drop schema if exists private cascade;  -- only if nothing else was put there since

-- ============================================================================
-- 1. Signing key (never readable through the API)
-- ============================================================================
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.app_secrets (
  name text primary key,
  value bytea not null,
  created_at timestamptz not null default now()
);
alter table private.app_secrets enable row level security; -- no policy: definer functions only
revoke all on private.app_secrets from public, anon, authenticated;

insert into private.app_secrets (name, value)
values ('fare_quote_hmac', extensions.gen_random_bytes(32))
on conflict (name) do nothing;

-- ============================================================================
-- 2. The engine
-- ============================================================================
-- Pure maths. Every amount is an integer number of FCFA; the items add up to total_xaf.
create or replace function public.fare_compute(p_base numeric, p_per_km numeric, p_per_min numeric, p_min_fare numeric,
                                               p_night_multiplier numeric, p_km numeric, p_minutes integer,
                                               p_night boolean default false)
returns jsonb language plpgsql immutable set search_path = public as $$
declare
  km numeric := greatest(coalesce(p_km, 0), 0);
  minutes integer := greatest(coalesce(p_minutes, 0), 0);
  raw numeric := coalesce(p_base, 0) + coalesce(p_per_km, 0) * km + coalesce(p_per_min, 0) * minutes;
  mult numeric := case when coalesce(p_night, false) and coalesce(p_night_multiplier, 1) > 1 then p_night_multiplier else 1 end;
  priced numeric := raw * mult;
  -- round() on numeric rounds halves away from zero: half-up for prices.
  rounded integer := (round(priced / 25.0) * 25)::integer;
  total integer := greatest(round(coalesce(p_min_fare, 0))::integer, rounded);
  i_base integer := round(coalesce(p_base, 0))::integer;
  i_distance integer := round(coalesce(p_per_km, 0) * km)::integer;
  i_time integer := round(coalesce(p_per_min, 0) * minutes)::integer;
  i_night integer := case when mult > 1 then round(priced - raw)::integer else 0 end;
  i_rounding integer;
  i_minimum integer;
  items jsonb;
begin
  i_rounding := rounded - (i_base + i_distance + i_time + i_night);
  i_minimum := total - rounded;
  items := jsonb_build_array(
    jsonb_build_object('code', 'base', 'label_key', 'fare.base', 'amount_xaf', i_base),
    jsonb_build_object('code', 'distance', 'label_key', 'fare.distance', 'amount_xaf', i_distance),
    jsonb_build_object('code', 'time', 'label_key', 'fare.time', 'amount_xaf', i_time));
  if mult > 1 then
    items := items || jsonb_build_object('code', 'night', 'label_key', 'fare.night', 'amount_xaf', i_night);
  end if;
  if i_rounding <> 0 then
    items := items || jsonb_build_object('code', 'rounding', 'label_key', 'fare.rounding', 'amount_xaf', i_rounding);
  end if;
  if i_minimum > 0 then
    items := items || jsonb_build_object('code', 'minimum', 'label_key', 'fare.minimum', 'amount_xaf', i_minimum);
  end if;
  return jsonb_build_object('total_xaf', total, 'night', mult > 1, 'items', items);
end $$;

-- Night = 22:00 to 06:00, Douala time.
create or replace function public.fare_is_night(p_at timestamptz) returns boolean
language sql stable set search_path = public as $$
  select extract(hour from (coalesce(p_at, now()) at time zone 'Africa/Douala')) >= 22
      or extract(hour from (coalesce(p_at, now()) at time zone 'Africa/Douala')) < 6;
$$;

-- The current rule of a vehicle type (same lookup and defaults as estimate_trip had).
create or replace function public.fare_rule(p_vtype text) returns jsonb
language plpgsql stable set search_path = public as $$
declare r jsonb;
begin
  select jsonb_build_object('base_fare', base_fare, 'per_km', per_km, 'per_min', per_min, 'min_fare', min_fare,
                            'night_multiplier', coalesce(night_multiplier, 1))
    into r
    from pricing_rules where vehicle_type::text = p_vtype order by updated_at desc nulls last limit 1;
  if r is null then
    r := case p_vtype
      when 'moto' then '{"base_fare":300,"per_km":100,"per_min":25,"min_fare":500,"night_multiplier":1}'
      when 'taxi' then '{"base_fare":500,"per_km":150,"per_min":30,"min_fare":800,"night_multiplier":1}'
      when 'tricycle' then '{"base_fare":400,"per_km":120,"per_min":25,"min_fare":600,"night_multiplier":1}'
      when 'truck' then '{"base_fare":1000,"per_km":300,"per_min":50,"min_fare":2000,"night_multiplier":1}'
    end::jsonb;
  end if;
  if r is null then raise exception 'unknown vehicle type'; end if;
  return r;
end $$;

-- A trip of a known (already checked) length. Minutes: ~25 km/h in town, at least 2.
create or replace function public.fare_trip_distance(p_vtype text, p_distance_m integer, p_at timestamptz default now())
returns jsonb language plpgsql stable set search_path = public as $$
declare
  d integer := greatest(coalesce(p_distance_m, 0), 0);
  km numeric := d / 1000.0;
  minutes integer := greatest(2, round(km / 25 * 60));
  r jsonb := fare_rule(p_vtype);
begin
  return fare_compute((r ->> 'base_fare')::numeric, (r ->> 'per_km')::numeric, (r ->> 'per_min')::numeric,
                      (r ->> 'min_fare')::numeric, (r ->> 'night_multiplier')::numeric, km, minutes, fare_is_night(p_at))
         || jsonb_build_object('vehicle_type', p_vtype, 'distance_m', d, 'eta_min', minutes);
end $$;

-- A trip between two points. The road distance comes from the customer's phone and is only
-- trusted within what is physically plausible: never shorter than the straight line, never
-- absurdly longer. Without it, the straight line is used.
create or replace function public.fare_trip(p_vtype text, p_plat double precision, p_plng double precision,
                                            p_dlat double precision, p_dlng double precision,
                                            p_distance_m integer default null, p_at timestamptz default now())
returns jsonb language plpgsql stable set search_path = public as $$
declare
  straight integer := distance_m(p_plat, p_plng, p_dlat, p_dlng);
  d integer := coalesce(least(greatest(p_distance_m, straight), straight * 4 + 3000), straight);
begin
  return fare_trip_distance(p_vtype, d, p_at);
end $$;

-- Parcels: size-based rule, straight-line distance, no time, no minimum, no night surcharge
-- (exactly the prices create_parcel() charged before).
create or replace function public.fare_parcel(p_size text, p_plat double precision, p_plng double precision,
                                              p_dlat double precision, p_dlng double precision)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  d integer := distance_m(p_plat, p_plng, p_dlat, p_dlng);
  base integer := case p_size when 'small' then 500 when 'medium' then 1000 else 2000 end;
  per_km integer := case when p_size = 'large' then 200 else 100 end;
begin
  return fare_compute(base, per_km, 0, 0, 1, d / 1000.0, 0, false) || jsonb_build_object('size', p_size, 'distance_m', d);
end $$;

-- ============================================================================
-- 3. Signed quotes
-- ============================================================================
create or replace function public.fare_quote_sign(p_payload text) returns text
language sql stable security definer set search_path = public as $$
  select encode(extensions.hmac(convert_to(p_payload, 'UTF8'),
                                (select s.value from private.app_secrets s where s.name = 'fare_quote_hmac'), 'sha256'), 'hex');
$$;

-- Checks a quote id and returns what it says. Format:
-- q1:vehicle:plat:plng:dlat:dlng:distance_m:eta_min:total_xaf:night:expires_epoch:hmac
create or replace function public.fare_quote_verify(p_quote text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare parts text[]; sig text;
begin
  if p_quote is null or length(p_quote) > 300 then
    raise exception 'invalid quote' using errcode = 'GQ001', hint = 'quote_invalid';
  end if;
  parts := string_to_array(p_quote, ':');
  if coalesce(array_length(parts, 1), 0) <> 12 or parts[1] <> 'q1' then
    raise exception 'invalid quote' using errcode = 'GQ001', hint = 'quote_invalid';
  end if;
  sig := fare_quote_sign(array_to_string(parts[1:11], ':'));
  if sig is null or sig <> parts[12] then
    raise exception 'invalid quote' using errcode = 'GQ001', hint = 'quote_invalid';
  end if;
  -- Signed by us, so every field below is well formed.
  if to_timestamp(parts[11]::bigint) < now() then
    raise exception 'quote expired' using errcode = 'GQ002', hint = 'quote_expired';
  end if;
  return jsonb_build_object('vehicle_type', parts[2], 'plat', parts[3]::numeric, 'plng', parts[4]::numeric,
                            'dlat', parts[5]::numeric, 'dlng', parts[6]::numeric, 'distance_m', parts[7]::integer,
                            'eta_min', parts[8]::integer, 'total_xaf', parts[9]::integer, 'night', parts[10] = '1',
                            'expires_at', to_timestamp(parts[11]::bigint));
end $$;

-- The price of a trip, valid 10 minutes. Nothing is written: visitors can ask freely.
create or replace function public.quote_trip(p_plat double precision, p_plng double precision, p_dlat double precision,
                                             p_dlng double precision, p_vtype text, p_distance_m integer default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  plat numeric := round(p_plat::numeric, 6); plng numeric := round(p_plng::numeric, 6);
  dlat numeric := round(p_dlat::numeric, 6); dlng numeric := round(p_dlng::numeric, 6);
  expires timestamptz := date_trunc('second', now()) + interval '10 minutes';
  f jsonb; payload text;
begin
  if p_vtype is null or p_vtype not in ('moto', 'taxi', 'tricycle', 'truck') then raise exception 'invalid vehicle type'; end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat::float8, plng::float8) or not in_service_area(dlat::float8, dlng::float8) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  f := fare_trip(p_vtype, plat::float8, plng::float8, dlat::float8, dlng::float8, p_distance_m);
  payload := concat_ws(':', 'q1', p_vtype, plat, plng, dlat, dlng, f ->> 'distance_m', f ->> 'eta_min', f ->> 'total_xaf',
                       case when (f ->> 'night')::boolean then '1' else '0' end, extract(epoch from expires)::bigint);
  return jsonb_build_object('quote_id', payload || ':' || fare_quote_sign(payload), 'vehicle_type', p_vtype,
                            'total_xaf', (f ->> 'total_xaf')::integer, 'items', f -> 'items', 'night', (f ->> 'night')::boolean,
                            'distance_m', (f ->> 'distance_m')::integer, 'eta_min', (f ->> 'eta_min')::integer,
                            'expires_at', expires);
end $$;

-- Books a trip at the quoted price. Same guards as create_trip(); the price, distance and
-- duration come only from the signed quote.
create or replace function public.create_trip_quoted(p_quote text, p_pickup jsonb, p_dropoff jsonb, p_payment text default 'cash',
                                                     p_passenger_name text default null, p_passenger_phone text default null,
                                                     p_notes text default null, p_rider uuid default null, p_vtype text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); q jsonb; b bookings; v_rider uuid; v_vtype text;
  plat float8 := (p_pickup ->> 'lat')::float8; plng float8 := (p_pickup ->> 'lng')::float8;
  dlat float8 := (p_dropoff ->> 'lat')::float8; dlng float8 := (p_dropoff ->> 'lng')::float8;
begin
  if p_payment is null or p_payment not in ('cash', 'mtn_momo', 'orange_money') then p_payment := 'cash'; end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat, plng) or not in_service_area(dlat, dlng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  q := fare_quote_verify(p_quote);
  v_vtype := q ->> 'vehicle_type';
  if (p_vtype is not null and p_vtype <> v_vtype)
     or round(plat::numeric, 6) <> (q ->> 'plat')::numeric or round(plng::numeric, 6) <> (q ->> 'plng')::numeric
     or round(dlat::numeric, 6) <> (q ->> 'dlat')::numeric or round(dlng::numeric, 6) <> (q ->> 'dlng')::numeric then
    raise exception 'quote does not match the trip' using errcode = 'GQ003', hint = 'quote_mismatch';
  end if;
  if v_vtype not in ('moto', 'taxi', 'tricycle', 'truck') then raise exception 'invalid vehicle type'; end if;
  if (select count(*) from bookings where passenger_user = uid and status = 'requested' and created_at > now() - interval '2 minutes') >= 2 then
    raise exception 'you already have a pending request';
  end if;
  perform check_rate('trip', 20, interval '1 hour');
  -- A chosen rider is honoured only if they can really take the trip now.
  if p_rider is not null then
    select p.id into v_rider from providers p
     where p.id = p_rider and provider_is_shown(p) and provider_is_live(p) and p.vehicle ->> 'type' = v_vtype
       and p.owner_user_id is distinct from uid and distance_m(p.lat, p.lng, plat, plng) <= dispatch_radius(v_vtype);
  end if;
  insert into bookings (passenger_user, passenger_name, passenger_phone, vehicle_type, pickup_lat, pickup_lng, pickup_label,
                        dropoff_lat, dropoff_lng, dropoff_label, pickup, dropoff, status, fare_estimate_xaf, distance_m, eta_min,
                        payment_method, notes, city, requested_provider)
  values (uid, nullif(left(trim(p_passenger_name), 80), ''), nullif(left(trim(p_passenger_phone), 25), ''), v_vtype::vehicle_type,
          plat, plng, left(coalesce(p_pickup ->> 'label', ''), 200),
          dlat, dlng, left(coalesce(p_dropoff ->> 'label', ''), 200),
          st_setsrid(st_makepoint(plng, plat), 4326)::geography, st_setsrid(st_makepoint(dlng, dlat), 4326)::geography,
          'requested', (q ->> 'total_xaf')::integer, (q ->> 'distance_m')::integer, (q ->> 'eta_min')::integer,
          p_payment::payment_method, left(p_notes, 300), nearest_city(plat, plng), v_rider)
  returning * into b;
  insert into booking_events (booking_id, status, actor) values (b.id, 'requested', uid::text);
  return booking_json(b) || jsonb_build_object('provider', null, 'provider_phone', null);
end $$;

-- ============================================================================
-- 4. Existing entry points, now priced by the engine
-- ============================================================================
-- Old phones: same arguments and keys as before (night added). The legacy create_trip() prices
-- through this function, so it uses the engine too.
create or replace function public.estimate_trip(p_plat double precision, p_plng double precision, p_dlat double precision, p_dlng double precision,
                                                p_vtype text, p_distance_m integer default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f jsonb := fare_trip(p_vtype, p_plat, p_plng, p_dlat, p_dlng, p_distance_m);
begin
  return jsonb_build_object('fare_estimate_xaf', (f ->> 'total_xaf')::integer, 'distance_m', (f ->> 'distance_m')::integer,
                            'eta_min', (f ->> 'eta_min')::integer, 'night', (f ->> 'night')::boolean);
end $$;

-- Used by the AI assistant edge function. It used to look for a per-city rule that does not
-- exist and answered 0; it now gives the engine's straight-line price.
create or replace function public.estimate_fare(pickup geography, dropoff geography, vtype vehicle_type, city_id uuid)
returns integer language plpgsql stable security definer set search_path = public as $$
begin
  if pickup is null or dropoff is null or vtype is null then return 0; end if;
  return (fare_trip_distance(vtype::text, round(st_distance(pickup, dropoff))::integer) ->> 'total_xaf')::integer;
end $$;

create or replace function public.create_parcel(x jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); r parcels;
  plat float8 := (x -> 'pickup' ->> 'lat')::float8; plng float8 := (x -> 'pickup' ->> 'lng')::float8;
  dlat float8 := (x -> 'dropoff' ->> 'lat')::float8; dlng float8 := (x -> 'dropoff' ->> 'lng')::float8;
begin
  if coalesce(x ->> 'size', '') not in ('small', 'medium', 'large') then x := x || '{"size":"small"}'; end if;
  if coalesce(trim(x ->> 'sender_name'), '') = '' or coalesce(trim(x ->> 'receiver_name'), '') = ''
     or coalesce(trim(x ->> 'sender_phone'), '') = '' or coalesce(trim(x ->> 'receiver_phone'), '') = '' then
    raise exception 'sender and receiver required';
  end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat, plng) or not in_service_area(dlat, dlng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  perform check_rate('parcel', 15, interval '1 hour');
  insert into parcels (sender_user, sender_name, sender_phone, receiver_name, receiver_phone, pickup, dropoff, size, notes, fare_xaf, otp, city)
  values (uid, left(trim(x ->> 'sender_name'), 80), left(trim(x ->> 'sender_phone'), 25),
          left(trim(x ->> 'receiver_name'), 80), left(trim(x ->> 'receiver_phone'), 25),
          jsonb_build_object('lat', plat, 'lng', plng, 'label', left(coalesce(x -> 'pickup' ->> 'label', ''), 200)),
          jsonb_build_object('lat', dlat, 'lng', dlng, 'label', left(coalesce(x -> 'dropoff' ->> 'label', ''), 200)),
          x ->> 'size', left(x ->> 'notes', 300),
          (fare_parcel(x ->> 'size', plat, plng, dlat, dlng) ->> 'total_xaf')::integer, new_delivery_code(), nearest_city(plat, plng))
  returning * into r;
  return parcel_json(r, true);
end $$;

-- ============================================================================
-- 5. Admin
-- ============================================================================
-- What a rule would charge, computed by the engine itself (no copy of the formula in the app).
create or replace function public.admin_fare_preview(p_rule jsonb, p_km numeric, p_minutes integer, p_night boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  base numeric := (p_rule ->> 'base_fare')::numeric; per_km numeric := (p_rule ->> 'per_km')::numeric;
  per_min numeric := (p_rule ->> 'per_min')::numeric; min_fare numeric := (p_rule ->> 'min_fare')::numeric;
  night numeric := coalesce((p_rule ->> 'night_multiplier')::numeric, 1);
begin
  perform require_admin();
  if base is null or per_km is null or per_min is null or min_fare is null or least(base, per_km, per_min, min_fare) < 0
     or night < 1 or night > 3 or p_km is null or p_km < 0 or p_km > 1000 or p_minutes is null or p_minutes < 0 or p_minutes > 1440 then
    raise exception 'invalid pricing';
  end if;
  return fare_compute(base, per_km, per_min, min_fare, night, p_km, p_minutes, coalesce(p_night, false))
         || jsonb_build_object('km', p_km, 'minutes', p_minutes);
end $$;

create or replace function public.admin_set_pricing(p_vtype text, p_base integer, p_per_km integer, p_per_min integer, p_min integer,
                                                    p_night numeric)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_vtype not in ('moto', 'taxi', 'tricycle', 'truck') or least(p_base, p_per_km, p_per_min, p_min) < 0
     or p_night is null or p_night < 1 or p_night > 3 then
    raise exception 'invalid pricing';
  end if;
  p_night := round(p_night, 2);
  delete from pricing_rules where vehicle_type::text = p_vtype;
  insert into pricing_rules (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier)
  values (p_vtype::vehicle_type, p_base, p_per_km, p_per_min, p_min, p_night);
  perform audit('pricing', 'pricing_rules', null, jsonb_build_object('vehicle_type', p_vtype, 'base', p_base, 'per_km', p_per_km,
                                                                     'per_min', p_per_min, 'min', p_min, 'night_multiplier', p_night));
  return true;
end $$;

-- The old admin screen: same behaviour, but it no longer resets the night multiplier.
create or replace function public.admin_set_pricing(p_vtype text, p_base integer, p_per_km integer, p_per_min integer, p_min integer)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  return admin_set_pricing(p_vtype, p_base, p_per_km, p_per_min, p_min,
                           coalesce((select greatest(least(night_multiplier, 3), 1) from pricing_rules where vehicle_type::text = p_vtype
                                      order by updated_at desc nulls last limit 1), 1));
end $$;

-- ============================================================================
-- 6. Privileges
-- ============================================================================
do $$
declare f text;
begin
  -- internal: only the functions above call them
  foreach f in array array[
    'public.fare_compute(numeric,numeric,numeric,numeric,numeric,numeric,integer,boolean)',
    'public.fare_is_night(timestamptz)', 'public.fare_rule(text)', 'public.fare_trip_distance(text,integer,timestamptz)',
    'public.fare_trip(text,double precision,double precision,double precision,double precision,integer,timestamptz)',
    'public.fare_parcel(text,double precision,double precision,double precision,double precision)',
    'public.fare_quote_sign(text)', 'public.fare_quote_verify(text)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;

  -- visitors too (like estimate_trip)
  execute 'revoke execute on function public.quote_trip(double precision,double precision,double precision,double precision,text,integer) from public';
  execute 'grant execute on function public.quote_trip(double precision,double precision,double precision,double precision,text,integer) to anon, authenticated';

  -- signed-in sessions (anonymous guests included); each function checks who may do what
  foreach f in array array[
    'public.create_trip_quoted(text,jsonb,jsonb,text,text,text,text,uuid,text)',
    'public.admin_fare_preview(jsonb,numeric,integer,boolean)',
    'public.admin_set_pricing(text,integer,integer,integer,integer,numeric)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
