-- The fare engine (migration 202612290014): rounding, line items, night fare, signed quotes, and
-- the phase gate "quoted price = booked price" on 100 random trips (pgTAP).
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

-- The formula estimate_trip() used before the engine, kept here as the reference.
create function pg_temp.legacy_fare(p_vtype text, p_d integer) returns integer language plpgsql as $$
declare r jsonb := public.fare_rule(p_vtype); km numeric := p_d / 1000.0; minutes int := greatest(2, round(km / 25 * 60));
begin
  return greatest((r ->> 'min_fare')::int,
                  round(((r ->> 'base_fare')::int + (r ->> 'per_km')::int * km + (r ->> 'per_min')::int * minutes) / 25.0) * 25);
end $$;

create function pg_temp.items_sum(f jsonb) returns integer language sql as $$
  select coalesce(sum((i ->> 'amount_xaf')::int), 0)::int from jsonb_array_elements(f -> 'items') i;
$$;
grant execute on function pg_temp.items_sum(jsonb) to anon, authenticated;

create function pg_temp.total(f jsonb) returns integer language sql as $$ select (f ->> 'total_xaf')::int; $$;

create function pg_temp.item(f jsonb, p_code text) returns integer language sql as $$
  select (i ->> 'amount_xaf')::int from jsonb_array_elements(f -> 'items') i where i ->> 'code' = p_code;
$$;

-- ---------------------------------------------------------------- rounding rule (FCFA, integers)
select is(pg_temp.total(fare_compute(300, 100, 25, 500, 1, 5, 12)), 1100, 'an exact multiple of 25 is kept');
select is(pg_temp.item(fare_compute(300, 100, 25, 500, 1, 5, 12), 'rounding'), null, 'no rounding line when nothing is rounded');
select is(pg_temp.total(fare_compute(0, 25, 0, 0, 1, 0.5, 0)), 25, '12.5 FCFA rounds up to 25 (half-up)');
select is(pg_temp.total(fare_compute(0, 75, 0, 0, 1, 0.5, 0)), 50, '37.5 FCFA rounds up to 50 (half-up)');
select is(pg_temp.total(fare_compute(0, 25, 0, 0, 1, 0.496, 0)), 0, '12.4 FCFA rounds down to 0');
select is(pg_temp.total(fare_compute(0, 100, 0, 0, 1, 1.13, 0)), 125, '113 FCFA rounds up to 125');
select is(pg_temp.total(fare_compute(0, 100, 0, 0, 1, 1.12, 0)), 100, '112 FCFA rounds down to 100');
select is(pg_temp.total(fare_compute(300, 100, 25, 500, 1, 0, 2)), 500, 'never below the minimum fare');
select is(pg_temp.item(fare_compute(300, 100, 25, 500, 1, 0, 2), 'minimum'), 150, 'the minimum-fare adjustment is a line item');
select is(pg_temp.total(fare_compute(300, 100, 25, 500, 1, 500, 1200)), 80300, 'large distance: 500 km');

select is_empty($$
  select f from (select fare_compute(round((random() * 2000)::numeric), round((random() * 400)::numeric), round((random() * 80)::numeric), round((random() * 3000)::numeric),
                                     1 + round((random() * 2)::numeric, 2), round((random() * 120)::numeric, 3), (random() * 300)::int,
                                     random() < 0.5) as f
                   from generate_series(1, 3000)) x
   where pg_temp.items_sum(f) <> pg_temp.total(f) or pg_temp.total(f) % 25 <> 0 and not (f -> 'items' @> '[{"code":"minimum"}]')
$$, 'line items always add up exactly to the total (3000 random rules)');

select is_empty($$
  select i from (select fare_compute(round((random() * 2000)::numeric), round((random() * 400)::numeric), round((random() * 80)::numeric), round((random() * 3000)::numeric),
                                     1 + round((random() * 2)::numeric, 2), round((random() * 120)::numeric, 3), (random() * 300)::int, true) as f
                   from generate_series(1, 500)) x, jsonb_array_elements(f -> 'items') i
   where jsonb_typeof(i -> 'amount_xaf') <> 'number' or (i ->> 'amount_xaf')::numeric <> trunc((i ->> 'amount_xaf')::numeric)
$$, 'every amount is a whole number of FCFA');

-- ---------------------------------------------------------------- same prices as before (multiplier 1)
select is_empty($$
  select v, d from unnest(array['moto', 'taxi', 'tricycle', 'truck']) v, generate_series(0, 120000, 97) d
   where pg_temp.total(fare_trip_distance(v, d, '2026-12-29 12:00+01')) <> pg_temp.legacy_fare(v, d)
$$, 'engine = old formula for every vehicle, 0 to 120 km every 97 m');

