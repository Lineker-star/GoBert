-- Reviews for every service, provider photos, city-aware directory and dispatch, and a
-- round of security and scaling work. Requires 0009 (cities).

-- ============================================================================
-- 1. Columns and indexes
-- ============================================================================
alter table providers add column if not exists photos text[] not null default '{}';
alter table providers add column if not exists pending_media jsonb;
comment on column providers.photo_url is 'Profile photo or logo: path in the public-media bucket.';
comment on column providers.photos is 'Vehicle / service photos: paths in the public-media bucket.';
comment on column providers.pending_media is 'New photos of an approved provider, waiting for an admin.';

alter table bookings add column if not exists city text;
alter table bookings add column if not exists requested_provider uuid references providers (id) on delete set null;
alter table parcels add column if not exists city text;
alter table parcels add column if not exists otp_attempts int not null default 0;

-- Removing a vehicle must never erase its customers' rental history.
alter table rental_requests alter column vehicle_id drop not null;
alter table rental_requests drop constraint if exists rental_requests_vehicle_id_fkey;
alter table rental_requests add constraint rental_requests_vehicle_id_fkey
  foreign key (vehicle_id) references rental_vehicles (id) on delete set null;

create index if not exists providers_live_idx on providers (lat, lng) where is_online and verification_status = 'approved';
create index if not exists bookings_open_idx on bookings (created_at) where status = 'requested';
create index if not exists bookings_provider_idx on bookings (provider_id, created_at desc);
create index if not exists bookings_passenger_recent_idx on bookings (passenger_user, created_at desc);
create index if not exists parcels_open_idx on parcels (created_at) where status = 'requested';
create index if not exists parcels_provider_idx on parcels (provider_id);
create index if not exists rental_requests_vehicle_idx on rental_requests (vehicle_id) where status in ('confirmed', 'active');
create index if not exists audit_log_recent_idx on audit_log (created_at desc);

-- ============================================================================
-- 2. Rate limits (per signed-in user, guests included)
-- ============================================================================
create table if not exists rate_limits (
  user_id uuid not null,
  action text not null,
  bucket timestamptz not null,
  n int not null default 1,
  primary key (user_id, action, bucket)
);
alter table rate_limits enable row level security; -- no policy: functions only
revoke all on rate_limits from anon, authenticated;

create or replace function check_rate(p_action text, p_max int, p_window interval) returns void
language plpgsql security definer set search_path = public as $$
declare v_n int; v_bucket timestamptz := date_bin(p_window, now(), timestamptz '2020-01-01');
begin
  insert into rate_limits as r (user_id, action, bucket) values (auth.uid(), p_action, v_bucket)
  on conflict (user_id, action, bucket) do update set n = r.n + 1 returning r.n into v_n;
  if v_n = 1 then delete from rate_limits where user_id = auth.uid() and bucket < now() - interval '2 days'; end if;
  if v_n > p_max then raise exception 'rate limit reached' using errcode = 'P0001', hint = 'rate_limited'; end if;
end $$;

-- ============================================================================
-- 3. Photos (public-media bucket, folder = uploader's user id)
-- ============================================================================
-- Keeps a path only if the file exists and was uploaded by the owner (or by the admin who is
-- editing the profile). Anything else (links to other sites, other people's files) becomes null.
create or replace function media_ok(p_path text, p_owner uuid) returns text
language sql stable security definer set search_path = public as $$
  select o.name from storage.objects o
   where o.bucket_id = 'public-media' and o.name = p_path
     and p_path ~ '^[0-9a-f-]{36}/[a-z0-9-]{3,80}\.(jpg|png|webp)$'
     and (split_part(p_path, '/', 1) = p_owner::text
          or (is_admin() and split_part(p_path, '/', 1) = auth.uid()::text));
$$;

-- Same for a list: valid, distinct, in order, at most 8. Photos already on the profile (p_keep,
-- for example added by an admin) may stay.
create or replace function media_list(p_paths jsonb, p_owner uuid, p_keep text[] default '{}') returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(y.path order by y.ord), '{}') from (
    select x.path, min(x.ord) as ord from (
      select coalesce(media_ok(e.value, p_owner), case when e.value = any (p_keep) then e.value end) as path, e.ordinality as ord
        from jsonb_array_elements_text(case when jsonb_typeof(p_paths) = 'array' then p_paths else '[]'::jsonb end) with ordinality e) x
     where x.path is not null group by x.path order by 2 limit 8) y;
$$;

-- Who may upload: riders, service providers and admins; at most 120 files each (photo + thumbnail).
create or replace function can_upload_media(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select p_name ~ '^[0-9a-f-]{36}/[a-z0-9-]{3,80}\.(jpg|png|webp)$'
     and split_part(p_name, '/', 1) = auth.uid()::text
     and is_registered()
     and (is_admin() or exists (select 1 from profiles where user_id = auth.uid() and role = 'provider' and not is_blocked))
     and (select count(*) from storage.objects where bucket_id = 'public-media' and (storage.foldername(name))[1] = auth.uid()::text)
         < case when is_admin() then 5000 else 120 end;
$$;

-- True while a photo (or the photo of this thumbnail) is shown somewhere or waiting for review.
create or replace function media_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  with f as (select replace(p_name, '-thumb.', '.') as path)
  select exists (select 1 from providers p, f where p.photo_url = f.path or f.path = any (p.photos)
                    or p.pending_media ->> 'photo' = f.path or coalesce(p.pending_media -> 'photos', '[]') ? f.path)
      or exists (select 1 from rental_vehicles v, f where v.photo_url = f.path);
$$;

drop policy if exists "public media owner write" on storage.objects;
create policy "public media owner write" on storage.objects for insert to authenticated
  with check (bucket_id = 'public-media' and can_upload_media(name));
drop policy if exists "public media owner read" on storage.objects;
create policy "public media owner read" on storage.objects for select to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "public media owner delete" on storage.objects;
create policy "public media owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[1] = auth.uid()::text and not media_in_use(name));
update storage.buckets set file_size_limit = 716800, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'] where id = 'public-media';

-- ============================================================================
-- 4. Reviews: one per finished trip, rental or delivery
-- ============================================================================
create table if not exists reviews (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('trip', 'rental', 'parcel')),
  ref_id uuid not null,
  provider_id uuid not null references providers (id) on delete cascade,
  author uuid references auth.users (id) on delete set null,
  author_name text not null default 'Client',
  stars int not null check (stars between 1 and 5),
  comment text check (length(comment) <= 500),
  hidden boolean not null default false,
  hidden_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, ref_id)
);
create index if not exists reviews_provider_idx on reviews (provider_id, created_at desc) where not hidden;
create index if not exists reviews_recent_idx on reviews (created_at desc);
alter table reviews enable row level security;
revoke all on reviews from anon, authenticated;
grant select on reviews to authenticated;
drop policy if exists "reviews read own" on reviews;
create policy "reviews read own" on reviews for select using (author = auth.uid() or is_admin());

-- Reviews are public: phone numbers, e-mails and links are masked.
create or replace function clean_comment(p text) returns text
language sql immutable set search_path = public as $$
  select nullif(left(trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''),
    '[[:cntrl:]]+', ' ', 'g'),
    '(https?://|www\.)\S+', '•••', 'gi'),
    '[^\s@]+@[^\s@]+\.[^\s@]+', '•••', 'g'),
    '\+?\d([\s.\-]*\d){7,}', '•••', 'g')), 500), '');
$$;

-- "Awa Nkolo" → "Awa N."
create or replace function short_name(p text) returns text
language sql immutable set search_path = public as $$
  select coalesce(nullif(left(split_part(trim(p), ' ', 1), 20), '')
                  || coalesce(' ' || upper(left(nullif(split_part(trim(p), ' ', 2), ''), 1)) || '.', ''), 'Client');
$$;

-- The average is always recomputed from the visible reviews, so it cannot drift.
create or replace function refresh_rating(p_provider uuid) returns void
language sql security definer set search_path = public as $$
  update providers set
    rating_count = (select count(*) from reviews where provider_id = p_provider and not hidden),
    rating_avg = coalesce((select round(avg(stars), 2) from reviews where provider_id = p_provider and not hidden), 0)
  where id = p_provider;
$$;

create or replace function review_stars(p_kind text, p_ref uuid) returns int
language sql stable security definer set search_path = public as $$
  select stars from reviews where kind = p_kind and ref_id = p_ref;
$$;

