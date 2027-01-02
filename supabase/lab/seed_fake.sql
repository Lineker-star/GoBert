-- FAKE data for the Test Lab only. Every name, phone number and e-mail is invented
-- (phones +23760000xxxx, e-mails @example.test). Run it through scripts/lab/seed.sh, which
-- refuses any database that is not on localhost.
--   2 towns · 200 customers · 100 riders in every status · 20 businesses · 100 rental vehicles
--   2,000 trips · 300 parcels · 50 rentals · one admin per role (super_admin, support, verifier, finance)
begin;

-- Safety net in SQL too: real GoBert data never has these fake markers missing.
do $$ begin
  if exists (select 1 from auth.users where email not like '%@example.test' and email is not null and email not like '%@gobert.test') then
    raise exception 'This database already holds real-looking accounts: refusing to seed.';
  end if;
end $$;

create temp table towns as
  select name, lat, lng, row_number() over (order by name) as n from cities where name in ('Bertoua', 'Douala');
do $$ begin
  if (select count(*) from towns) <> 2 then raise exception 'cities Bertoua and Douala are missing (migration 0009 not applied?)'; end if;
end $$;

-- ------------------------------------------------------------------ accounts
create temp table fake_users as
  select gen_random_uuid() as id, kind, i,
         '+23760000' || lpad((case kind when 'customer' then 0 when 'rider' then 300 when 'business' then 500 when 'admin' then 700 when 'support' then 800 when 'verifier' then 810 else 820 end + i)::text, 4, '0') as phone,
         kind || i || '@example.test' as email
    from (select 'customer' as kind, generate_series(1, 200) as i
          union all select 'rider', generate_series(1, 100)
          union all select 'business', generate_series(1, 20)
          union all select 'admin', 1
          union all select 'support', 1
          union all select 'verifier', 1
          union all select 'finance', 1) x;

