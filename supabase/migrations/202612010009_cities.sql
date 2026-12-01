-- Cities: GoBert can serve any town in Cameroon.
--  * 95 towns in the 10 regions (coordinates: © OpenStreetMap contributors, ODbL).
--  * Admins add, edit or pause towns from the console, without a new release.
--  * A GPS position is matched to a town by distance relative to the town's size, so the outskirts
--    of a large city are not attributed to a small neighbouring town.

alter table cities add column if not exists lat double precision;
alter table cities add column if not exists lng double precision;
alter table cities add column if not exists radius_km numeric not null default 6 check (radius_km between 1 and 60);
alter table cities add column if not exists tier int not null default 3 check (tier between 1 and 3);

-- A name imported earlier with the wrong text encoding
update cities set name = 'Ngaoundéré' where name like 'Ngaound%' and name <> 'Ngaoundéré'
   and not exists (select 1 from cities x where x.name = 'Ngaoundéré');
create unique index if not exists cities_name_key on cities (name);

insert into cities as c (name, region, lat, lng, radius_km, tier, is_active, center)
select v.name, v.region, v.lat, v.lng, v.radius_km, v.tier, true, st_setsrid(st_makepoint(v.lng, v.lat), 4326)::geography
  from (values
  ('Yaoundé', 'Centre', 3.869, 11.5213, 20, 1),
  ('Mbalmayo', 'Centre', 3.5152, 11.5031, 8, 2),
  ('Bafia', 'Centre', 4.7399, 11.2206, 8, 2),
  ('Obala', 'Centre', 4.1657, 11.5347, 5, 3),
  ('Akonolinga', 'Centre', 3.7734, 12.2449, 5, 3),
  ('Nanga-Eboko', 'Centre', 4.6666, 12.3731, 5, 3),
  ('Éséka', 'Centre', 3.6413, 10.7742, 5, 3),
  ('Mfou', 'Centre', 3.7159, 11.6432, 5, 3),
  ('Monatélé', 'Centre', 4.2589, 11.2044, 5, 3),
  ('Ntui', 'Centre', 4.4459, 11.6281, 5, 3),
  ('Sa''a', 'Centre', 4.3615, 11.4399, 5, 3),
  ('Soa', 'Centre', 3.9782, 11.5931, 5, 3),
  ('Mbandjock', 'Centre', 4.4462, 11.9025, 5, 3),
  ('Douala', 'Littoral', 4.0429, 9.7062, 20, 1),
  ('Nkongsamba', 'Littoral', 4.9525, 9.9392, 8, 2),
  ('Edéa', 'Littoral', 3.799, 10.1266, 8, 2),
  ('Loum', 'Littoral', 4.7201, 9.7275, 5, 3),
  ('Mbanga', 'Littoral', 4.4991, 9.5657, 5, 3),
  ('Manjo', 'Littoral', 4.8475, 9.823, 5, 3),
  ('Melong', 'Littoral', 5.1216, 9.9492, 5, 3),
  ('Njombé', 'Littoral', 4.5867, 9.6529, 5, 3),
  ('Dizangué', 'Littoral', 3.7466, 10.0181, 5, 3),
  ('Yabassi', 'Littoral', 4.4604, 9.9709, 5, 3),
  ('Buea', 'Sud-Ouest', 4.1568, 9.2316, 12, 1),
  ('Limbé', 'Sud-Ouest', 4.0103, 9.2071, 8, 2),
  ('Kumba', 'Sud-Ouest', 4.6378, 9.4409, 12, 1),
  ('Tiko', 'Sud-Ouest', 4.0756, 9.365, 8, 2),
  ('Mutengene', 'Sud-Ouest', 4.0901, 9.317, 5, 3),
  ('Muyuka', 'Sud-Ouest', 4.2862, 9.4077, 5, 3),
  ('Mamfe', 'Sud-Ouest', 5.7528, 9.3152, 8, 2),
  ('Tombel', 'Sud-Ouest', 4.75, 9.6692, 5, 3),
  ('Mundemba', 'Sud-Ouest', 4.969, 8.9094, 5, 3),
  ('Bamenda', 'Nord-Ouest', 5.9614, 10.1517, 12, 1),
  ('Kumbo', 'Nord-Ouest', 6.2109, 10.6868, 8, 2),
  ('Wum', 'Nord-Ouest', 6.3878, 10.0766, 5, 3),
  ('Fundong', 'Nord-Ouest', 6.2803, 10.2841, 5, 3),
  ('Nkambé', 'Nord-Ouest', 6.5784, 10.7062, 5, 3),
  ('Ndop', 'Nord-Ouest', 5.9892, 10.4362, 5, 3),
  ('Bali', 'Nord-Ouest', 5.8879, 10.011, 5, 3),
  ('Mbengwi', 'Nord-Ouest', 6.0032, 10.0138, 5, 3),
  ('Bafoussam', 'Ouest', 5.4759, 10.4218, 12, 1),
  ('Dschang', 'Ouest', 5.447, 10.0533, 8, 2),
  ('Foumban', 'Ouest', 5.7282, 10.8972, 8, 2),
  ('Mbouda', 'Ouest', 5.6274, 10.2547, 8, 2),
  ('Bafang', 'Ouest', 5.1587, 10.1797, 8, 2),
  ('Bangangté', 'Ouest', 5.1396, 10.5235, 8, 2),
  ('Foumbot', 'Ouest', 5.5109, 10.6381, 5, 3),
  ('Baham', 'Ouest', 5.3346, 10.3684, 5, 3),
  ('Bandjoun', 'Ouest', 5.3749, 10.4122, 5, 3),
  ('Magba', 'Ouest', 5.9657, 11.2252, 5, 3),
  ('Batié', 'Ouest', 5.3135, 10.3242, 5, 3),
  ('Ebolowa', 'Sud', 2.9194, 11.1517, 12, 1),
  ('Sangmélima', 'Sud', 2.9362, 11.9756, 8, 2),
  ('Kribi', 'Sud', 2.9434, 9.9127, 8, 2),
  ('Ambam', 'Sud', 2.3851, 11.2669, 5, 3),
  ('Campo', 'Sud', 2.378, 9.8299, 5, 3),
  ('Lolodorf', 'Sud', 3.2341, 10.728, 5, 3),
  ('Djoum', 'Sud', 2.6723, 12.6781, 5, 3),
  ('Zoétélé', 'Sud', 3.2507, 11.8865, 5, 3),
  ('Kyé-Ossi', 'Sud', 2.1853, 11.3373, 5, 3),
  ('Bertoua', 'Est', 4.5776, 13.6844, 12, 1),
  ('Batouri', 'Est', 4.4356, 14.3647, 8, 2),
  ('Abong-Mbang', 'Est', 3.9884, 13.1717, 8, 2),
  ('Yokadouma', 'Est', 3.5153, 15.051, 8, 2),
  ('Bélabo', 'Est', 4.9203, 13.291, 5, 3),
  ('Garoua-Boulaï', 'Est', 5.8948, 14.5472, 8, 2),
  ('Doumé', 'Est', 4.2401, 13.453, 5, 3),
  ('Lomié', 'Est', 3.1598, 13.6183, 5, 3),
  ('Moloundou', 'Est', 2.0436, 15.2166, 5, 3),
  ('Bétaré-Oya', 'Est', 5.5885, 14.0864, 5, 3),
  ('Dimako', 'Est', 4.3786, 13.578, 5, 3),
  ('Kentzou', 'Est', 4.1735, 15.0316, 5, 3),
  ('Ngaoundéré', 'Adamaoua', 7.3212, 13.5878, 12, 1),
  ('Meiganga', 'Adamaoua', 6.5172, 14.2948, 8, 2),
  ('Tibati', 'Adamaoua', 6.4659, 12.6251, 5, 3),
  ('Banyo', 'Adamaoua', 6.7485, 11.8046, 5, 3),
  ('Tignère', 'Adamaoua', 7.3732, 12.6529, 5, 3),
  ('Ngaoundal', 'Adamaoua', 6.4683, 13.2693, 5, 3),
  ('Bankim', 'Adamaoua', 6.0828, 11.4874, 5, 3),
  ('Garoua', 'Nord', 9.3071, 13.3935, 12, 1),
  ('Guider', 'Nord', 9.9303, 13.9468, 8, 2),
  ('Figuil', 'Nord', 9.7605, 13.96, 5, 3),
  ('Pitoa', 'Nord', 9.3861, 13.5011, 5, 3),
  ('Poli', 'Nord', 8.4764, 13.2424, 5, 3),
  ('Touboro', 'Nord', 7.7689, 15.347, 5, 3),
  ('Tcholliré', 'Nord', 8.4033, 14.1675, 5, 3),
  ('Lagdo', 'Nord', 9.0575, 13.6654, 5, 3),
  ('Maroua', 'Extrême-Nord', 10.6033, 14.3282, 12, 1),
  ('Kousséri', 'Extrême-Nord', 12.0831, 15.0191, 12, 1),
  ('Mokolo', 'Extrême-Nord', 10.741, 13.7987, 8, 2),
  ('Yagoua', 'Extrême-Nord', 10.3444, 15.2266, 8, 2),
  ('Mora', 'Extrême-Nord', 11.0484, 14.1343, 8, 2),
  ('Kaélé', 'Extrême-Nord', 10.1096, 14.4461, 5, 3),
  ('Maga', 'Extrême-Nord', 10.8416, 14.9527, 5, 3),
  ('Waza', 'Extrême-Nord', 11.4005, 14.5681, 5, 3)
  ) as v (name, region, lat, lng, radius_km, tier)