-- Rate a finished trip, rental or delivery. Real accounts only, customer side only, one review
-- per transaction (editable for 30 days), never your own service.
create or replace function rate_transaction(p_kind text, p_id uuid, p_stars int, p_comment text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_registered();
  v_provider uuid;
  v_owner uuid;
  v_comment text := clean_comment(p_comment);
  v_old reviews;
begin
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'stars must be between 1 and 5'; end if;
  perform check_rate('review', 30, interval '1 hour');
  if p_kind = 'trip' then
    select provider_id into v_provider from bookings where id = p_id and passenger_user = uid and status = 'completed' for update;
  elsif p_kind = 'rental' then
    select provider_id into v_provider from rental_requests where id = p_id and customer_user = uid and status = 'completed' for update;
  elsif p_kind = 'parcel' then
    select provider_id into v_provider from parcels where id = p_id and sender_user = uid and status = 'delivered' for update;
  end if;
  if v_provider is null then return false; end if;
  select owner_user_id into v_owner from providers where id = v_provider;
  if v_owner = uid then return false; end if;

  select * into v_old from reviews where kind = p_kind and ref_id = p_id;
  if v_old.id is not null and (v_old.author is distinct from uid or v_old.hidden or v_old.created_at < now() - interval '30 days') then
    return false;
  end if;
  insert into reviews (kind, ref_id, provider_id, author, author_name, stars, comment)
  values (p_kind, p_id, v_provider, uid, short_name((select full_name from profiles where user_id = uid)), p_stars, v_comment)
  on conflict (kind, ref_id) do update set stars = excluded.stars, comment = excluded.comment, updated_at = now();
  if p_kind = 'trip' then
    update bookings set rating = p_stars, rating_comment = v_comment, updated_at = now() where id = p_id;
  end if;
  perform refresh_rating(v_provider);
  if v_old.id is null then perform notify_user(v_owner, 'review_received', jsonb_build_object('stars', p_stars::text)); end if;
  return true;
end $$;

create or replace function rate_trip(p_id uuid, p_stars int, p_comment text default null) returns boolean
language sql security definer set search_path = public as $$
  select rate_transaction('trip', p_id, p_stars, p_comment);
$$;

-- Public reviews of a provider (no account needed), with the star breakdown.
create or replace function provider_reviews(p_id uuid, p_limit int default 10, p_offset int default 0) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not provider_is_approved(p_id) then null else jsonb_build_object(
    'total', (select count(*) from reviews where provider_id = p_id and not hidden),
    'average', (select coalesce(round(avg(stars), 1), 0) from reviews where provider_id = p_id and not hidden),
    'breakdown', (select jsonb_object_agg(s::text, (select count(*) from reviews where provider_id = p_id and not hidden and stars = s)) from generate_series(1, 5) s),
    'items', coalesce((select jsonb_agg(jsonb_build_object('stars', r.stars, 'comment', r.comment, 'author', r.author_name, 'kind', r.kind, 'at', r.created_at) order by r.created_at desc)
                         from (select * from reviews where provider_id = p_id and not hidden order by created_at desc
                                limit least(greatest(coalesce(p_limit, 10), 1), 50) offset greatest(coalesce(p_offset, 0), 0)) r), '[]')) end;
$$;

-- Finished services the signed-in customer has not rated yet (last 90 days).
create or replace function pending_reviews() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'id', x.id, 'provider_id', p.id, 'provider_name', p.display_name,
                                               'photo', p.photo_url, 'label', x.label, 'at', x.at) order by x.at desc), '[]')
    from (select * from (
      select 'trip' as kind, b.id, b.provider_id, b.dropoff_label as label, b.completed_at as at
        from bookings b where b.passenger_user = auth.uid() and b.status = 'completed' and b.completed_at > now() - interval '90 days'
      union all
      select 'rental', r.id, r.provider_id, r.vehicle_label, r.updated_at
        from rental_requests r where r.customer_user = auth.uid() and r.status = 'completed' and r.updated_at > now() - interval '90 days'
      union all
      select 'parcel', x.id, x.provider_id, x.receiver_name, x.updated_at
        from parcels x where x.sender_user = auth.uid() and x.status = 'delivered' and x.updated_at > now() - interval '90 days'
    ) t where is_registered() and not exists (select 1 from reviews v where v.kind = t.kind and v.ref_id = t.id)
    order by at desc limit 10) x
    join providers p on p.id = x.provider_id and p.owner_user_id is distinct from auth.uid();
$$;

create or replace function admin_reviews(p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'stars', r.stars, 'comment', r.comment, 'author', r.author_name,
      'hidden', r.hidden, 'hidden_reason', r.hidden_reason, 'at', r.created_at, 'provider_id', r.provider_id,
      'provider_name', (select display_name from providers where id = r.provider_id)) order by r.created_at desc)
    from (select * from reviews order by created_at desc limit least(greatest(coalesce(p_limit, 200), 1), 1000)) r), '[]');
end $$;

create or replace function admin_hide_review(p_id uuid, p_hidden boolean, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v reviews;
begin
  perform require_admin();
  if p_hidden and coalesce(trim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  update reviews set hidden = p_hidden, hidden_reason = case when p_hidden then left(trim(p_reason), 300) end, updated_at = now()
   where id = p_id returning * into v;
  if not found then return false; end if;
  perform refresh_rating(v.provider_id);
  perform audit(case when p_hidden then 'review_hide' else 'review_show' end, 'review', p_id, jsonb_build_object('reason', p_reason));
  return true;
end $$;

-- Carry over trip ratings given before this migration.
insert into reviews (kind, ref_id, provider_id, author, author_name, stars, comment, created_at)
select 'trip', b.id, b.provider_id, b.passenger_user, short_name((select full_name from profiles where user_id = b.passenger_user)),
       b.rating, clean_comment(b.rating_comment), coalesce(b.completed_at, b.updated_at, now())
  from bookings b where b.rating is not null and b.provider_id is not null
on conflict (kind, ref_id) do nothing;

-- ============================================================================
-- 5. JSON shapes
-- ============================================================================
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
    -- The public only sees an approximate position (about 100 m). A customer follows the exact
    -- position of their own rider through get_trip().
    'last_location', case when p_view = 'private'
      then jsonb_build_object('lat', coalesce(p.lat, 4.5774), 'lng', coalesce(p.lng, 13.6846))
      else jsonb_build_object('lat', round(coalesce(p.lat, 4.5774)::numeric, 3), 'lng', round(coalesce(p.lng, 13.6846)::numeric, 3)) end,
    'service', coalesce(p.service, p.services[1], 'moto'), 'services', to_jsonb(p.services),
    'service_details', p.service_details, 'vehicle', p.vehicle,
    -- Tax and company registration numbers are for verification only.
    'business', case when p_view = 'private' or p.business is null then p.business else p.business - 'tax_id' - 'registration_number' end,
    'schedule', p.schedule, 'photo', p.photo_url, 'photos', to_jsonb(p.photos),
    'managed_by_admin', p.managed_by_admin, 'claim_phone', case when p_view = 'private' then p.claim_phone end,
    'is_visible', case when p_view = 'private' then (p.is_visible or p.owner_user_id is not null) end,
    'is_demo', case when p_view = 'private' then p.is_demo end,
    'pending_media', case when p_view = 'private' then p.pending_media end);
$$;

create or replace function booking_json(b bookings) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', b.id, 'passenger_id', b.passenger_user, 'passenger_name', b.passenger_name,
    'passenger_phone', b.passenger_phone, 'provider_id', b.provider_id, 'declined_by', to_jsonb(b.declined_by),
    'vehicle_type', b.vehicle_type,
    'pickup', jsonb_build_object('lat', b.pickup_lat, 'lng', b.pickup_lng, 'label', coalesce(b.pickup_label, '')),
    'dropoff', jsonb_build_object('lat', b.dropoff_lat, 'lng', b.dropoff_lng, 'label', coalesce(b.dropoff_label, '')),
    'fare_estimate_xaf', b.fare_estimate_xaf, 'fare_final_xaf', b.fare_final_xaf,
    'distance_m', coalesce(b.distance_m, 0), 'eta_min', coalesce(b.eta_min, 0),
    'payment_method', b.payment_method, 'notes', b.notes, 'status', b.status,
    'city', b.city, 'requested_provider', b.requested_provider,
    'created_at', b.created_at, 'updated_at', b.updated_at, 'accepted_at', b.accepted_at,
    'arrived_at', b.arrived_at, 'started_at', b.started_at, 'completed_at', b.completed_at,
    'rating', b.rating, 'rating_comment', b.rating_comment);
$$;

