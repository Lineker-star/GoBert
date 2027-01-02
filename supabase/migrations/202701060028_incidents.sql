-- Phase 8, item 7 (disputes, incidents, SOS): one file per problem, from the trip to its end.
--
--  1. Customers and riders report a problem on a trip they took part in (dispute, safety, lost
--     item, accident, other): report_incident(). Five a day per person.
--  2. SOS: during a trip, either side raises an alert with its position (raise_sos). It opens an
--     urgent incident, notifies every admin, and the console rings until someone takes it.
--     The app still calls 117 as well. Three an hour per person.
--  3. Support works the file: take it, notes, status, resolution (the reporter is told).
--     admin_alerts() is the light call the console makes every few seconds for the alarm.
-- Adds objects only. Rollback: a new migration.

insert into private.admin_permissions (fn, roles, reauth) values
  ('admin_incidents',        '{support}', false),
  ('admin_incident',         '{support}', false),
  ('admin_update_incident',  '{support}', false),
  ('admin_alerts',           '{support,verifier,finance}', false)
on conflict (fn) do update set roles = excluded.roles, reauth = excluded.reauth;

create table if not exists incidents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sos', 'dispute', 'safety', 'lost_item', 'accident', 'other')),
  booking_id uuid references bookings (id) on delete set null,
  provider_id uuid references providers (id) on delete set null,
  reporter uuid references auth.users (id) on delete set null,
  reporter_side text check (reporter_side in ('customer', 'provider')),
  description text check (length(description) <= 1000),
  priority text not null default 'normal' check (priority in ('normal', 'high', 'urgent')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'closed')),
  assigned_to uuid references auth.users (id) on delete set null,
  resolution text check (length(resolution) <= 1000),
  sos_id uuid references sos_alerts (id) on delete set null,
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists incidents_open_idx on incidents (priority, created_at) where status in ('open', 'in_progress');
create index if not exists incidents_booking_idx on incidents (booking_id);
create index if not exists incidents_reporter_idx on incidents (reporter);
alter table incidents enable row level security;
revoke all on incidents from public, anon, authenticated;

create table if not exists incident_notes (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references incidents (id) on delete cascade,
  author uuid references auth.users (id) on delete set null,
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists incident_notes_incident_idx on incident_notes (incident_id, created_at);
alter table incident_notes enable row level security;
revoke all on incident_notes from public, anon, authenticated;

-- Which side of the trip the caller is on (null when not part of it).
create or replace function private.booking_side(p_booking uuid, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when b.passenger_user = p_user then 'customer'
              when exists (select 1 from providers p where p.id = b.provider_id and p.owner_user_id = p_user) then 'provider' end
    from bookings b where b.id = p_booking;
$$;
revoke all on function private.booking_side(uuid, uuid) from public, anon, authenticated;

create or replace function report_incident(p_booking uuid, p_kind text, p_description text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); v_side text; v_id uuid; v_provider uuid;
begin
  if v_me is null or not is_registered() then raise exception 'sign in required' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('dispute', 'safety', 'lost_item', 'accident', 'other') then
    raise exception 'invalid kind' using errcode = '22023';
  end if;
  if coalesce(length(trim(p_description)), 0) not between 10 and 1000 then
    raise exception 'describe the problem in 10 to 1000 characters' using errcode = '22023', hint = 'description';
  end if;
  v_side := private.booking_side(p_booking, v_me);
  if v_side is null then raise exception 'not your trip' using errcode = '42501'; end if;
  perform rate_hit('incident', v_me, 5, interval '1 day');
  select provider_id into v_provider from bookings where id = p_booking;
  insert into incidents (kind, booking_id, provider_id, reporter, reporter_side, description, priority)
  values (p_kind, p_booking, v_provider, v_me, v_side, trim(p_description),
          case when p_kind in ('safety', 'accident') then 'high' else 'normal' end)
  returning id into v_id;
  perform notify_user(v_me, 'incident_received', jsonb_build_object('ref', left(v_id::text, 8)));
  return v_id;
end $$;

create or replace function raise_sos(p_booking uuid, p_lat double precision default null, p_lng double precision default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); v_side text; v_status booking_status; v_sos uuid; v_id uuid; v_provider uuid;
        v_lat double precision := case when p_lat between 1.5 and 13.5 and p_lng between 8 and 16.5 then p_lat end;
        v_lng double precision := case when p_lat between 1.5 and 13.5 and p_lng between 8 and 16.5 then p_lng end;
begin
  if v_me is null or not is_registered() then raise exception 'sign in required' using errcode = '42501'; end if;
  v_side := private.booking_side(p_booking, v_me);
  if v_side is null then raise exception 'not your trip' using errcode = '42501'; end if;
  select status, provider_id into v_status, v_provider from bookings where id = p_booking;
  if v_status not in ('accepted', 'arriving', 'in_progress') then
    raise exception 'an alert can be raised only during a trip' using errcode = '22023', hint = 'not_active';
  end if;
  perform rate_hit('sos', v_me, 3, interval '1 hour');
  -- One open alert per trip and person: pressing again refreshes the position.
  select id into v_id from incidents
   where booking_id = p_booking and reporter = v_me and kind = 'sos' and status in ('open', 'in_progress') limit 1;
  if v_id is not null then
    update incidents set lat = coalesce(v_lat, lat), lng = coalesce(v_lng, lng), updated_at = now() where id = v_id;
    return v_id;
  end if;
  insert into sos_alerts (booking_id, user_id, location, status)
  values (p_booking, v_me, case when v_lat is not null then st_setsrid(st_makepoint(v_lng, v_lat), 4326)::geography end, 'open')
  returning id into v_sos;
  insert into incidents (kind, booking_id, provider_id, reporter, reporter_side, description, priority, sos_id, lat, lng)
  values ('sos', p_booking, v_provider, v_me, v_side, 'SOS', 'urgent', v_sos, v_lat, v_lng)
  returning id into v_id;
  perform notify_user(p.user_id, 'sos_alert', jsonb_build_object('ref', left(v_id::text, 8)))
     from profiles p join admin_roles r on r.user_id = p.user_id where p.role = 'admin' and not p.is_blocked;
  return v_id;
end $$;

-- The caller's own reports and where they stand.
create or replace function my_incidents() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'status', i.status, 'booking_id', i.booking_id,
                                               'created_at', i.created_at, 'resolution', case when i.status in ('resolved', 'closed') then i.resolution end)
                            order by i.created_at desc), '[]')
    from (select * from incidents where reporter = auth.uid() order by created_at desc limit 50) i;