select is_empty($$
  select v, d from unnest(array['moto', 'taxi', 'tricycle', 'truck']) v, generate_series(0, 60000, 113) d
   where (select coalesce(max(night_multiplier), 1) from pricing_rules where vehicle_type::text = v) = 1
     and pg_temp.total(fare_trip_distance(v, d, '2026-12-29 23:30+01')) <> pg_temp.legacy_fare(v, d)
$$, 'with multiplier 1, night prices are the same as day prices');

select is_empty($$
  with p as (select 2 + random() * 10 as plat, 9 + random() * 6 as plng, random() as a, random() as b,
                    (array['moto', 'taxi', 'tricycle', 'truck'])[1 + (random() * 3)::int] as v from generate_series(1, 300)),
       q as (select *, plat + (a - 0.5) * 0.2 as dlat, plng + (b - 0.5) * 0.2 as dlng, case when a < 0.3 then null else (b * 30000)::int end as road from p),
       s as (select *, distance_m(plat, plng, dlat, dlng) as straight from q)
  select * from s
   where (estimate_trip(plat, plng, dlat, dlng, v, road) ->> 'fare_estimate_xaf')::int
         <> pg_temp.legacy_fare(v, coalesce(least(greatest(road, straight), straight * 4 + 3000), straight))
     and (select coalesce(max(night_multiplier), 1) from pricing_rules where vehicle_type::text = v) = 1
$$, 'estimate_trip() (old phones) = old formula on 300 random trips');

select is_empty($$
  with p as (select (array['small', 'medium', 'large'])[1 + (random() * 2)::int] as s, 2 + random() * 10 as plat, 9 + random() * 6 as plng,
                    (random() - 0.5) * 0.3 as dy, (random() - 0.5) * 0.3 as dx from generate_series(1, 300))
  select * from p
   where pg_temp.total(fare_parcel(s, plat, plng, plat + dy, plng + dx))
         <> round(((case s when 'small' then 500 when 'medium' then 1000 else 2000 end)
                   + distance_m(plat, plng, plat + dy, plng + dx) / 1000.0 * (case when s = 'large' then 200 else 100 end)) / 25.0) * 25
$$, 'parcel prices = old create_parcel() formula on 300 random parcels');

-- ---------------------------------------------------------------- night fare
select is(fare_compute(300, 100, 25, 500, 1.5, 5, 12, true), fare_compute(300, 100, 25, 500, 1.5, 5, 12, true), 'the engine is deterministic');
select ok((fare_compute(300, 100, 25, 500, 1.5, 5, 12, true) ->> 'night')::boolean
          and pg_temp.total(fare_compute(300, 100, 25, 500, 1.5, 5, 12, true)) = 1650
          and pg_temp.item(fare_compute(300, 100, 25, 500, 1.5, 5, 12, true), 'night') = 550,
  'night with multiplier 1.5: 1100 becomes 1650, surcharge line 550');

-- An admin sets a night multiplier (rolled back at the end).
insert into pricing_rules (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier, updated_at)
values ('moto', 300, 100, 25, 500, 1.5, now() + interval '1 day');

select ok((fare_trip_distance('moto', 5000, '2026-12-29 23:30+01') ->> 'night')::boolean
          and pg_temp.total(fare_trip_distance('moto', 5000, '2026-12-29 23:30+01')) = 1650,
  'night fare at 23:30 in Douala');
select ok((fare_trip_distance('moto', 5000, '2026-12-29 22:00+01') ->> 'night')::boolean
          and (fare_trip_distance('moto', 5000, '2026-12-30 05:59+01') ->> 'night')::boolean,
  'night starts at 22:00 and still applies at 05:59');
select ok(not (fare_trip_distance('moto', 5000, '2026-12-30 06:00+01') ->> 'night')::boolean
          and not (fare_trip_distance('moto', 5000, '2026-12-29 21:59+01') ->> 'night')::boolean
          and pg_temp.total(fare_trip_distance('moto', 5000, '2026-12-29 12:00+01')) = 1100,
  'day fare from 06:00 to 21:59');
delete from pricing_rules where night_multiplier = 1.5 and vehicle_type = 'moto';

-- ---------------------------------------------------------------- signed quotes
insert into auth.users (instance_id, id, aud, role, is_anonymous, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-00000000f001', 'authenticated', 'authenticated', true, now(), now());

-- Visitors can get a quote (nothing is written), but not sign one or book with it.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select ok((select q ->> 'quote_id' like 'q1:moto:%' and pg_temp.items_sum(q) = (q ->> 'total_xaf')::int
                  and (q ->> 'expires_at')::timestamptz between now() + interval '9 minutes' and now() + interval '11 minutes'
             from (select quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) as q) x),
  'visitors get a quote: id, items adding up to the total, 10 minutes validity');
