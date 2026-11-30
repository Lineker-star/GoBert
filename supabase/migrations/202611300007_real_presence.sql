-- "Online" must mean that a real person can answer.
--  * Demo/unclaimed profiles (no owner account) can never be online: nobody can accept the trip.
--  * A rider who closes the app without going offline stops being shown after 10 minutes.
-- The rider dashboard polls incoming_requests() while online, which now acts as a heartbeat.

create or replace function provider_is_live(p providers) returns boolean
language sql stable set search_path = public as $$
  select coalesce(p.is_online, false)
     and p.owner_user_id is not null
     and p.last_seen_at > now() - interval '10 minutes';
$$;

-- Correct the demo rows (reversible: only the flag changes, nothing is deleted).
update providers set is_online = false where owner_user_id is null and is_online;

create or replace function provider_json(p providers, p_view text default 'guest') returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'display_name', p.display_name,
    'owner_user_id', case when p_view = 'private' then p.owner_user_id end,
    'phone', case when p_view = 'private' then p.phone
                  when p_view = 'registered' and p.accepts_direct_calls then p.phone end,
    'whatsapp', case when p_view = 'private' then p.whatsapp
                     when p_view = 'registered' and p.accepts_direct_calls then p.whatsapp end,
    'city', coalesce(p.city_name, 'Bertoua'), 'bio', coalesce(p.bio, ''),
    'rating_avg', round(coalesce(p.rating_avg, 0)::numeric, 1), 'rating_count', coalesce(p.rating_count, 0),
    'trips_completed', p.trips_completed,
    'earnings_xaf', case when p_view = 'private' then p.earnings_xaf else 0 end,
    'accepts_direct_calls', coalesce(p.accepts_direct_calls, false),
    -- Owners see their own switch; everyone else sees whether the rider can really answer.
    'is_online', case when p_view = 'private' then coalesce(p.is_online, false) else coalesce(provider_is_live(p), false) end,
    'verification_status', p.verification_status,
    'review_note', case when p_view = 'private' then p.review_note end,
    'submitted_at', coalesce(p.submitted_at, p.created_at), 'reviewed_at', p.reviewed_at,
    'last_location', jsonb_build_object('lat', coalesce(p.lat, 4.5774), 'lng', coalesce(p.lng, 13.6846)),
    'service', coalesce(p.service, p.services[1], 'moto'), 'services', to_jsonb(p.services),
    'service_details', p.service_details, 'vehicle', p.vehicle, 'business', p.business,
    'schedule', p.schedule, 'photo', p.photo_url,
    'managed_by_admin', p.managed_by_admin, 'claim_phone', case when p_view = 'private' then p.claim_phone end);
$$;

create or replace function list_public_providers(p_online boolean default false, p_service text default null, p_kind text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(provider_json(p, case when is_registered() then 'registered' else 'guest' end)
                            order by coalesce(provider_is_live(p), false) desc, p.rating_avg desc), '[]')
    from providers p
   where p.verification_status = 'approved'
     and (not p_online or coalesce(provider_is_live(p), false))
     and (p_service is null or p_service = any (p.services))
     and (p_kind is null or p.kind::text = p_kind);
$$;

create or replace function incoming_requests() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p providers;
begin
  perform expire_stale_trips();
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not p.is_online or p.vehicle is null then return '[]'; end if;
  -- Heartbeat, at most one write a minute (the app polls every 2 seconds).
  if p.last_seen_at is null or p.last_seen_at < now() - interval '1 minute' then
    update providers set last_seen_at = now() where id = p.id;
  end if;
  return coalesce((select jsonb_agg(booking_json(b) || jsonb_build_object('passenger_phone', mask_phone(b.passenger_phone)) order by b.created_at)
                     from bookings b
                    where b.status = 'requested' and b.provider_id is null
                      and not (p.id = any (b.declined_by))
                      and b.vehicle_type::text = p.vehicle ->> 'type'
                      and distance_m(coalesce(p.lat, 4.5774), coalesce(p.lng, 13.6846), b.pickup_lat, b.pickup_lng) < 8000), '[]');
end $$;

-- Same definition of "active" on the admin overview.
do $$
declare
  src text := pg_get_functiondef('admin_overview()'::regprocedure);
  old_expr constant text := 'from providers where verification_status = ''approved'' and is_online)';
  new_expr constant text := 'from providers pl where pl.verification_status = ''approved'' and provider_is_live(pl))';
begin
  if position(old_expr in src) > 0 then
    execute replace(src, old_expr, new_expr);
  elsif position(new_expr in src) = 0 then
    raise exception 'admin_overview(): online count not found, update this migration';
  end if;
end $$;

-- Internal helper: only called from the functions above.
revoke execute on function provider_is_live(providers) from public, anon, authenticated;