insert into auth.users (instance_id, id, aud, role, email, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', id, 'authenticated', 'authenticated', email, substr(phone, 2), false, now() - (i || ' days')::interval, now()
  from fake_users;

insert into profiles (user_id, role, provider_kind, full_name, phone, email, city, language)
select u.id,
       case when u.kind = 'customer' then 'passenger' when u.kind in ('admin', 'support', 'verifier', 'finance') then 'admin' else 'provider' end::user_role,
       case u.kind when 'rider' then 'rider' when 'business' then 'business' end::provider_kind,
       'Test ' || initcap(u.kind) || ' ' || u.i, u.phone, u.email,
       (select name from towns where n = 1 + u.i % 2), case when u.i % 3 = 0 then 'en' else 'fr' end
  from fake_users u;
insert into admin_roles (user_id, role)
select id, case kind when 'admin' then 'super_admin' else kind end from fake_users where kind in ('admin', 'support', 'verifier', 'finance');

-- ------------------------------------------------------------------ riders (every status) and businesses
create temp table fake_providers as
  select gen_random_uuid() as id, u.id as owner, u.kind, u.i, u.phone,
         case when u.kind = 'business' then 'approved'
              else (array['approved', 'approved', 'approved', 'approved', 'pending', 'draft', 'suspended', 'rejected', 'changes_requested', 'approved'])[1 + u.i % 10] end::verification_status as status,
         (array['moto', 'moto', 'moto', 'taxi', 'tricycle', 'truck'])[1 + u.i % 6] as vtype,
         t.name as town, t.lat + ((u.i % 9) - 4) * 0.004 as lat, t.lng + ((u.i % 7) - 3) * 0.004 as lng
    from fake_users u join towns t on t.n = 1 + u.i % 2
   where u.kind in ('rider', 'business');

insert into providers (id, owner_user_id, profile_id, kind, display_name, verification_status, phone, city_name, lat, lng,
                       is_online, last_seen_at, services, service, vehicle, business, rating_avg, rating_count, submitted_at, reviewed_at)
select p.id, p.owner, (select id from profiles where user_id = p.owner), p.kind::provider_kind,
       case when p.kind = 'business' then 'Test Transport ' || p.i else 'Test Rider ' || p.i end,
       p.status, p.phone, p.town, p.lat, p.lng,
       p.status = 'approved' and p.i % 2 = 0, now() - ((p.i % 20) || ' minutes')::interval,
       case when p.kind = 'business' then array['rent', 'express'] when p.vtype = 'truck' then array['cargo'] when p.vtype = 'taxi' then array['ride', 'express'] else array['moto', 'express'] end,
       case when p.kind = 'business' then 'rent' when p.vtype = 'truck' then 'cargo' when p.vtype = 'taxi' then 'ride' else 'moto' end,
       case when p.kind = 'rider' then jsonb_build_object('type', p.vtype, 'brand', 'TestBrand', 'model', 'T' || p.i, 'plate', 'LT ' || lpad(p.i::text, 3, '0') || ' AA', 'color', 'Rouge') end,
       case when p.kind = 'business' then jsonb_build_object('name', 'Test Transport ' || p.i, 'type', 'car_rental', 'registration_number', 'RC/TEST/' || p.i) end,
       round((3.5 + (p.i % 15) / 10.0)::numeric, 1), p.i % 40, now() - interval '10 days', case when p.status <> 'pending' then now() - interval '5 days' end
  from fake_providers p;

-- ------------------------------------------------------------------ 100 rental vehicles
create temp table fake_vehicles as
  select gen_random_uuid() as id, p.id as provider_id, v as i
    from fake_providers p, generate_series(1, 5) v where p.kind = 'business';
insert into rental_vehicles (id, provider_id, type, brand, model, plate, seats, price_per_hour_xaf, price_per_day_xaf, with_driver, deposit_xaf)
select v.id, v.provider_id, (array['car', 'van', 'truck', 'moto', 'car'])[v.i], 'TestCar', 'M' || v.i,
       'LR ' || lpad((row_number() over ())::text, 3, '0') || ' BB', 4 + v.i, 2000 + 500 * v.i, 12000 + 3000 * v.i, v.i % 2 = 0, 20000
  from fake_vehicles v;

-- ------------------------------------------------------------------ 2,000 trips
insert into bookings (passenger_user, passenger_name, passenger_phone, provider_id, vehicle_type, status,
                      pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, pickup, dropoff, pickup_label, dropoff_label,
                      fare_estimate_xaf, fare_final_xaf, distance_m, eta_min, payment_method, city, created_at, accepted_at, completed_at, rating)
select c.id, 'Test Customer ' || c.i, c.phone,
       case when s.status in ('completed', 'cancelled') then r.id end,
       r.vtype::vehicle_type, s.status::booking_status,
       t.lat + 0.01, t.lng, t.lat - 0.01, t.lng + 0.01,
       st_setsrid(st_makepoint(t.lng, t.lat + 0.01), 4326)::geography, st_setsrid(st_makepoint(t.lng + 0.01, t.lat - 0.01), 4326)::geography,
       'Test pickup', 'Test destination', 500 + 25 * (g % 40), case when s.status = 'completed' then 500 + 25 * (g % 40) end,
       1000 + 50 * (g % 60), 5 + g % 20, (array['cash', 'mtn_momo', 'orange_money'])[1 + g % 3]::payment_method, t.name,
       now() - (g || ' hours')::interval, now() - (g || ' hours')::interval + interval '1 minute',
       case when s.status = 'completed' then now() - (g || ' hours')::interval + interval '20 minutes' end,
       case when s.status = 'completed' and g % 3 = 0 then 3 + g % 3 end
  from generate_series(1, 2000) g
  join lateral (select * from fake_users where kind = 'customer' and i = 1 + g % 200) c on true
  join lateral (select * from fake_providers where kind = 'rider' and status = 'approved' order by i offset g % (select count(*) from fake_providers where kind = 'rider' and status = 'approved') limit 1) r on true
  join lateral (select (array['completed', 'completed', 'completed', 'completed', 'cancelled', 'expired', 'completed', 'cancelled'])[1 + g % 8] as status) s on true
  join towns t on t.name = r.town;

-- ------------------------------------------------------------------ 300 parcels
insert into parcels (sender_user, sender_name, sender_phone, receiver_name, receiver_phone, pickup, dropoff, size, fare_xaf, otp, status, provider_id, city, created_at)
select c.id, 'Test Customer ' || c.i, c.phone, 'Test Receiver ' || g, '+23760009' || lpad(g::text, 3, '0'),
       jsonb_build_object('lat', t.lat, 'lng', t.lng, 'label', 'Test pickup'), jsonb_build_object('lat', t.lat + 0.01, 'lng', t.lng, 'label', 'Test drop-off'),
       (array['small', 'medium', 'large'])[1 + g % 3], 500 + 100 * (g % 10), lpad((1000 + g)::text, 4, '0'),
       (array['delivered', 'delivered', 'in_transit', 'requested', 'cancelled'])[1 + g % 5],
       case when g % 5 not in (3, 4) then b.id end, t.name, now() - (g || ' hours')::interval
  from generate_series(1, 300) g
  join lateral (select * from fake_users where kind = 'customer' and i = 1 + g % 200) c on true
  join lateral (select * from fake_providers where kind = 'business' order by i offset g % 20 limit 1) b on true
  join towns t on t.name = b.town;

-- ------------------------------------------------------------------ 50 rentals (no two confirmed on the same days)
insert into rental_requests (vehicle_id, vehicle_label, provider_id, customer_user, customer_name, phone, start_date, end_date, total_xaf, deposit_xaf, status)
select v.id, 'TestCar M' || v.i, v.provider_id, c.id, 'Test Customer ' || c.i, c.phone,
       current_date + g, current_date + g + 1, 2 * (12000 + 3000 * v.i), 20000,
       (array['requested', 'confirmed', 'completed', 'declined', 'cancelled'])[1 + g % 5]
  from generate_series(1, 50) g
  join lateral (select * from fake_vehicles order by provider_id, i offset (g - 1) * 2 limit 1) v on true
  join lateral (select * from fake_users where kind = 'customer' and i = 1 + (g * 7) % 200) c on true;

do $$ begin
  raise notice 'seeded: % accounts, % providers, % vehicles, % trips, % parcels, % rentals',
    (select count(*) from auth.users where email like '%@example.test'),
    (select count(*) from providers where display_name like 'Test %'),
    (select count(*) from rental_vehicles where brand = 'TestCar'),
    (select count(*) from bookings where passenger_name like 'Test %'),
    (select count(*) from parcels where sender_name like 'Test %'),
    (select count(*) from rental_requests where customer_name like 'Test %');
end $$;
commit;