create or replace function rental_vehicle_json(v rental_vehicles) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(v) - 'created_at' || jsonb_build_object('photo', v.photo_url)
      || coalesce((select jsonb_build_object('provider_name', p.display_name, 'city', coalesce(p.city_name, 'Bertoua'), 'provider_photo', p.photo_url,
                                             'rating_avg', round(coalesce(p.rating_avg, 0)::numeric, 1), 'rating_count', coalesce(p.rating_count, 0))
                     from providers p where p.id = v.provider_id), '{}');
$$;

create or replace function rental_request_json(r rental_requests) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(r) || jsonb_build_object('customer_user_id', r.customer_user, 'rating', review_stars('rental', r.id),
    'provider_name', (select display_name from providers where id = r.provider_id));
$$;

create or replace function parcel_json(x parcels, p_with_otp boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(x) - 'otp' - 'otp_attempts' - 'sender_user' - 'photo_url') || jsonb_build_object(
    'sender_user_id', x.sender_user, 'photo', x.photo_url,
    'otp', case when p_with_otp then x.otp end,
    'code_locked', x.otp_attempts >= 5,
    'rating', review_stars('parcel', x.id),
    'provider_name', (select display_name from providers where id = x.provider_id));
$$;

-- ============================================================================
-- 6. Accounts: everyone has a home town
-- ============================================================================
create or replace function register_profile(p_account_type text, p_full_name text, p_email text default null,
                                            p_city text default 'Bertoua', p_language text default 'fr')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_registered();
  v_phone text;
  v_auth_email text;
  v_city text := valid_city(p_city);
  pr profiles;
begin
  if p_account_type not in ('customer', 'rider', 'business') then
    raise exception 'invalid account type';
  end if;
  if length(trim(coalesce(p_full_name, ''))) not between 2 and 80 then raise exception 'full name required'; end if;
  if v_city is null then raise exception 'city required' using hint = 'city_required'; end if;
  select phone, email into v_phone, v_auth_email from auth.users where id = uid;
  v_phone := nullif(v_phone, '');
  if v_phone is not null and left(v_phone, 1) <> '+' then v_phone := '+' || v_phone; end if;

  select * into pr from profiles where user_id = uid;
  if found then
    -- The account type is chosen once and cannot be changed by the user.
    update profiles set full_name = trim(p_full_name), email = coalesce(nullif(trim(p_email), ''), email, v_auth_email),
           city = v_city, language = coalesce(nullif(p_language, ''), language), updated_at = now()
     where user_id = uid returning * into pr;
  else
    insert into profiles (user_id, role, provider_kind, full_name, phone, email, city, language)
    values (uid,
            case when p_account_type = 'customer' then 'passenger'::user_role else 'provider'::user_role end,
            case when p_account_type = 'customer' then null else p_account_type::provider_kind end,
            trim(p_full_name), v_phone, coalesce(nullif(trim(p_email), ''), v_auth_email), v_city,
            coalesce(nullif(p_language, ''), 'fr'))
    returning * into pr;
    -- Claim a provider profile an admin created for this phone number.
    if p_account_type <> 'customer' and v_phone is not null then
      update providers set owner_user_id = uid, profile_id = pr.id
       where owner_user_id is null and claim_phone = v_phone and kind = p_account_type::provider_kind;
    end if;
  end if;
  return user_json(pr);
end $$;

create or replace function update_profile(p_full_name text default null, p_email text default null,
                                          p_city text default null, p_language text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); pr profiles; v_city text := valid_city(p_city);
begin
  if p_email is not null and p_email <> '' and p_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'invalid email'; end if;
  if length(trim(coalesce(p_full_name, ''))) > 80 then raise exception 'name too long'; end if;
  -- An unchanged town stays valid even if an admin has paused it since.
  if nullif(trim(p_city), '') is not null and v_city is null
     and not exists (select 1 from profiles where user_id = uid and city = trim(p_city)) then
    raise exception 'city required' using hint = 'city_required';
  end if;
  update profiles set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    email = case when p_email is null then email else nullif(trim(p_email), '') end,
    city = coalesce(v_city, city),
    language = case when p_language in ('fr', 'en') then p_language else language end,
    updated_at = now()
  where user_id = uid returning * into pr;
  if not found then raise exception 'profile not found'; end if;
  update providers set display_name = pr.full_name where owner_user_id = uid and kind = 'rider' and p_full_name is not null;
  -- A rider or provider is listed in their home town.
  if v_city is not null then update providers set city_name = v_city, updated_at = now() where owner_user_id = uid and city_name is distinct from v_city; end if;
  return user_json(pr);
end $$;

create or replace function update_provider_settings(p_accepts_direct_calls boolean default null, p_whatsapp text default null, p_bio text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); p providers;
begin
  update providers set
    accepts_direct_calls = coalesce(p_accepts_direct_calls, accepts_direct_calls),
    whatsapp = coalesce(left(p_whatsapp, 25), whatsapp), bio = coalesce(left(p_bio, 500), bio), updated_at = now()
   where owner_user_id = uid returning * into p;
  if not found then raise exception 'no provider'; end if;
  return provider_json(p, 'private');
end $$;

-- ============================================================================
-- 7. Applications: town, profile photo and at least one vehicle/service photo are required
-- ============================================================================
-- p_owner comes last with a default so the two-argument calls keep working.
drop function if exists validate_application(jsonb, provider_kind);
create or replace function validate_application(d jsonb, k provider_kind, p_owner uuid default null) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare missing text[] := '{}'; docs jsonb := coalesce(d -> 'documents', '[]'); t text;
begin
  if coalesce(trim(d ->> 'full_name'), '') = '' then missing := array_append(missing, 'full_name'); end if;
  if coalesce(trim(d ->> 'phone'), '') = '' then missing := array_append(missing, 'phone'); end if;
  if valid_city(d ->> 'city') is null then missing := array_append(missing, 'city'); end if;
  if media_ok(d ->> 'profile_photo', p_owner) is null then missing := array_append(missing, 'profile_photo'); end if;
  if cardinality(media_list(d -> 'photos', p_owner)) = 0 then missing := array_append(missing, 'photos'); end if;
  if k = 'rider' then
    if coalesce(d ->> 'vehicle_type', '') not in ('moto', 'taxi', 'tricycle', 'truck') then missing := array_append(missing, 'vehicle_type'); end if;
    if length(coalesce(trim(d ->> 'plate'), '')) < 4 then missing := array_append(missing, 'plate'); end if;
    foreach t in array array['id_card', 'license', 'registration'] loop
      if not exists (select 1 from jsonb_array_elements(docs) e where e ->> 'type' = t) then missing := array_append(missing, 'doc:' || t); end if;
    end loop;
  else
    if coalesce(trim(d ->> 'business_name'), '') = '' then missing := array_append(missing, 'business_name'); end if;
    if coalesce(d ->> 'business_type', '') not in ('delivery', 'car_rental', 'logistics', 'travel_agency', 'moving', 'other') then missing := array_append(missing, 'business_type'); end if;
    if coalesce(trim(d ->> 'registration_number'), '') = '' then missing := array_append(missing, 'registration_number'); end if;
    foreach t in array array['business_registration', 'manager_id'] loop
      if not exists (select 1 from jsonb_array_elements(docs) e where e ->> 'type' = t) then missing := array_append(missing, 'doc:' || t); end if;
    end loop;
  end if;
  if jsonb_array_length(coalesce(d -> 'services', '[]')) = 0 then missing := array_append(missing, 'services'); end if;
  return missing;
end $$;