$$;

-- ---------------------------------------------------------------- console
create or replace function admin_alerts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object(
    'sos_open', (select count(*) from incidents where kind = 'sos' and status = 'open'),
    'sos_latest_at', (select max(created_at) from incidents where kind = 'sos' and status = 'open'),
    'incidents_open', (select count(*) from incidents where status in ('open', 'in_progress')));
end $$;

create or replace function private.incident_json(i incidents) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', i.id, 'kind', i.kind, 'status', i.status, 'priority', i.priority, 'description', i.description,
    'reporter_side', i.reporter_side, 'reporter_name', (select full_name from profiles where user_id = i.reporter),
    'reporter_phone', (select phone from profiles where user_id = i.reporter),
    'booking_id', i.booking_id, 'provider_id', i.provider_id, 'provider_name', (select display_name from providers where id = i.provider_id),
    'assigned_to_name', (select full_name from profiles where user_id = i.assigned_to), 'assigned_to_me', i.assigned_to = auth.uid(),
    'resolution', i.resolution, 'lat', i.lat, 'lng', i.lng,
    'created_at', i.created_at, 'updated_at', i.updated_at, 'resolved_at', i.resolved_at);
$$;
revoke all on function private.incident_json(incidents) from public, anon, authenticated;

create or replace function admin_incidents(p_status text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((
    select jsonb_agg(private.incident_json(i) order by (i.status in ('open', 'in_progress')) desc,
                     array_position(array['urgent', 'high', 'normal'], i.priority), i.created_at desc)
      from (select * from incidents
             where case coalesce(p_status, 'active') when 'active' then status in ('open', 'in_progress') when 'all' then true else status = p_status end
             order by created_at desc limit 300) i), '[]');
end $$;

create or replace function admin_incident(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare i incidents;
begin
  perform require_admin();
  select * into i from incidents where id = p_id;
  if i.id is null then return null; end if;
  return private.incident_json(i) || jsonb_build_object(
    'booking', (select jsonb_build_object('id', b.id, 'status', b.status, 'vehicle_type', b.vehicle_type, 'pickup', b.pickup_label,
                                          'dropoff', b.dropoff_label, 'fare_xaf', coalesce(b.fare_final_xaf, b.fare_estimate_xaf),
                                          'created_at', b.created_at, 'passenger_name', b.passenger_name, 'passenger_phone', b.passenger_phone,
                                          'provider_phone', (select phone from providers where id = b.provider_id))
                  from bookings b where b.id = i.booking_id),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'at', n.created_at,
                                                           'author', (select full_name from profiles where user_id = n.author)) order by n.created_at)
                         from incident_notes n where n.incident_id = i.id), '[]'),
    'others', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'kind', o.kind, 'status', o.status, 'created_at', o.created_at)
                                         order by o.created_at desc)
                          from (select * from incidents where provider_id = i.provider_id and id <> i.id order by created_at desc limit 10) o), '[]'));
end $$;