on conflict (name) do update set
  region = excluded.region, lat = excluded.lat, lng = excluded.lng, radius_km = excluded.radius_km, tier = excluded.tier,
  center = excluded.center, is_active = true, updated_at = now()
  where c.lat is null; -- first import only: later admin changes are kept

-- The service covers Cameroon (with a small margin at the borders).
create or replace function in_service_area(p_lat double precision, p_lng double precision) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(p_lat between 1.5 and 13.2 and p_lng between 8.3 and 16.4, false);
$$;

-- Town of a GPS position, or null when the nearest one is more than 60 km away.
create or replace function nearest_city(p_lat double precision, p_lng double precision) returns text
language sql stable security definer set search_path = public as $$
  select x.name
    from (select c.name, c.radius_km, distance_m(c.lat, c.lng, p_lat, p_lng) as d from cities c
           where c.is_active and c.lat is not null
             and c.lat between p_lat - 0.6 and p_lat + 0.6 and c.lng between p_lng - 0.6 and p_lng + 0.6) x
   where in_service_area(p_lat, p_lng) and x.d <= 60000
   order by x.d / x.radius_km limit 1;
$$;

-- The exact name of an active town, or null.
create or replace function valid_city(p_name text) returns text
language sql stable security definer set search_path = public as $$
  select name from cities where is_active and name = trim(p_name);
