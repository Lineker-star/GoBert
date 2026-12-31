-- Provider phone numbers are released one at a time (Phase 4, plan item 6; finding F-16 / P4-6).
--
-- Before: every registered user received the phone and WhatsApp number of every provider who
-- accepts direct calls in each directory page (60 per call, no limit), so one account could
-- harvest them all. Now:
--  * provider_json() gives numbers only in the owner/admin view; other views say whether a number
--    exists (has_phone, has_whatsapp).
--  * reveal_provider_contact(id) returns one provider's numbers to a registered (not guest, not
--    blocked) user, only if the provider accepts direct calls and is shown in the directory;
--    20 per hour and 60 per day per account; every release is logged in contact_reveals
--    (readable by admins only). A provider reading their own numbers is not counted.
--  * Unchanged: the passenger of an accepted trip gets the rider's phone in get_trip().
--
-- Additive: one new table, one new function, one function body replaced.
-- Undo: re-run provider_json() from 202612310018_rls_hardening.sql (the app still works: buttons
-- then use the numbers in the listing), drop function reveal_provider_contact and table
-- contact_reveals.

create table if not exists public.contact_reveals (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider_id uuid not null references public.providers (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists contact_reveals_user_idx on public.contact_reveals (user_id, created_at desc);
create index if not exists contact_reveals_provider_idx on public.contact_reveals (provider_id, created_at desc);
alter table public.contact_reveals enable row level security;
revoke all on public.contact_reveals from public, anon, authenticated;
grant select on public.contact_reveals to authenticated;
create policy "contact reveals admin read" on public.contact_reveals for select using ((select public.is_admin()));

create or replace function public.provider_json(p providers, p_view text default 'guest')
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'display_name', p.display_name,
    'owner_user_id', case when p_view = 'private' then p.owner_user_id end,
    -- Numbers only in the owner/admin view. Everyone else learns whether a number exists and gets it
    -- one at a time through reveal_provider_contact() (registered, rate-limited, logged).
    'phone', case when p_view = 'private' then p.phone end,
    'whatsapp', case when p_view = 'private' then p.whatsapp end,
    'has_phone', coalesce(p.accepts_direct_calls, false) and coalesce(p.phone, '') <> '',
    'has_whatsapp', coalesce(p.accepts_direct_calls, false) and coalesce(p.whatsapp, '') <> '',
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
    -- The public sees an approximate position (about 100 m), and for a rider only while live: an
    -- offline rider's last position may be their home. A customer follows the exact position of
    -- their own rider through get_trip().
    'last_location', case
      when p_view = 'private' then jsonb_build_object('lat', coalesce(p.lat, 4.5774), 'lng', coalesce(p.lng, 13.6846))
      when p.kind = 'rider' and not coalesce(provider_is_live(p), false) then null
      else jsonb_build_object('lat', round(coalesce(p.lat, 4.5774)::numeric, 3), 'lng', round(coalesce(p.lng, 13.6846)::numeric, 3)) end,
    'service', coalesce(p.service, p.services[1], 'moto'), 'services', to_jsonb(p.services),
    -- The plate is for the owner, admins, and the passenger of an accepted trip (get_trip).
    'service_details', p.service_details, 'vehicle', case when p_view = 'private' then p.vehicle else p.vehicle - 'plate' end,
    -- Tax and company registration numbers are for verification only.
    'business', case when p_view = 'private' or p.business is null then p.business else p.business - 'tax_id' - 'registration_number' end,
    'schedule', p.schedule, 'photo', p.photo_url, 'photos', to_jsonb(p.photos),
    'managed_by_admin', p.managed_by_admin, 'claim_phone', case when p_view = 'private' then p.claim_phone end,
    'is_visible', case when p_view = 'private' then (p.is_visible or p.owner_user_id is not null) end,
    'is_demo', case when p_view = 'private' then p.is_demo end,
    'pending_media', case when p_view = 'private' then p.pending_media end);
$$;

create or replace function public.reveal_provider_contact(p_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare uid uuid := require_registered(); p providers;
begin
  select * into p from providers where id = p_id;
  if not found then return null; end if;
  if p.owner_user_id = uid then return jsonb_build_object('phone', p.phone, 'whatsapp', p.whatsapp); end if;
  if not provider_is_shown(p) or not coalesce(p.accepts_direct_calls, false) then return null; end if;
  perform check_rate('contact', 20, interval '1 hour');
  perform check_rate('contact_day', 60, interval '1 day');
  insert into contact_reveals (user_id, provider_id) values (uid, p.id);
  return jsonb_build_object('phone', nullif(p.phone, ''), 'whatsapp', nullif(p.whatsapp, ''));
end $$;
revoke execute on function public.reveal_provider_contact(uuid) from public, anon;
grant execute on function public.reveal_provider_contact(uuid) to authenticated;