create or replace function upsert_provider_from_data(p_id uuid, d jsonb, k provider_kind, p_owner uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_services text[];
  v_vtype text := d ->> 'vehicle_type';
  v_primary text;
  v_id uuid := p_id;
  v_city cities;
  v_plates text[] := '{}';
  f jsonb;
begin
  select coalesce(array_agg(distinct s ->> 'type'), '{}') into v_services from jsonb_array_elements(coalesce(d -> 'services', '[]')) s
   where s ->> 'type' in ('moto', 'ride', 'express', 'cargo', 'rent', 'logistics', 'travel', 'moving');
  v_primary := case when k = 'rider' then case v_vtype when 'moto' then 'moto' when 'taxi' then 'ride' when 'truck' then 'cargo' else 'express' end
                    else case d ->> 'business_type' when 'delivery' then 'express' when 'car_rental' then 'rent' when 'logistics' then 'logistics'
                                                    when 'travel_agency' then 'travel' when 'moving' then 'moving' else 'cargo' end end;
  if not v_primary = any (v_services) then v_primary := coalesce(v_services[1], v_primary); end if;

  if v_id is null then
    insert into providers (owner_user_id, kind, verification_status) values (p_owner, k, 'draft') returning id into v_id;
  end if;
  select * into v_city from cities where name = coalesce(valid_city(d ->> 'city'), (select city_name from providers where id = v_id), 'Bertoua');

  update providers set
    kind = k,
    display_name = left(coalesce(nullif(trim(case when k = 'business' then d ->> 'business_name' else d ->> 'full_name' end), ''), 'GoBert'), 80),
    phone = nullif(left(trim(d ->> 'phone'), 25), ''),
    whatsapp = nullif(left(trim(d ->> 'whatsapp'), 25), ''),
    city_name = coalesce(v_city.name, city_name, 'Bertoua'),
    bio = left(coalesce(case when k = 'business' then d ->> 'description' else d ->> 'bio' end, ''), 500),
    accepts_direct_calls = coalesce((d ->> 'accepts_direct_calls')::boolean, true),
    services = v_services,
    service = v_primary,
    service_details = coalesce(d -> 'services', '[]'),
    vehicle = case when k = 'rider' then jsonb_build_object(
      'type', v_vtype, 'brand', coalesce(d ->> 'brand', ''), 'model', coalesce(d ->> 'model', ''),
      'plate', upper(coalesce(trim(d ->> 'plate'), '')), 'color', coalesce(d ->> 'color', ''),
      'year', (d ->> 'year')::int, 'seats', (d ->> 'seats')::int, 'payload_kg', (d ->> 'payload_kg')::int) end,
    business = case when k = 'business' then jsonb_build_object(
      'name', coalesce(d ->> 'business_name', ''), 'type', coalesce(d ->> 'business_type', 'other'),
      'registration_number', coalesce(d ->> 'registration_number', ''), 'tax_id', coalesce(d ->> 'tax_id', ''),
      'address', coalesce(d ->> 'address', ''), 'description', coalesce(d ->> 'description', '')) end,
    schedule = coalesce(d -> 'schedule', schedule),
    photo_url = coalesce(media_ok(d ->> 'profile_photo', p_owner), photo_url),
    photos = case when d ? 'photos' and cardinality(media_list(d -> 'photos', p_owner)) > 0 then media_list(d -> 'photos', p_owner) else photos end,
    pending_media = case when d ? 'photos' or d ? 'profile_photo' then null else pending_media end,
    -- Until the first GPS fix, place the profile in its own town.
    lat = case when last_seen_at is null then coalesce(v_city.lat, lat, 4.5774) else lat end,
    lng = case when last_seen_at is null then coalesce(v_city.lng, lng, 13.6846) else lng end,
    updated_at = now()
  where id = v_id;

  -- documents (storage paths in the private provider-docs bucket)
  if d ? 'documents' then
    delete from provider_documents where provider_id = v_id;
    insert into provider_documents (provider_id, doc_type, storage_path, status)
    select v_id, e ->> 'type', coalesce(e ->> 'storage_path', e ->> 'data_url'), 'pending'
      from jsonb_array_elements(d -> 'documents') e;
  end if;

  -- business fleet: vehicles are matched by plate, so their rental history is kept
  if k = 'business' and jsonb_array_length(coalesce(d -> 'fleet', '[]')) > 0 then
    for f in select * from jsonb_array_elements(d -> 'fleet') loop
      v_plates := array_append(v_plates, upper(trim(f ->> 'plate')));
      update rental_vehicles set type = f ->> 'type', brand = f ->> 'brand', model = f ->> 'model', seats = (f ->> 'seats')::int,
             price_per_hour_xaf = coalesce((f ->> 'price_per_hour_xaf')::int, 0),
             price_per_day_xaf = greatest(1, coalesce((f ->> 'price_per_day_xaf')::int, 1)),
             with_driver = coalesce((f ->> 'with_driver')::boolean, false), deposit_xaf = coalesce((f ->> 'deposit_xaf')::int, 0),
             photo_url = coalesce(media_ok(f ->> 'photo', p_owner), photo_url)
       where provider_id = v_id and plate = upper(trim(f ->> 'plate'));
      if not found then
        insert into rental_vehicles (provider_id, type, brand, model, plate, seats, price_per_hour_xaf, price_per_day_xaf, with_driver, deposit_xaf, photo_url)
        values (v_id, f ->> 'type', f ->> 'brand', f ->> 'model', upper(trim(f ->> 'plate')), (f ->> 'seats')::int,
                coalesce((f ->> 'price_per_hour_xaf')::int, 0), greatest(1, coalesce((f ->> 'price_per_day_xaf')::int, 1)),
                coalesce((f ->> 'with_driver')::boolean, false), coalesce((f ->> 'deposit_xaf')::int, 0), media_ok(f ->> 'photo', p_owner));
      end if;
    end loop;
    delete from rental_vehicles where provider_id = v_id and not plate = any (v_plates);
    if not 'rent' = any (v_services) then update providers set services = array_append(services, 'rent') where id = v_id; end if;
  end if;
  return v_id;
end $$;

create or replace function submit_application() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_registered();
  pr profiles; a provider_applications; p providers; v_id uuid; missing text[];
begin
  select * into pr from profiles where user_id = uid;
  if pr.role is distinct from 'provider' then raise exception 'only rider and service provider accounts can apply'; end if;
  select * into a from provider_applications where user_id = uid for update;
  if not found then raise exception 'no application'; end if;
  missing := validate_application(a.data, pr.provider_kind, uid);
  if array_length(missing, 1) > 0 then
    raise exception 'incomplete' using detail = array_to_string(missing, ','), errcode = 'P0001', hint = 'incomplete';
  end if;
  select * into p from providers where owner_user_id = uid;
  if found and p.verification_status not in ('draft', 'changes_requested', 'rejected') then
    raise exception 'application already submitted';
  end if;
  v_id := upsert_provider_from_data(p.id, a.data, pr.provider_kind, uid);
  update providers set verification_status = 'pending', submitted_at = now(), review_note = null, is_online = false,
         profile_id = pr.id where id = v_id;
  update profiles set city = (select city_name from providers where id = v_id) where user_id = uid;
  update provider_applications set status = 'submitted', provider_id = v_id, updated_at = now() where user_id = uid;
  perform notify_user(uid, 'provider_submitted', jsonb_build_object('name', (select display_name from providers where id = v_id)));
  perform audit('submit', 'provider', v_id);
  select * into p from providers where id = v_id;
  return provider_json(p, 'private');
end $$;

-- Change photos later. Once a provider is approved, new photos are published only after an
-- admin has checked them; the current ones stay visible meanwhile.
create or replace function update_provider_media(p_photo text, p_photos jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); p providers; v_photo text; v_photos text[];
begin
  select * into p from providers where owner_user_id = uid for update;
  if not found then raise exception 'no provider'; end if;
  perform check_rate('media', 20, interval '1 hour');
  -- A photo already on the profile (for example added by an admin) may be kept.
  v_photo := coalesce(media_ok(p_photo, uid), case when p_photo = p.photo_url then p.photo_url end);
  v_photos := media_list(p_photos, uid, p.photos);
  if v_photo is null or cardinality(v_photos) = 0 then
    raise exception 'incomplete' using detail = case when v_photo is null then 'profile_photo' else 'photos' end, hint = 'incomplete';
  end if;
  if v_photo is not distinct from p.photo_url and v_photos = p.photos then
    update providers set pending_media = null, updated_at = now() where id = p.id returning * into p; -- back to the current photos
  elsif p.verification_status in ('approved', 'suspended') then
    update providers set pending_media = jsonb_build_object('photo', v_photo, 'photos', to_jsonb(v_photos), 'at', now()), updated_at = now()
     where id = p.id returning * into p;
    perform audit('media_submit', 'provider', p.id);
  else
    update providers set photo_url = v_photo, photos = v_photos, pending_media = null, updated_at = now() where id = p.id returning * into p;
  end if;
  return provider_json(p, 'private');
end $$;

create or replace function admin_review_media(p_id uuid, p_approve boolean, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers;
begin
  perform require_admin();
  if not coalesce(p_approve, false) and coalesce(trim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  select * into p from providers where id = p_id for update;
  if not found or p.pending_media is null then return false; end if;
  if p_approve then
    update providers set photo_url = p.pending_media ->> 'photo',
           photos = array(select jsonb_array_elements_text(p.pending_media -> 'photos')), pending_media = null, updated_at = now() where id = p_id;
  else
    update providers set pending_media = null, updated_at = now() where id = p_id;
  end if;
  perform audit(case when p_approve then 'media_approve' else 'media_reject' end, 'provider', p_id, jsonb_build_object('reason', p_reason));
  perform notify_user(p.owner_user_id, case when p_approve then 'media_approved' else 'media_rejected' end, jsonb_build_object('reason', coalesce(p_reason, '')));
  return true;
end $$;

-- Admins add or remove photos directly (for example to take down an unsuitable one).
create or replace function admin_set_media(p_id uuid, p_photo text, p_photos jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p providers;
begin
  perform require_admin();
  select * into p from providers where id = p_id for update;
  if not found then raise exception 'not found'; end if;
  update providers set
    photo_url = coalesce(media_ok(p_photo, p.owner_user_id), case when p_photo = p.photo_url then p.photo_url end),
    photos = media_list(p_photos, p.owner_user_id, p.photos), updated_at = now()
   where id = p_id returning * into p;
  perform audit('media_edit', 'provider', p_id);
  return provider_json(p, 'private');
end $$;

-- ============================================================================
-- 8. City-aware directory, built for thousands of providers
-- ============================================================================
-- One page of results, filtered and sorted in the database.
create or replace function search_providers(p_city text default null, p_service text default null, p_kind text default null,
                                            p_query text default null, p_online boolean default false,
                                            p_lat double precision default null, p_lng double precision default null,
                                            p_limit int default 24, p_offset int default 0)
returns jsonb language sql stable security definer set search_path = public as $$
  with f as (
    select p as row, coalesce(provider_is_live(p), false) as live,
           case when p_lat is not null and p_lng is not null and p.lat is not null then distance_m(p.lat, p.lng, p_lat, p_lng) end as d
      from providers p
     where provider_is_shown(p)
       and (p_city is null or p.city_name = p_city)
       and (p_service is null or p_service = any (p.services))
       and (p_kind is null or p.kind::text = p_kind)
       and (not coalesce(p_online, false) or coalesce(provider_is_live(p), false))
       and (coalesce(trim(p_query), '') = ''
            or position(lower(trim(left(p_query, 60))) in lower(coalesce(p.display_name, '') || ' ' || coalesce(p.vehicle ->> 'plate', ''))) > 0)),
  page as (
    select * from f
     order by live desc, (cardinality((f.row).photos) > 0) desc, coalesce((f.row).rating_avg, 0) desc, d nulls last, (f.row).id
     limit least(greatest(coalesce(p_limit, 24), 1), 60) offset greatest(coalesce(p_offset, 0), 0))
  select jsonb_build_object(
    'total', (select count(*) from f),
    'items', coalesce((select jsonb_agg(
        provider_json(page.row, case when is_registered() then 'registered' else 'guest' end)
          || jsonb_build_object('distance_m', round(d / 100.0) * 100)
        order by live desc, (cardinality((page.row).photos) > 0) desc, coalesce((page.row).rating_avg, 0) desc, d nulls last, (page.row).id) from page), '[]'));
$$;

-- Kept for older app versions still open on phones; capped so it can never return everything.
create or replace function list_public_providers(p_online boolean default false, p_service text default null, p_kind text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(provider_json(x.p, case when is_registered() then 'registered' else 'guest' end) order by x.live desc, (x.p).rating_avg desc), '[]')
    from (select p, coalesce(provider_is_live(p), false) as live from providers p
           where provider_is_shown(p)
             and (not p_online or coalesce(provider_is_live(p), false))
             and (p_service is null or p_service = any (p.services))
             and (p_kind is null or p.kind::text = p_kind)
           order by 2 desc, p.rating_avg desc nulls last limit 200) x;
$$;

-- Live riders around a point for the map: the 80 nearest, with approximate positions (about 100 m).
create or replace function nearby_riders(p_lat double precision, p_lng double precision, p_radius_m int default 15000)
returns jsonb language sql stable security definer set search_path = public as $$
  with r as (select least(greatest(coalesce(p_radius_m, 15000), 1000), 50000) as m)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'name', x.display_name, 'service', coalesce(x.service, x.services[1], 'moto'), 'services', to_jsonb(x.services),
           'vehicle', x.vehicle ->> 'type', 'photo', x.photo_url,
           'rating_avg', round(coalesce(x.rating_avg, 0)::numeric, 1), 'rating_count', coalesce(x.rating_count, 0),
           'lat', round(x.lat::numeric, 3), 'lng', round(x.lng::numeric, 3)) order by x.d), '[]')
    from (select p.*, distance_m(p.lat, p.lng, p_lat, p_lng) as d
            from providers p, r
           where p.is_online and p.verification_status = 'approved'
             and p.lat between p_lat - r.m / 110000.0 and p_lat + r.m / 110000.0
             and p.lng between p_lng - r.m / 105000.0 and p_lng + r.m / 105000.0
             and distance_m(p.lat, p.lng, p_lat, p_lng) <= r.m
             and provider_is_live(p) and provider_is_shown(p)
           order by d limit 80) x;
$$;

create or replace function provider_offers(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_registered();
  if not provider_is_approved(p_id) then return null; end if;
  return jsonb_build_object(
    'provider', (select provider_json(p, 'registered') from providers p where p.id = p_id),
    'fleet', coalesce((select jsonb_agg(rental_vehicle_json(v)) from rental_vehicles v where v.provider_id = p_id and v.available), '[]'),
    'reviews', coalesce(provider_reviews(p_id, 20, 0) -> 'items', '[]'));
end $$;

-- ============================================================================
-- 9. Trips: tamper-proof fares, direct requests, safe dispatch
-- ============================================================================
-- The road distance comes from the customer's phone. It is only trusted within what is
-- physically plausible: never shorter than the straight line, never absurdly longer.
create or replace function estimate_trip(p_plat double precision, p_plng double precision, p_dlat double precision, p_dlng double precision,
                                         p_vtype text, p_distance_m int default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  straight int := distance_m(p_plat, p_plng, p_dlat, p_dlng);
  d int := coalesce(least(greatest(p_distance_m, straight), straight * 4 + 3000), straight);
  km numeric := d / 1000.0;
  minutes int := greatest(2, round(km / 25 * 60));
  r record;
  fare int;
begin
  select base_fare, per_km, per_min, min_fare into r from pricing_rules
   where vehicle_type::text = p_vtype order by updated_at desc nulls last limit 1;
  if not found then
    select * into r from (values
      ('moto', 300, 100, 25, 500), ('taxi', 500, 150, 30, 800), ('tricycle', 400, 120, 25, 600), ('truck', 1000, 300, 50, 2000)
    ) as t(vt, base_fare, per_km, per_min, min_fare) where vt = p_vtype;
  end if;
  if r is null then raise exception 'unknown vehicle type'; end if;
  fare := greatest(r.min_fare, round((r.base_fare + r.per_km * km + r.per_min * minutes) / 25.0) * 25);
  return jsonb_build_object('fare_estimate_xaf', fare, 'distance_m', d, 'eta_min', minutes);
end $$;

-- How far a rider can be from the pickup, by vehicle.
create or replace function dispatch_radius(p_vtype text) returns int
language sql immutable set search_path = public as $$
  select case p_vtype when 'truck' then 25000 when 'taxi' then 12000 else 8000 end;
$$;

-- For 45 seconds, a request made to one chosen rider is offered only to that rider; after that
-- (or if they decline) every nearby rider can take it, so the customer is never left waiting.
create or replace function trip_open_to(b bookings, p_provider uuid) returns boolean
language sql stable set search_path = public as $$
  select b.requested_provider is null or b.requested_provider = p_provider
      or b.requested_provider = any (b.declined_by) or b.created_at < now() - interval '45 seconds';
$$;

drop function if exists create_trip(text, jsonb, jsonb, text, text, text, text, int);
create or replace function create_trip(p_vtype text, p_pickup jsonb, p_dropoff jsonb, p_payment text default 'cash',
                                       p_passenger_name text default null, p_passenger_phone text default null,
                                       p_notes text default null, p_distance_m int default null, p_rider uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); est jsonb; b bookings; v_rider uuid;
  plat float8 := (p_pickup ->> 'lat')::float8; plng float8 := (p_pickup ->> 'lng')::float8;
  dlat float8 := (p_dropoff ->> 'lat')::float8; dlng float8 := (p_dropoff ->> 'lng')::float8;
begin
  if p_vtype not in ('moto', 'taxi', 'tricycle', 'truck') then raise exception 'invalid vehicle type'; end if;
  if p_payment not in ('cash', 'mtn_momo', 'orange_money') then p_payment := 'cash'; end if;
  if plat is null or plng is null or dlat is null or dlng is null then raise exception 'pickup and destination required'; end if;
  if not in_service_area(plat, plng) or not in_service_area(dlat, dlng) then
    raise exception 'outside the service area' using hint = 'outside_area';
  end if;
  if (select count(*) from bookings where passenger_user = uid and status = 'requested' and created_at > now() - interval '2 minutes') >= 2 then
    raise exception 'you already have a pending request';
  end if;
  perform check_rate('trip', 20, interval '1 hour');
  est := estimate_trip(plat, plng, dlat, dlng, p_vtype, p_distance_m);
  -- A chosen rider is honoured only if they can really take the trip now.
  if p_rider is not null then
    select p.id into v_rider from providers p
     where p.id = p_rider and provider_is_shown(p) and provider_is_live(p) and p.vehicle ->> 'type' = p_vtype
       and p.owner_user_id is distinct from uid and distance_m(p.lat, p.lng, plat, plng) <= dispatch_radius(p_vtype);
  end if;
  insert into bookings (passenger_user, passenger_name, passenger_phone, vehicle_type, pickup_lat, pickup_lng, pickup_label,
                        dropoff_lat, dropoff_lng, dropoff_label, pickup, dropoff, status, fare_estimate_xaf, distance_m, eta_min,
                        payment_method, notes, city, requested_provider)
  values (uid, nullif(left(trim(p_passenger_name), 80), ''), nullif(left(trim(p_passenger_phone), 25), ''), p_vtype::vehicle_type,
          plat, plng, left(coalesce(p_pickup ->> 'label', ''), 200),
          dlat, dlng, left(coalesce(p_dropoff ->> 'label', ''), 200),
          st_setsrid(st_makepoint(plng, plat), 4326)::geography, st_setsrid(st_makepoint(dlng, dlat), 4326)::geography,
          'requested', (est ->> 'fare_estimate_xaf')::int, (est ->> 'distance_m')::int, (est ->> 'eta_min')::int,
          p_payment::payment_method, left(p_notes, 300), nearest_city(plat, plng), v_rider)
  returning * into b;
  insert into booking_events (booking_id, status, actor) values (b.id, 'requested', uid::text);
  return booking_json(b) || jsonb_build_object('provider', null, 'provider_phone', null);
end $$;

create or replace function expire_stale_trips() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  -- Skips rows another request is already handling, so thousands of polls never queue up.
  update bookings set status = 'expired', updated_at = now()
   where id in (select id from bookings where status = 'requested' and created_at < now() - interval '2 minutes'
                 order by created_at limit 200 for update skip locked);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function incoming_requests() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p providers; v_type text;
begin
  perform expire_stale_trips();
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not p.is_online or p.vehicle is null then return '[]'; end if;
  -- Heartbeat, at most one write a minute (the app polls every few seconds).
  if p.last_seen_at is null or p.last_seen_at < now() - interval '1 minute' then
    update providers set last_seen_at = now() where id = p.id;
  end if;
  v_type := p.vehicle ->> 'type';
  if exists (select 1 from bookings where provider_id = p.id and status in ('accepted', 'arriving', 'in_progress')) then return '[]'; end if;
  return coalesce((select jsonb_agg(booking_json(x.b) || jsonb_build_object(
                            'passenger_phone', mask_phone((x.b).passenger_phone), 'pickup_distance_m', x.d,
                            'direct', coalesce((x.b).requested_provider = p.id, false))
                          order by ((x.b).requested_provider = p.id) desc nulls last, x.d, (x.b).created_at)
                     from (select b, distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) as d from bookings b
                            where b.status = 'requested' and b.provider_id is null
                              and b.created_at > now() - interval '2 minutes'
                              and b.vehicle_type::text = v_type
                              and b.passenger_user is distinct from p.owner_user_id
                              and not (p.id = any (b.declined_by))
                              and b.pickup_lat between p.lat - 0.3 and p.lat + 0.3 and b.pickup_lng between p.lng - 0.3 and p.lng + 0.3
                              and trip_open_to(b, p.id)) x
                    where x.d <= dispatch_radius(v_type)), '[]');
end $$;

create or replace function accept_trip(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; b bookings;
begin
  perform require_registered();
  -- Locking the rider first means they cannot accept two trips at the same moment.
  select * into p from providers where owner_user_id = auth.uid() for update;
  if not found or p.verification_status <> 'approved' or not p.is_online or p.vehicle is null then return false; end if;
  if exists (select 1 from bookings where provider_id = p.id and status in ('accepted', 'arriving', 'in_progress')) then return false; end if;
  select * into b from bookings where id = p_id for update;          -- row lock: single winner
  if not found or b.status <> 'requested' or b.provider_id is not null or b.created_at < now() - interval '3 minutes' then return false; end if;
  if b.passenger_user = auth.uid() then return false; end if;         -- no trips with yourself (fake ratings)
  if b.vehicle_type::text is distinct from p.vehicle ->> 'type' then return false; end if;
  if not trip_open_to(b, p.id) then return false; end if;
  if distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) > dispatch_radius(b.vehicle_type::text) * 1.25 then return false; end if;
  update bookings set provider_id = p.id, status = 'accepted', accepted_at = now(), updated_at = now() where id = p_id;
  insert into booking_events (booking_id, status, actor) values (p_id, 'accepted', p.id::text);
  perform notify_user(b.passenger_user, 'booking_accepted', jsonb_build_object('provider', p.display_name));
  return true;
end $$;

-- Customer view of a trip: rider phone and exact live position only while the trip is active.
create or replace function get_trip(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bookings; p providers; revealed boolean; active boolean;
begin
  perform expire_stale_trips();
  select * into b from bookings where id = p_id;
  if not found then return null; end if;
  if not (b.passenger_user = auth.uid() or b.provider_id = my_provider_id() or is_admin()) then return null; end if;
  select * into p from providers where id = b.provider_id;
  revealed := b.status in ('accepted', 'arriving', 'in_progress', 'completed');
  active := b.status in ('accepted', 'arriving', 'in_progress');
  return booking_json(b) || jsonb_build_object(
    'provider', case when p.id is null then null else provider_json(p, 'guest')
       || case when active then jsonb_build_object('last_location', jsonb_build_object('lat', p.lat, 'lng', p.lng), 'seen_at', p.last_seen_at) else '{}' end end,
    'requested_provider_name', (select display_name from providers where id = b.requested_provider),
    'provider_phone', case when revealed then p.phone end);
end $$;

create or replace function my_trips() returns jsonb
language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(booking_json(x.b) || jsonb_build_object(
           'provider', (select provider_json(p, 'guest') from providers p where p.id = (x.b).provider_id),
           'provider_phone', null) order by (x.b).created_at desc), '[]')
    from (select b from bookings b where b.passenger_user = auth.uid() order by b.created_at desc limit 100) x;
$$;

create or replace function provider_trips() returns jsonb
language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(booking_json(x.b) order by (x.b).created_at desc), '[]')
    from (select b from bookings b where b.provider_id = my_provider_id() order by b.created_at desc limit 400) x;
$$;

create or replace function set_trip_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
declare b bookings; pid uuid := my_provider_id(); is_passenger boolean; is_rider boolean;
begin
  perform require_user();
  select * into b from bookings where id = p_id for update;
  if not found then return false; end if;
  is_passenger := b.passenger_user = auth.uid();
  is_rider := pid is not null and b.provider_id = pid;
  if p_status = 'cancelled' and (is_passenger or is_rider or is_admin()) and b.status in ('requested', 'accepted', 'arriving') then
    update bookings set status = 'cancelled', updated_at = now() where id = p_id;
  elsif is_rider and p_status = 'arriving' and b.status = 'accepted' then
    update bookings set status = 'arriving', arrived_at = now(), updated_at = now() where id = p_id;
  elsif is_rider and p_status = 'in_progress' and b.status in ('accepted', 'arriving') then
    update bookings set status = 'in_progress', started_at = now(), updated_at = now() where id = p_id;
  elsif is_rider and p_status = 'completed' and b.status in ('arriving', 'in_progress') then
    update bookings set status = 'completed', completed_at = now(), fare_final_xaf = fare_estimate_xaf, updated_at = now() where id = p_id;
    update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + b.fare_estimate_xaf where id = pid;
    perform notify_user(b.passenger_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = pid)));
  else
    return false;
  end if;
  insert into booking_events (booking_id, status, actor) values (p_id, p_status::booking_status, auth.uid()::text);
  return true;