select throws_ok($$ select fare_quote_sign('x') $$, '42501', null, 'visitors cannot sign a quote');
select throws_ok($$ select create_trip_quoted('x', '{}', '{}') $$, '42501', null, 'visitors cannot book directly');
reset role;

create temp table quote_case as select quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'quote_id' as id;
grant select on quote_case to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000f001","role":"authenticated"}', true);

select throws_ok($$ select create_trip_quoted(regexp_replace((select id from quote_case), ':moto:', ':taxi:'),
                                              '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}') $$,
  'GQ001', 'invalid quote', 'a tampered quote (vehicle changed) is rejected');
select throws_ok($$ select create_trip_quoted(regexp_replace((select id from quote_case), '^((?:[^:]*:){8})[0-9]+', '\1' || '25'),
                                              '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}') $$,
  'GQ001', 'invalid quote', 'a tampered quote (price lowered) is rejected');
select throws_ok($$ select create_trip_quoted('rubbish', '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}') $$,
  'GQ001', 'invalid quote', 'a made-up quote is rejected');
select throws_ok($$ select create_trip_quoted((select id from quote_case), '{"lat":4.5776,"lng":13.6848}', '{"lat":4.6100,"lng":13.7000}') $$,
  'GQ003', 'quote does not match the trip', 'a quote for another destination is rejected');
reset role;

-- A correctly signed quote whose 10 minutes are over.
create temp table expired_case as
  select p || ':' || fare_quote_sign(p) as id
    from (select 'q1:moto:4.577600:13.684800:4.589500:13.696300:2300:6:925:0:' || extract(epoch from now() - interval '1 minute')::bigint as p) x;
grant select on expired_case to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000f001","role":"authenticated"}', true);
select throws_ok($$ select create_trip_quoted((select id from expired_case), '{"lat":4.5776,"lng":13.6848}', '{"lat":4.5895,"lng":13.6963}') $$,
  'GQ002', 'quote expired', 'an expired quote is rejected');
select is((create_trip_quoted((select id from quote_case), '{"lat":4.5776,"lng":13.6848,"label":"A"}', '{"lat":4.5895,"lng":13.6963,"label":"B"}',
                              p_passenger_phone => '+237 690 00 00 01', p_vtype => 'moto') ->> 'fare_estimate_xaf')::int,
          (quote_trip(4.5776, 13.6848, 4.5895, 13.6963, 'moto', 2300) ->> 'total_xaf')::int,
  'a valid quote books the trip at the quoted price');
reset role;

-- ---------------------------------------------------------------- phase gate: 100 random trips
-- 100 guests (one trip each, so the 2-pending-requests and hourly limits never interfere), random
-- pickups across the service area, random destinations up to ~11 km away, random road
-- distances (or none: straight-line fallback) and random vehicles.
select setseed(0.2612);
create temp table gate_trips as
  select n, ('00000000-0000-4000-b000-' || lpad(n::text, 12, '0'))::uuid as uid,
         (array['moto', 'taxi', 'tricycle', 'truck'])[1 + (random() * 3)::int] as v,
         plat, plng, plat + dy as dlat, plng + dx as dlng,
         case when r < 0.25 then null else (distance_m(plat, plng, plat + dy, plng + dx) * (1 + r))::int end as road
    from (select n, 2 + random() * 10.5 as plat, 9 + random() * 6.5 as plng, (random() - 0.5) * 0.2 as dy, (random() - 0.5) * 0.2 as dx,
                 random() as r
            from generate_series(1, 100) n) x;
insert into auth.users (instance_id, id, aud, role, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', true, now(), now() from gate_trips;
create temp table gate_results (n int, quoted int, booking uuid);
grant select on gate_trips to authenticated;
grant insert on gate_results to authenticated;

set local role authenticated;
do $$
declare t record; q jsonb; b jsonb;
begin
  for t in select * from gate_trips order by n loop
    perform set_config('request.jwt.claims', json_build_object('sub', t.uid, 'role', 'authenticated')::text, true);
    q := quote_trip(t.plat, t.plng, t.dlat, t.dlng, t.v, t.road);
    b := create_trip_quoted(q ->> 'quote_id', jsonb_build_object('lat', t.plat, 'lng', t.plng, 'label', 'Gate pickup'),
                            jsonb_build_object('lat', t.dlat, 'lng', t.dlng, 'label', 'Gate dropoff'), 'cash', p_passenger_phone => '690000001', p_vtype => t.v);
    insert into gate_results values (t.n, (q ->> 'total_xaf')::int, (b ->> 'id')::uuid);
  end loop;
end $$;
reset role;

select is((select count(*)::int from gate_results r join bookings b on b.id = r.booking where b.fare_estimate_xaf = r.quoted), 100,
  'phase gate: on 100 random trips the stored price (fare_estimate_xaf) = the quoted price');

select * from finish();
rollback;
