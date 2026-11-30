-- Show / hide profiles that have no account (demo profiles, profiles created by an admin).
--  * Independent of verification: hiding keeps the approval, showing never grants it.
--  * Only profiles WITHOUT an owner can be hidden. People with an account are suspended
--    instead (with a reason they receive). If a hidden profile is claimed by its owner it is
--    shown again automatically, so nobody stays invisible by accident.
--  * Enforced in the database: directory, profile page, offers and rental vehicles.

alter table providers add column if not exists is_visible boolean not null default true;
alter table providers add column if not exists is_demo boolean not null default false;
comment on column providers.is_visible is 'Ownerless profiles only: false hides the profile from customers (see provider_is_shown).';
comment on column providers.is_demo is 'Invented profile from supabase/seed.sql (fake rating and phone number).';

-- Can customers see this provider?
create or replace function provider_is_shown(p providers) returns boolean
language sql stable set search_path = public as $$
  select p.verification_status = 'approved' and (p.is_visible or p.owner_user_id is not null);
$$;
revoke execute on function provider_is_shown(providers) from public, anon, authenticated;

-- Used by offers, rental catalogue, rental requests and the rental_vehicles RLS policy.
create or replace function provider_is_approved(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from providers p where p.id = p_id and provider_is_shown(p));
$$;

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
    'managed_by_admin', p.managed_by_admin, 'claim_phone', case when p_view = 'private' then p.claim_phone end,
    'is_visible', case when p_view = 'private' then (p.is_visible or p.owner_user_id is not null) end,
    'is_demo', case when p_view = 'private' then p.is_demo end);
$$;

create or replace function list_public_providers(p_online boolean default false, p_service text default null, p_kind text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(provider_json(p, case when is_registered() then 'registered' else 'guest' end)
                            order by coalesce(provider_is_live(p), false) desc, p.rating_avg desc), '[]')
    from providers p
   where provider_is_shown(p)
     and (not p_online or coalesce(provider_is_live(p), false))
     and (p_service is null or p_service = any (p.services))
     and (p_kind is null or p.kind::text = p_kind);
$$;

create or replace function get_public_provider(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when p.owner_user_id = auth.uid() or is_admin() then provider_json(p, 'private')
              else provider_json(p, case when is_registered() then 'registered' else 'guest' end) end
    from providers p where p.id = p_id and (provider_is_shown(p) or p.owner_user_id = auth.uid() or is_admin());
$$;

-- Show or hide one or several profiles. Returns how many really changed; each is audited.
create or replace function admin_set_visibility(p_ids uuid[], p_visible boolean) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  perform require_admin();
  if p_visible is null or coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then
    raise exception 'between 1 and 500 profiles and a visibility are required';
  end if;
  for r in
    update providers set is_visible = p_visible, updated_at = now()
     where id = any (p_ids) and owner_user_id is null and is_visible <> p_visible
    returning id
  loop
    n := n + 1;
    perform audit(case when p_visible then 'show' else 'hide' end, 'provider', r.id, '{}'::jsonb);
  end loop;
  return n;
end $$;
revoke execute on function admin_set_visibility(uuid[], boolean) from public, anon;
grant execute on function admin_set_visibility(uuid[], boolean) to authenticated;

-- Flag and hide exactly the invented profiles of supabase/seed.sql: no account, never claimed,
-- seed phone range +237699000001…030. Runs once: rows already flagged are left as the admin set them.
update providers set is_demo = true, is_visible = false
 where not is_demo
   and owner_user_id is null
   and claim_phone is null
   and phone ~ '^\+2376990000(0[1-9]|[12][0-9]|30)$';