end $$;

-- ============================================================================
-- 10. Rentals: by town, no double booking
-- ============================================================================
drop function if exists list_rentals();
create or replace function list_rentals(p_city text default null, p_provider uuid default null, p_type text default null,
                                        p_limit int default 200, p_offset int default 0) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(rental_vehicle_json(x.v) order by (x.v).price_per_day_xaf, (x.v).id), '[]')
    from (select v from rental_vehicles v join providers p on p.id = v.provider_id
           where v.available and provider_is_shown(p)
             and (p_city is null or p.city_name = p_city)
             and (p_provider is null or p.id = p_provider)
             and (p_type is null or v.type = p_type)
           order by v.price_per_day_xaf, v.id
           limit least(greatest(coalesce(p_limit, 200), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x;
$$;

create or replace function create_rental_request(p_vehicle uuid, p_name text, p_phone text, p_start date, p_end date, p_with_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := require_user(); v rental_vehicles; r rental_requests;
begin
  select * into v from rental_vehicles where id = p_vehicle;
  if not found or not v.available or not provider_is_approved(v.provider_id) then raise exception 'vehicle unavailable'; end if;
  if exists (select 1 from providers where id = v.provider_id and owner_user_id = uid) then raise exception 'you cannot rent your own vehicle'; end if;
  if p_end is null or p_start is null or p_end < p_start or p_start < current_date or p_end > p_start + 180 or p_start > current_date + 365 then
    raise exception 'invalid dates';
  end if;
  if exists (select 1 from rental_requests x where x.vehicle_id = v.id and x.status in ('confirmed', 'active')
                and x.start_date <= p_end and x.end_date >= p_start) then
    raise exception 'vehicle unavailable on these dates';
  end if;
  if length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) not between 8 and 15 then raise exception 'phone required'; end if;
  perform check_rate('rental', 10, interval '1 hour');
  insert into rental_requests (vehicle_id, vehicle_label, provider_id, customer_user, customer_name, phone, start_date, end_date,
                               with_driver, total_xaf, deposit_xaf)
  values (v.id, v.brand || ' ' || v.model, v.provider_id, uid, coalesce(nullif(left(trim(p_name), 80), ''), 'Client'), left(trim(p_phone), 25),
          p_start, p_end, coalesce(p_with_driver, false), (p_end - p_start + 1) * v.price_per_day_xaf, v.deposit_xaf)
  returning * into r;
  perform notify_user((select owner_user_id from providers where id = v.provider_id), 'rental_requested',
                      jsonb_build_object('vehicle', r.vehicle_label, 'customer', r.customer_name));
  return rental_request_json(r);
end $$;

create or replace function get_rental_request(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select rental_request_json(r)
    from rental_requests r where r.id = p_id and (r.customer_user = auth.uid() or r.provider_id = my_provider_id() or is_admin());
$$;

create or replace function my_rental_requests() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(rental_request_json(x.r) order by (x.r).created_at desc), '[]')
    from (select r from rental_requests r where r.customer_user = auth.uid() order by r.created_at desc limit 100) x;
$$;

create or replace function provider_rental_requests() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(rental_request_json(x.r) order by (x.r).created_at desc), '[]')
    from (select r from rental_requests r where r.provider_id = my_provider_id() order by r.created_at desc limit 300) x;
$$;

create or replace function respond_rental(p_id uuid, p_confirm boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare r rental_requests;
begin
  perform require_registered();
  select * into r from rental_requests where id = p_id and provider_id = my_provider_id() and status = 'requested' for update;
  if not found then return false; end if;
  if p_confirm then
    -- One confirmation at a time per vehicle, and never two customers on the same dates.
    perform 1 from rental_vehicles where id = r.vehicle_id for update;
    if exists (select 1 from rental_requests x where x.vehicle_id = r.vehicle_id and x.id <> r.id and x.status in ('confirmed', 'active')
                  and x.start_date <= r.end_date and x.end_date >= r.start_date) then
      raise exception 'vehicle unavailable on these dates';
    end if;
  end if;
  update rental_requests set status = case when p_confirm then 'confirmed' else 'declined' end, updated_at = now() where id = p_id;
  perform notify_user(r.customer_user, case when p_confirm then 'rental_confirmed' else 'rental_declined' end,
                      jsonb_build_object('vehicle', r.vehicle_label));
  return true;
end $$;

create or replace function set_rental_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r rental_requests;
begin
  perform require_user();
  if p_status = 'cancelled' then
    update rental_requests set status = 'cancelled', updated_at = now()
     where id = p_id and customer_user = auth.uid() and status in ('requested', 'confirmed') returning * into r;
  elsif p_status = 'active' then
    update rental_requests set status = 'active', updated_at = now()
     where id = p_id and provider_id = my_provider_id() and status = 'confirmed' returning * into r;
  elsif p_status = 'completed' then
    update rental_requests set status = 'completed', updated_at = now()
     where id = p_id and provider_id = my_provider_id() and status = 'active' returning * into r;
    if found then
      update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + r.total_xaf where id = r.provider_id;
      perform notify_user(r.customer_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = r.provider_id)));
    end if;
  end if;
  return r.id is not null;
end $$;

create or replace function add_fleet_vehicle(f jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered(); pid uuid := my_provider_id(); v rental_vehicles;
begin
  if pid is null or (select kind from providers where id = pid) <> 'business' then raise exception 'business account required'; end if;
  if (select count(*) from rental_vehicles where provider_id = pid) >= 200 then raise exception 'fleet limit reached'; end if;
  insert into rental_vehicles (provider_id, type, brand, model, plate, seats, price_per_hour_xaf, price_per_day_xaf, with_driver, deposit_xaf, photo_url)
  values (pid, f ->> 'type', left(trim(f ->> 'brand'), 60), left(trim(f ->> 'model'), 60), upper(left(trim(f ->> 'plate'), 20)), (f ->> 'seats')::int,
          coalesce((f ->> 'price_per_hour_xaf')::int, 0), (f ->> 'price_per_day_xaf')::int, coalesce((f ->> 'with_driver')::boolean, false),
          coalesce((f ->> 'deposit_xaf')::int, 0), media_ok(f ->> 'photo', uid))
  returning * into v;
  update providers set services = array_append(services, 'rent') where id = pid and not 'rent' = any (services);
  return rental_vehicle_json(v);
end $$;

create or replace function update_fleet_vehicle(p_id uuid, f jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v rental_vehicles;
begin
  perform require_registered();
  update rental_vehicles set
    available = coalesce((f ->> 'available')::boolean, available),
    with_driver = coalesce((f ->> 'with_driver')::boolean, with_driver),
    price_per_day_xaf = coalesce(nullif((f ->> 'price_per_day_xaf')::int, 0), price_per_day_xaf),
    price_per_hour_xaf = coalesce((f ->> 'price_per_hour_xaf')::int, price_per_hour_xaf),
    photo_url = coalesce(media_ok(f ->> 'photo', auth.uid()), photo_url)
   where id = p_id and (provider_id = my_provider_id() or is_admin()) returning * into v;
  if not found then raise exception 'not found'; end if;
  return rental_vehicle_json(v);
end $$;

create or replace function remove_fleet_vehicle(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_registered();
  if exists (select 1 from rental_requests where vehicle_id = p_id and status in ('confirmed', 'active')) and not is_admin() then
    raise exception 'this vehicle has a confirmed rental';
  end if;
  delete from rental_vehicles where id = p_id and (provider_id = my_provider_id() or is_admin());
  return found;
end $$;

-- ============================================================================
-- 11. Parcels: local couriers only, private contacts, protected delivery code
-- ============================================================================
-- Unpredictable 4-digit code. With 5 attempts, guessing succeeds about once in 1,800 tries.
create or replace function new_delivery_code() returns text
language sql volatile security definer set search_path = public as $$
  select lpad((1000 + (('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 9000))::text, 4, '0');
$$;

create or replace function create_parcel(x jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := require_user(); d int; base int; per_km int; r parcels;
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
  d := distance_m(plat, plng, dlat, dlng);
  base := case x ->> 'size' when 'small' then 500 when 'medium' then 1000 else 2000 end;
  per_km := case when x ->> 'size' = 'large' then 200 else 100 end;
  insert into parcels (sender_user, sender_name, sender_phone, receiver_name, receiver_phone, pickup, dropoff, size, notes, fare_xaf, otp, city)
  values (uid, left(trim(x ->> 'sender_name'), 80), left(trim(x ->> 'sender_phone'), 25),
          left(trim(x ->> 'receiver_name'), 80), left(trim(x ->> 'receiver_phone'), 25),
          jsonb_build_object('lat', plat, 'lng', plng, 'label', left(coalesce(x -> 'pickup' ->> 'label', ''), 200)),
          jsonb_build_object('lat', dlat, 'lng', dlng, 'label', left(coalesce(x -> 'dropoff' ->> 'label', ''), 200)),
          x ->> 'size', left(x ->> 'notes', 300),
          round((base + d / 1000.0 * per_km) / 25.0) * 25, new_delivery_code(), nearest_city(plat, plng))
  returning * into r;
  return parcel_json(r, true);
end $$;

create or replace function my_parcels() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(parcel_json(t.x, true) order by (t.x).created_at desc), '[]')
    from (select x from parcels x where x.sender_user = auth.uid() order by x.created_at desc limit 100) t;
$$;

-- Open jobs near the courier (contacts masked until accepted) + the courier's own deliveries.
create or replace function provider_parcels() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p providers;
begin
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not 'express' = any (p.services) then return '[]'; end if;
  return coalesce((select jsonb_agg(t.j order by t.mine desc, t.created_at desc) from (
      (select parcel_json(x, false) || jsonb_build_object('sender_phone', mask_phone(x.sender_phone), 'receiver_phone', mask_phone(x.receiver_phone),
                                                          'sender_name', short_name(x.sender_name), 'receiver_name', short_name(x.receiver_name),
                                                          'sender_user_id', null) as j,
              false as mine, x.created_at
         from parcels x
        where x.status = 'requested' and x.created_at > now() - interval '3 days' and x.sender_user is distinct from p.owner_user_id
          and (x.city = p.city_name or distance_m(p.lat, p.lng, (x.pickup ->> 'lat')::float8, (x.pickup ->> 'lng')::float8) <= 20000)
        order by x.created_at desc limit 50)
      union all
      (select parcel_json(x, false), true, x.created_at from parcels x
        where x.provider_id = p.id and x.status <> 'cancelled' order by x.created_at desc limit 100)) t), '[]');
end $$;

create or replace function get_parcel(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select parcel_json(x, coalesce(x.sender_user = auth.uid(), false))
    from parcels x where x.id = p_id and (x.sender_user = auth.uid() or x.provider_id = my_provider_id() or is_admin());
$$;

create or replace function accept_parcel(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; r parcels;
begin
  perform require_registered();
  select * into p from providers where owner_user_id = auth.uid();
  if not found or p.verification_status <> 'approved' or not 'express' = any (p.services) then return false; end if;
  update parcels x set provider_id = p.id, status = 'accepted', updated_at = now()
   where x.id = p_id and x.status = 'requested' and x.sender_user is distinct from p.owner_user_id
     and (x.city = p.city_name or distance_m(p.lat, p.lng, (x.pickup ->> 'lat')::float8, (x.pickup ->> 'lng')::float8) <= 20000)
  returning * into r;
  if not found then return false; end if;
  perform notify_user(r.sender_user, 'parcel_accepted', jsonb_build_object('provider', p.display_name));
  return true;
end $$;

-- Five wrong codes lock the delivery until the sender creates a new code.
create or replace function deliver_parcel(p_id uuid, p_otp text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r parcels;
begin
  perform require_registered();
  select * into r from parcels where id = p_id and provider_id = my_provider_id() and status in ('accepted', 'in_transit') for update;
  if not found or r.otp_attempts >= 5 then return false; end if;
  if r.otp is distinct from trim(p_otp) then
    update parcels set otp_attempts = otp_attempts + 1, updated_at = now() where id = p_id returning * into r;
    if r.otp_attempts = 5 then perform notify_user(r.sender_user, 'parcel_code_locked', jsonb_build_object('receiver', r.receiver_name)); end if;
    return false;
  end if;
  update parcels set status = 'delivered', updated_at = now() where id = p_id;
  update providers set trips_completed = trips_completed + 1, earnings_xaf = earnings_xaf + r.fare_xaf where id = r.provider_id;
  perform notify_user(r.sender_user, 'parcel_delivered', jsonb_build_object('receiver', r.receiver_name));
  perform notify_user(r.sender_user, 'rate_request', jsonb_build_object('provider', (select display_name from providers where id = r.provider_id)));
  return true;
end $$;

create or replace function renew_parcel_code(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_user(); r parcels;
begin
  perform check_rate('parcel_code', 5, interval '1 hour');
  update parcels set otp = new_delivery_code(), otp_attempts = 0, updated_at = now()
   where id = p_id and sender_user = uid and status in ('requested', 'accepted', 'in_transit') returning * into r;
  if not found then raise exception 'not found'; end if;
  return parcel_json(r, true);
end $$;

-- ============================================================================
-- 12. Admin lists: filtered in the database and capped
-- ============================================================================
drop function if exists admin_queue(text, text);
create or replace function admin_queue(p_status text default null, p_kind text default null, p_city text default null,
                                       p_search text default null, p_media boolean default false, p_limit int default 500) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := lower(trim(coalesce(p_search, '')));
begin
  perform require_admin();
  return coalesce((select jsonb_agg(provider_json(x.p, 'private')
                                    order by ((x.p).verification_status = 'pending') desc, (x.p).submitted_at desc nulls last)
                     from (select p from providers p
                            where (p_status is null or p.verification_status::text = p_status)
                              and (p_kind is null or p.kind::text = p_kind)
                              and (p_city is null or p.city_name = p_city)
                              and (not coalesce(p_media, false) or p.pending_media is not null)
                              and (q = '' or position(q in lower(concat_ws(' ', p.display_name, p.phone, p.vehicle ->> 'plate', p.business ->> 'registration_number'))) > 0)
                            order by (p.verification_status = 'pending') desc, p.submitted_at desc nulls last
                            limit least(greatest(coalesce(p_limit, 500), 1), 2000)) x), '[]');
end $$;

-- Badges of the console, without downloading the whole queue.
create or replace function admin_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object('pending', (select count(*) from providers where verification_status = 'pending' and not is_demo),
                            'media', (select count(*) from providers where pending_media is not null));
end $$;

drop function if exists admin_users(text);
create or replace function admin_users(p_role text default null, p_city text default null, p_search text default null, p_limit int default 500) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := lower(trim(coalesce(p_search, '')));
begin
  perform require_admin();
  return coalesce((select jsonb_agg(user_json(x.pr) || jsonb_build_object(
                        'verification_status', p.verification_status, 'provider_name', p.display_name)
                      order by (x.pr).created_at desc)
                     from (select pr from profiles pr
                            where pr.role <> 'admin' and pr.user_id is not null and (p_role is null or account_type(pr) = p_role)
                              and (p_city is null or pr.city = p_city)
                              and (q = '' or position(q in lower(concat_ws(' ', pr.full_name, pr.phone, pr.email))) > 0)
                            order by pr.created_at desc limit least(greatest(coalesce(p_limit, 500), 1), 2000)) x
                     left join providers p on p.owner_user_id = (x.pr).user_id), '[]');
end $$;

-- ============================================================================
-- 13. Privileges
-- ============================================================================
do $$
declare f text;
begin
  -- internal helpers
  foreach f in array array[
    'check_rate(text,int,interval)', 'media_ok(text,uuid)', 'media_list(jsonb,uuid,text[])', 'clean_comment(text)', 'short_name(text)',
    'refresh_rating(uuid)', 'review_stars(text,uuid)', 'rental_request_json(rental_requests)', 'dispatch_radius(text)',
    'trip_open_to(bookings,uuid)', 'new_delivery_code()', 'validate_application(jsonb,provider_kind,uuid)',
    'can_upload_media(text)', 'media_in_use(text)', 'expire_stale_trips()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  -- used by the storage policies
  execute 'grant execute on function can_upload_media(text), media_in_use(text) to authenticated';

  -- guests too
  foreach f in array array[
    'provider_reviews(uuid,int,int)', 'search_providers(text,text,text,text,boolean,double precision,double precision,int,int)',
    'nearby_riders(double precision,double precision,int)', 'list_rentals(text,uuid,text,int,int)'
  ] loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;

  -- signed-in sessions (each function checks who may do what)
  foreach f in array array[
    'create_trip(text,jsonb,jsonb,text,text,text,text,int,uuid)', 'rate_transaction(text,uuid,int,text)', 'pending_reviews()',
    'update_provider_media(text,jsonb)', 'renew_parcel_code(uuid)',
    'admin_reviews(int)', 'admin_hide_review(uuid,boolean,text)', 'admin_review_media(uuid,boolean,text)', 'admin_set_media(uuid,text,jsonb)',
    'admin_queue(text,text,text,text,boolean,int)', 'admin_counts()', 'admin_users(text,text,text,int)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- The parcels table keeps its column-level protection of the delivery code.
revoke select (otp, otp_attempts) on parcels from anon, authenticated;