$$;

create index if not exists providers_city_idx on providers (city_name, verification_status);
create index if not exists profiles_city_idx on profiles (city);

-- Towns customers can browse, with what is published in each of them.
create or replace function list_cities() returns jsonb
language sql stable security definer set search_path = public as $$
  with n as (
    select p.city_name, count(*) filter (where p.kind = 'rider') as riders, count(*) filter (where p.kind = 'business') as businesses,
           count(*) filter (where provider_is_live(p)) as online
      from providers p where provider_is_shown(p) group by 1)
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', c.name, 'region', c.region, 'lat', c.lat, 'lng', c.lng, 'radius_km', c.radius_km, 'tier', c.tier,
           'riders', coalesce(n.riders, 0), 'businesses', coalesce(n.businesses, 0), 'online', coalesce(n.online, 0))
           order by c.tier, c.name), '[]')
    from cities c left join n on n.city_name = c.name
   where c.is_active and c.lat is not null;
$$;

create or replace function admin_cities() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'name', c.name, 'region', c.region, 'lat', c.lat, 'lng', c.lng, 'radius_km', c.radius_km, 'tier', c.tier, 'is_active', c.is_active,
      'users', (select count(*) from profiles pr where pr.city = c.name and pr.user_id is not null),
      'providers', (select count(*) from providers p where p.city_name = c.name and provider_is_shown(p)),
      'pending', (select count(*) from providers p where p.city_name = c.name and p.verification_status = 'pending' and not p.is_demo))
      order by c.region, c.tier, c.name) from cities c), '[]');
end $$;

-- Create or edit a town (the name identifies it and cannot be changed).
create or replace function admin_save_city(p_name text, p_region text, p_lat double precision, p_lng double precision,
                                           p_radius_km numeric, p_tier int, p_active boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_name text := trim(p_name);
begin
  perform require_admin();
  if coalesce(length(v_name), 0) not between 2 and 60 or coalesce(length(trim(p_region)), 0) not between 2 and 40 then
    raise exception 'name and region are required';
  end if;
  if not in_service_area(p_lat, p_lng) then raise exception 'coordinates must be in Cameroon'; end if;
  if p_radius_km is null or p_radius_km not between 1 and 60 or p_tier is null or p_tier not between 1 and 3 then raise exception 'invalid radius or size'; end if;
  insert into cities (name, region, lat, lng, radius_km, tier, is_active, center)
  values (v_name, trim(p_region), p_lat, p_lng, p_radius_km, p_tier, coalesce(p_active, true),
          st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography)
  on conflict (name) do update set region = excluded.region, lat = excluded.lat, lng = excluded.lng, radius_km = excluded.radius_km,
    tier = excluded.tier, is_active = excluded.is_active, center = excluded.center, updated_at = now();
  perform audit('city', 'city', null, jsonb_build_object('reason', v_name || case when coalesce(p_active, true) then '' else ' (paused)' end));
  return true;
end $$;

revoke execute on function in_service_area(double precision, double precision), valid_city(text), nearest_city(double precision, double precision),
  list_cities(), admin_cities(), admin_save_city(text, text, double precision, double precision, numeric, int, boolean)
  from public, anon, authenticated;
grant execute on function list_cities() to anon, authenticated;
grant execute on function admin_cities(), admin_save_city(text, text, double precision, double precision, numeric, int, boolean) to authenticated;
