-- Push notifications: riders hear about trips even when the app is in the background, and
-- everyone gets their GoBert notifications on the phone.
--   booking / notification → trigger → pg_net → Edge Function "push-dispatch" → phone
-- The function knows nothing by itself: it asks push_targets() what to send, with a secret that
-- is created here, in the Vault, and never leaves the database and its own requests.
-- Once per project, also store the function's address (see docs/GO_LIVE.md):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/push-dispatch', 'push_dispatch_url');

create extension if not exists pg_net with schema extensions;

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on push_subscriptions (user_id, created_at desc);
alter table push_subscriptions enable row level security; -- no policy: functions only
revoke all on push_subscriptions from anon, authenticated;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'push_dispatch_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'push_dispatch_secret');
  end if;
end $$;

-- Only the browsers' own push services are accepted, so our server can never be made to call
-- another address. Ten devices per account; the oldest is forgotten first.
create or replace function save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := require_registered();
begin
  if coalesce(length(p_endpoint), 0) not between 30 and 1000
     or p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[^\s]+$'
     or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{80,100}=*$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{16,40}=*$' then
    raise exception 'invalid push subscription';
  end if;
  perform check_rate('push', 30, interval '1 hour');
  -- A phone belongs to whoever is signed in on it now.
  insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (uid, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  delete from push_subscriptions where id in (
    select id from push_subscriptions where user_id = uid order by created_at desc offset 10);
  return true;
end $$;

create or replace function remove_push_subscription(p_endpoint text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
  return found;
end $$;

create or replace function push_token_ok(p_token text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select extensions.digest(decrypted_secret, 'sha256') = extensions.digest(coalesce(p_token, ''), 'sha256')
                     from vault.decrypted_secrets where name = 'push_dispatch_secret'), false);
$$;

-- What to send, and to which phones. Trips follow the same rules as incoming_requests():
-- vehicle, distance, not busy, not declined, chosen rider first. No customer details.
create or replace function push_targets(p_token text, p_kind text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b bookings; n record; v_subs jsonb;
begin
  if not push_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind = 'trip' then
    select * into b from bookings where id = p_id;
    if not found or b.status <> 'requested' or b.provider_id is not null or b.created_at < now() - interval '2 minutes' then return null; end if;
    select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'lang', coalesce(pr.language, 'fr'),
                                        'distance_m', x.d, 'direct', coalesce(b.requested_provider = x.id, false)))
      into v_subs
      from (select p.id, p.owner_user_id, distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) as d
              from providers p
             where p.is_online and p.verification_status = 'approved' and p.vehicle ->> 'type' = b.vehicle_type::text
               and p.lat between b.pickup_lat - 0.3 and b.pickup_lat + 0.3 and p.lng between b.pickup_lng - 0.3 and b.pickup_lng + 0.3
               and provider_is_live(p) and p.owner_user_id is distinct from b.passenger_user
               and not (p.id = any (b.declined_by)) and trip_open_to(b, p.id)
               and distance_m(p.lat, p.lng, b.pickup_lat, b.pickup_lng) <= dispatch_radius(b.vehicle_type::text)
               and not exists (select 1 from bookings o where o.provider_id = p.id and o.status in ('accepted', 'arriving', 'in_progress'))
             order by 3 limit 20) x
      join push_subscriptions s on s.user_id = x.owner_user_id
      left join profiles pr on pr.user_id = x.owner_user_id;
    return jsonb_build_object('kind', 'trip', 'id', b.id, 'fare', b.fare_estimate_xaf, 'subs', coalesce(v_subs, '[]'),
                              'reopens', b.requested_provider is not null and not (b.requested_provider = any (b.declined_by))
                                         and b.created_at > now() - interval '45 seconds');
  elsif p_kind = 'notification' then
    select user_id, kind into n from notifications where id = p_id and created_at > now() - interval '1 hour';
    if not found then return null; end if;
    select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'lang', coalesce(pr.language, 'fr')))
      into v_subs from push_subscriptions s left join profiles pr on pr.user_id = s.user_id where s.user_id = n.user_id;
    return jsonb_build_object('kind', n.kind, 'id', p_id, 'subs', coalesce(v_subs, '[]'));
  end if;
  return null;
end $$;

-- Phones that no longer exist (the push service answered 404 or 410).
create or replace function push_gone(p_token text, p_endpoints text[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not push_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from push_subscriptions where endpoint = any (p_endpoints);
  get diagnostics n = row_count;
  return n;
end $$;

-- Asks the Edge Function to send. Runs after the transaction commits, and can never make a
-- booking fail: any problem here is ignored (riders still see the trip in the app).
create or replace function push_send(p_kind text, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_token text;
begin
  if not exists (select 1 from push_subscriptions) then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'push_dispatch_url';
  select decrypted_secret into v_token from vault.decrypted_secrets where name = 'push_dispatch_secret';
  if v_url is null or v_token is null then return; end if;
  perform net.http_post(url := v_url, body := jsonb_build_object('kind', p_kind, 'id', p_id),
                        headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-token', v_token),
                        timeout_milliseconds := 5000);
exception when others then
  raise warning 'push_send: %', sqlerrm;
end $$;

create or replace function push_on_booking() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform push_send('trip', new.id);
  return new;
end $$;

create or replace function push_on_notification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id is not null and exists (select 1 from push_subscriptions where user_id = new.user_id) then
    perform push_send('notification', new.id);
  end if;
  return new;
end $$;

drop trigger if exists bookings_push on bookings;
create trigger bookings_push after insert on bookings for each row when (new.status = 'requested') execute function push_on_booking();
-- The chosen rider declined: tell the others at once.
drop trigger if exists bookings_push_declined on bookings;
create trigger bookings_push_declined after update of declined_by on bookings for each row
  when (new.status = 'requested' and new.requested_provider is not null
        and new.requested_provider = any (new.declined_by) and not (new.requested_provider = any (old.declined_by)))
  execute function push_on_booking();
drop trigger if exists notifications_push on notifications;
create trigger notifications_push after insert on notifications for each row execute function push_on_notification();

revoke execute on function push_token_ok(text), push_targets(text, text, uuid), push_gone(text, text[]), push_send(text, uuid),
  push_on_booking(), push_on_notification(), save_push_subscription(text, text, text), remove_push_subscription(text)
  from public, anon, authenticated;
grant execute on function save_push_subscription(text, text, text), remove_push_subscription(text) to authenticated;
grant execute on function push_targets(text, text, uuid), push_gone(text, text[]) to service_role;
