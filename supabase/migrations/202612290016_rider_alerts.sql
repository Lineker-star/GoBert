-- "Notify me when a rider is online" (finding L7).
--
-- When no rider is online near a customer, the customer (guest or registered) can leave one alert:
-- vehicle type and pickup point, valid 1 hour. When an approved, visible rider with that vehicle
-- goes online within the dispatch radius, the customer gets an in-app notification
-- 'rider_available' (and a push, once push-dispatch knows the kind). One alert per person; it is
-- deleted once used or when expired.
--
-- Also: a guest (anonymous session) must give a reachable phone number (at least 9 digits) to
-- request a trip, so a rider can call back. Enforced here for every booking path, old app versions
-- included; the app asks for it before sending.
--
-- Additive: one new table, four functions, two triggers. No existing row, column or function body
-- changes (set_online is untouched; the trigger watches providers.is_online).
-- Undo, if ever needed:
--   drop trigger if exists bookings_guest_phone on public.bookings;
--   drop function if exists public.bookings_guest_phone();
--   drop trigger if exists providers_rider_alerts on public.providers;
--   drop function if exists public.rider_alerts_on_online();
--   drop function if exists public.request_rider_alert(double precision, double precision, text);
--   drop function if exists public.cancel_rider_alert();
--   drop table if exists public.rider_alerts;

create table if not exists public.rider_alerts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  vehicle_type text not null check (vehicle_type in ('moto', 'taxi', 'tricycle', 'truck')),
  lat double precision not null,
  lng double precision not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 hour'
);
alter table public.rider_alerts enable row level security;
drop policy if exists "rider alerts own read" on public.rider_alerts;
create policy "rider alerts own read" on public.rider_alerts for select to authenticated using (user_id = auth.uid());
revoke all on public.rider_alerts from anon;
revoke insert, update, delete, truncate on public.rider_alerts from authenticated;
grant select on public.rider_alerts to authenticated;

-- Leaves (or replaces) the caller's alert. If a rider is already available, nothing is stored and
-- the app can simply book.
create or replace function public.request_rider_alert(p_lat double precision, p_lng double precision, p_vtype text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := require_user(); v_until timestamptz := now() + interval '1 hour';
begin
  if p_vtype not in ('moto', 'taxi', 'tricycle', 'truck') then raise exception 'invalid vehicle type'; end if;
  if p_lat is null or p_lng is null or not in_service_area(p_lat, p_lng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  perform check_rate('rider_alert', 10, interval '1 hour');
  delete from rider_alerts where expires_at < now();
  if exists (select 1 from providers p
              where p.is_online and p.vehicle ->> 'type' = p_vtype and p.owner_user_id is distinct from uid
                and provider_is_shown(p) and provider_is_live(p)
                and distance_m(p.lat, p.lng, p_lat, p_lng) <= dispatch_radius(p_vtype)) then
    return jsonb_build_object('available', true);
  end if;
  insert into rider_alerts (user_id, vehicle_type, lat, lng, created_at, expires_at)
  values (uid, p_vtype, p_lat, p_lng, now(), v_until)
  on conflict (user_id) do update set vehicle_type = excluded.vehicle_type, lat = excluded.lat, lng = excluded.lng,
                                      created_at = excluded.created_at, expires_at = excluded.expires_at;
  return jsonb_build_object('available', false, 'expires_at', v_until);
end $$;

create or replace function public.cancel_rider_alert() returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_user();
begin
  delete from rider_alerts where user_id = uid;
  return found;
end $$;

-- A rider just went online: tell the waiting customers nearby (once), then forget their alerts.
-- Never blocks the rider: any error here is only a warning.
create or replace function public.rider_alerts_on_online() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_type text := new.vehicle ->> 'type'; v_told int;
begin
  if v_type is null or new.lat is null or new.lng is null or not provider_is_shown(new) then return new; end if;
  with used as (
    delete from rider_alerts a
     where a.expires_at > now() and a.vehicle_type = v_type and a.user_id is distinct from new.owner_user_id
       and distance_m(new.lat, new.lng, a.lat, a.lng) <= dispatch_radius(a.vehicle_type)
    returning a.user_id, a.vehicle_type)
  select count(*) from (select notify_user(u.user_id, 'rider_available', jsonb_build_object('vehicle', u.vehicle_type)) from used u) x
    into v_told;
  return new;
exception when others then
  raise warning 'rider_alerts_on_online: %', sqlerrm;
  return new;
end $$;

drop trigger if exists providers_rider_alerts on public.providers;
create trigger providers_rider_alerts after update of is_online on public.providers
  for each row when (new.is_online and not coalesce(old.is_online, false))
  execute function public.rider_alerts_on_online();

revoke execute on function public.request_rider_alert(double precision, double precision, text) from public, anon;
grant execute on function public.request_rider_alert(double precision, double precision, text) to authenticated;
revoke execute on function public.cancel_rider_alert() from public, anon;
grant execute on function public.cancel_rider_alert() to authenticated;
revoke execute on function public.rider_alerts_on_online() from public, anon, authenticated;

-- Guests must leave a phone number a rider can call (finding L7).
create or replace function public.bookings_guest_phone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from auth.users u where u.id = new.passenger_user and u.is_anonymous)
     and length(regexp_replace(coalesce(new.passenger_phone, ''), '\D', '', 'g')) < 9 then
    raise exception 'a phone number is required' using errcode = 'P0001', hint = 'phone_required';
  end if;
  return new;
end $$;
revoke execute on function public.bookings_guest_phone() from public, anon, authenticated;

drop trigger if exists bookings_guest_phone on public.bookings;
create trigger bookings_guest_phone before insert on public.bookings
  for each row execute function public.bookings_guest_phone();