-- Take the file, add a note, change its status. Resolving or closing needs a resolution, which the
-- reporter receives; an SOS is closed together with its alert.
create or replace function admin_update_incident(p_id uuid, p_status text default null, p_take boolean default false,
                                                 p_note text default null, p_resolution text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); i incidents; v_after incidents;
begin
  select * into i from incidents where id = p_id for update;
  if i.id is null then raise exception 'incident not found' using errcode = '22023'; end if;
  if p_status is not null and p_status not in ('open', 'in_progress', 'resolved', 'closed') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  if p_status in ('resolved', 'closed') and coalesce(length(trim(coalesce(p_resolution, i.resolution))), 0) < 5 then
    raise exception 'write the resolution (5 characters or more)' using errcode = '22023', hint = 'resolution';
  end if;
  if p_note is not null and length(trim(p_note)) > 0 then
    insert into incident_notes (incident_id, author, body) values (i.id, v_me, left(trim(p_note), 1000));
  end if;
  update incidents set
    status = coalesce(p_status, case when p_take and status = 'open' then 'in_progress' else status end),
    assigned_to = case when p_take then v_me else assigned_to end,
    resolution = coalesce(nullif(trim(p_resolution), ''), resolution),
    resolved_at = case when coalesce(p_status, status) in ('resolved', 'closed') then coalesce(resolved_at, now()) else null end,
    updated_at = now()
  where id = i.id returning * into v_after;
  if i.sos_id is not null and v_after.status is distinct from i.status then
    update sos_alerts set status = case when v_after.status in ('resolved', 'closed') then 'closed' else 'handled' end,
           handled_by = v_me, updated_at = now() where id = i.sos_id;
  end if;
  if v_after.status in ('resolved', 'closed') and i.status not in ('resolved', 'closed') then
    perform notify_user(i.reporter, 'incident_resolved', jsonb_build_object('ref', left(i.id::text, 8), 'resolution', v_after.resolution));
  end if;
  perform audit_change('incident', 'incident', i.id,
    jsonb_build_object('status', i.status, 'assigned_to', i.assigned_to, 'resolution', i.resolution),
    jsonb_build_object('status', v_after.status, 'assigned_to', v_after.assigned_to, 'resolution', v_after.resolution),
    jsonb_build_object('note', nullif(trim(coalesce(p_note, '')), '')));
  return private.incident_json(v_after);
end $$;

-- ---------------------------------------------------------------- live figures include incidents
create or replace function admin_live() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Africa/Douala')::date;
begin
  perform require_admin();
  return jsonb_build_object(
    'at', now(),
    'online_riders', (select count(*) from providers where kind = 'rider' and verification_status = 'approved' and is_online
                        and coalesce(last_seen_at, now()) > now() - interval '10 minutes'),
    'open_requests', (select count(*) from bookings where status in ('requested', 'offered')),
    'active_trips', (select count(*) from bookings where status in ('accepted', 'arriving', 'in_progress')),
    'requests_24h', (select count(*) from bookings where created_at > now() - interval '24 hours'),
    'unanswered_24h', (select count(*) from bookings where created_at > now() - interval '24 hours' and status = 'expired'),
    'unanswered_rate_24h', (select round(100.0 * count(*) filter (where status = 'expired') / nullif(count(*), 0), 1)
                              from bookings where created_at > now() - interval '24 hours'),
    'avg_wait_s_24h', (select round(extract(epoch from avg(accepted_at - created_at)))
                         from bookings where accepted_at is not null and created_at > now() - interval '24 hours'),
    'revenue_today_xaf', (select coalesce(sum(fare_final_xaf), 0) from bookings
                            where status = 'completed' and (completed_at at time zone 'Africa/Douala')::date = v_today),
    'completed_today', (select count(*) from bookings
                          where status = 'completed' and (completed_at at time zone 'Africa/Douala')::date = v_today),
    'pending_verifications', (select count(*) from providers where verification_status = 'pending'),
    'open_flags', (select count(*) from fraud_flags where status = 'open'),
    'pending_approvals', (select count(*) from approval_requests where status = 'pending' and expires_at > now()),
    'open_incidents', (select count(*) from incidents where status in ('open', 'in_progress')),
    'open_sos', (select count(*) from incidents where kind = 'sos' and status = 'open'));
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function report_incident(uuid, text, text), raise_sos(uuid, double precision, double precision), my_incidents() from public, anon;
grant execute on function report_incident(uuid, text, text), raise_sos(uuid, double precision, double precision), my_incidents() to authenticated;
revoke all on function admin_alerts(), admin_incidents(text), admin_incident(uuid), admin_update_incident(uuid, text, boolean, text, text) from public, anon;
grant execute on function admin_alerts(), admin_incidents(text), admin_incident(uuid), admin_update_incident(uuid, text, boolean, text, text) to authenticated;
