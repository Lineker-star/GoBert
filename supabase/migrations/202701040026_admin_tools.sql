-- Phase 8, item 7 (first part) and item 4 (retention): tools for the admin console.
--
--  1. Live figures: admin_live() (online riders, open requests, unanswered rate, average wait,
--     revenue today, pending verifications), for every admin role.
--  2. Prices: every change is a version with a start date (now or later). Fares use the version in
--     force (fare_rule). History, cancel a scheduled change, undo the current one (a new version
--     that brings back the previous values; nothing is deleted). Super admin, fresh code, audited.
--  3. Feature flags: maintenance banner (FR/EN message) and a switch per service (rides, rentals,
--     parcels). A paused service refuses new requests in the database, whatever the app shows.
--  4. Retention of ID documents: files of applications rejected more than 180 days ago, and of
--     accounts deleted more than 30 days ago, are deleted every night through the Storage API by
--     the doc-retention function (the database cannot delete storage files itself). Each deletion
--     is logged.
-- Adds objects only. Rollback: a new migration; fare_rule falls back to pricing_rules when no
-- version exists.

-- ---------------------------------------------------------------- permissions for the new functions
insert into private.admin_permissions (fn, roles, reauth) values
  ('admin_live',             '{support,verifier,finance}', false),
  ('admin_pricing',          '{}', false),
  ('admin_schedule_pricing', '{}', true),
  ('admin_undo_pricing',     '{}', true),
  ('admin_flags',            '{}', false),
  ('admin_set_flag',         '{}', true),
  ('admin_retention',        '{}', false)
on conflict (fn) do update set roles = excluded.roles, reauth = excluded.reauth;

-- ---------------------------------------------------------------- 1. live figures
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
    'pending_approvals', (select count(*) from approval_requests where status = 'pending' and expires_at > now()));
end $$;

-- ---------------------------------------------------------------- 2. price versions
create table if not exists pricing_versions (
  id uuid primary key default gen_random_uuid(),
  vehicle_type text not null check (vehicle_type in ('moto', 'taxi', 'tricycle', 'truck')),
  base_fare integer not null check (base_fare between 0 and 1000000),
  per_km integer not null check (per_km between 0 and 100000),
  per_min integer not null check (per_min between 0 and 100000),
  min_fare integer not null check (min_fare between 0 and 1000000),
  night_multiplier numeric(4, 2) not null default 1 check (night_multiplier between 1 and 3),
  effective_from timestamptz not null default now(),
  note text check (length(note) <= 300),
  undo_of uuid references pricing_versions (id),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),  -- distinct even for two changes in one transaction (tie-break)
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id) on delete set null
);
create index if not exists pricing_versions_type_from_idx on pricing_versions (vehicle_type, effective_from desc);
alter table pricing_versions enable row level security;
revoke all on pricing_versions from public, anon, authenticated;

-- Today's rules become the first version of each type.
insert into pricing_versions (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier, effective_from, note)
select distinct on (vehicle_type::text) vehicle_type::text, coalesce(base_fare, 0), coalesce(per_km, 0), coalesce(per_min, 0),
       coalesce(min_fare, 0), greatest(least(coalesce(night_multiplier, 1), 3), 1), coalesce(updated_at, created_at, now()),
       'Tarif en place avant l''historique'
  from pricing_rules
 where vehicle_type is not null and vehicle_type::text in ('moto', 'taxi', 'tricycle', 'truck')
   and not exists (select 1 from pricing_versions v where v.vehicle_type = pricing_rules.vehicle_type::text)
 order by vehicle_type::text, updated_at desc nulls last;

-- The version in force for a type at a given time (null when none).
create or replace function pricing_version_at(p_vtype text, p_at timestamptz default now()) returns pricing_versions
language sql stable security definer set search_path = public as $$
  select * from pricing_versions
   where vehicle_type = p_vtype and cancelled_at is null and effective_from <= p_at
   order by effective_from desc, created_at desc limit 1;
$$;
revoke all on function pricing_version_at(text, timestamptz) from public, anon, authenticated;

-- Fares read the version in force; before any version exists, the old table, then the defaults.
create or replace function public.fare_rule(p_vtype text) returns jsonb
language plpgsql stable set search_path = public as $$
declare r jsonb; v pricing_versions;
begin
  v := pricing_version_at(p_vtype, now());
  if v.id is not null then
    return jsonb_build_object('base_fare', v.base_fare, 'per_km', v.per_km, 'per_min', v.per_min, 'min_fare', v.min_fare,
                              'night_multiplier', v.night_multiplier);
  end if;
  select jsonb_build_object('base_fare', base_fare, 'per_km', per_km, 'per_min', per_min, 'min_fare', min_fare,
                            'night_multiplier', coalesce(night_multiplier, 1))
    into r
    from pricing_rules where vehicle_type::text = p_vtype order by updated_at desc nulls last limit 1;
  if r is null then
    r := case p_vtype
      when 'moto' then '{"base_fare":300,"per_km":100,"per_min":25,"min_fare":500,"night_multiplier":1}'
      when 'taxi' then '{"base_fare":500,"per_km":150,"per_min":30,"min_fare":800,"night_multiplier":1}'
      when 'tricycle' then '{"base_fare":400,"per_km":120,"per_min":25,"min_fare":600,"night_multiplier":1}'
      when 'truck' then '{"base_fare":1000,"per_km":300,"per_min":50,"min_fare":2000,"night_multiplier":1}'
    end::jsonb;
  end if;
  if r is null then raise exception 'unknown vehicle type'; end if;
  return r;
end $$;
revoke all on function public.fare_rule(text) from public, anon, authenticated;

-- A price change, now (p_from null) or later (up to 180 days ahead).
create or replace function admin_schedule_pricing(p_vtype text, p_base integer, p_per_km integer, p_per_min integer, p_min integer,
                                                  p_night numeric, p_from timestamptz default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_id uuid; v_from timestamptz := coalesce(p_from, now()); v_before jsonb;
begin
  if p_vtype not in ('moto', 'taxi', 'tricycle', 'truck') or p_base is null or p_per_km is null or p_per_min is null or p_min is null
     or least(p_base, p_per_km, p_per_min, p_min) < 0 or greatest(p_base, p_min) > 1000000 or greatest(p_per_km, p_per_min) > 100000
     or p_night is null or p_night < 1 or p_night > 3 then
    raise exception 'invalid pricing' using errcode = '22023';
  end if;
  if v_from < now() - interval '1 minute' or v_from > now() + interval '180 days' then
    raise exception 'the start date must be between now and 180 days ahead' using errcode = '22023', hint = 'start_date';
  end if;
  v_before := fare_rule(p_vtype);
  insert into pricing_versions (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier, effective_from, note, created_by)
  values (p_vtype, p_base, p_per_km, p_per_min, p_min, round(p_night, 2), greatest(v_from, now()), nullif(trim(p_note), ''), v_me)
  returning id into v_id;
  perform audit_change('pricing_schedule', 'pricing_versions', v_id, v_before,
    jsonb_build_object('vehicle_type', p_vtype, 'base_fare', p_base, 'per_km', p_per_km, 'per_min', p_per_min, 'min_fare', p_min,
                       'night_multiplier', round(p_night, 2), 'effective_from', greatest(v_from, now())),
    jsonb_build_object('note', p_note));
  return v_id;
end $$;

-- The old entry point (console before Phase 8 part 3): a change that starts now.
create or replace function public.admin_set_pricing(p_vtype text, p_base integer, p_per_km integer, p_per_min integer, p_min integer,
                                                    p_night numeric)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  perform admin_schedule_pricing(p_vtype, p_base, p_per_km, p_per_min, p_min, p_night, null, null);
  return true;
end $$;

create or replace function public.admin_set_pricing(p_vtype text, p_base integer, p_per_km integer, p_per_min integer, p_min integer)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  perform admin_schedule_pricing(p_vtype, p_base, p_per_km, p_per_min, p_min,
                                 coalesce((fare_rule(p_vtype) ->> 'night_multiplier')::numeric, 1), null, null);
  return true;
end $$;

-- Cancel a change that has not started, or undo the one in force (brings back the previous values
-- as a new version starting now). Older versions stay as history.
create or replace function admin_undo_pricing(p_version uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v pricing_versions; cur pricing_versions; prev pricing_versions; v_new uuid;
begin
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'a reason is required' using errcode = '22023'; end if;
  select * into v from pricing_versions where id = p_version for update;
  if v.id is null then raise exception 'price version not found' using errcode = '22023'; end if;
  if v.cancelled_at is not null then raise exception 'already cancelled' using errcode = '22023', hint = 'not_current'; end if;
  if v.effective_from > now() then
    update pricing_versions set cancelled_at = now(), cancelled_by = v_me where id = v.id;
    perform audit_change('pricing_cancel', 'pricing_versions', v.id, to_jsonb(v), null, jsonb_build_object('reason', p_reason));
    return jsonb_build_object('status', 'cancelled', 'version', v.id);
  end if;
  cur := pricing_version_at(v.vehicle_type, now());
  if cur.id is distinct from v.id then
    raise exception 'only the price in force or a scheduled one can be undone' using errcode = '22023', hint = 'not_current';
  end if;
  select * into prev from pricing_versions
   where vehicle_type = v.vehicle_type and cancelled_at is null and id <> v.id
     and (effective_from, created_at) < (v.effective_from, v.created_at)
   order by effective_from desc, created_at desc limit 1;
  if prev.id is null then raise exception 'there is no earlier price to go back to' using errcode = '22023', hint = 'nothing_to_undo'; end if;
  insert into pricing_versions (vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier, effective_from, note, undo_of, created_by)
  values (prev.vehicle_type, prev.base_fare, prev.per_km, prev.per_min, prev.min_fare, prev.night_multiplier, now(),
          left('Annulation : ' || trim(p_reason), 300), v.id, v_me)
  returning id into v_new;
  perform audit_change('pricing_undo', 'pricing_versions', v_new, to_jsonb(v), to_jsonb(prev), jsonb_build_object('reason', p_reason));
  return jsonb_build_object('status', 'undone', 'version', v_new);
end $$;

-- Current price, scheduled changes and history of every type.
create or replace function admin_pricing() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'vehicle_type', t.vtype,
      'current', fare_rule(t.vtype),
      'current_id', (pricing_version_at(t.vtype, now())).id,
      'versions', coalesce((select jsonb_agg(jsonb_build_object(
          'id', v.id, 'base_fare', v.base_fare, 'per_km', v.per_km, 'per_min', v.per_min, 'min_fare', v.min_fare,
          'night_multiplier', v.night_multiplier, 'effective_from', v.effective_from, 'note', v.note, 'undo_of', v.undo_of,
          'created_at', v.created_at, 'created_by_name', (select full_name from profiles where user_id = v.created_by),
          'cancelled_at', v.cancelled_at) order by v.effective_from desc, v.created_at desc)
        from (select * from pricing_versions where vehicle_type = t.vtype order by effective_from desc, created_at desc limit 30) v), '[]'))
      order by t.ord)
    from (values ('moto', 1), ('taxi', 2), ('tricycle', 3), ('truck', 4)) t(vtype, ord)), '[]');
end $$;

-- ---------------------------------------------------------------- 3. feature flags
create table if not exists app_flags (
  key text primary key check (key in ('maintenance', 'rides', 'rentals', 'parcels')),
  enabled boolean not null,
  payload jsonb not null default '{}',
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table app_flags enable row level security;
revoke all on app_flags from public, anon, authenticated;
insert into app_flags (key, enabled, payload) values
  ('maintenance', false, '{"message_fr": "", "message_en": ""}'),
  ('rides', true, '{}'), ('rentals', true, '{}'), ('parcels', true, '{}')
on conflict (key) do nothing;

create or replace function flag_on(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from app_flags where key = p_key), true);
$$;
revoke all on function flag_on(text) from public, anon, authenticated;

-- What the apps may show to anyone: the banner and which services take new requests.
create or replace function public_flags() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'maintenance', jsonb_build_object(
      'enabled', coalesce((select enabled from app_flags where key = 'maintenance'), false),
      'message_fr', coalesce((select payload ->> 'message_fr' from app_flags where key = 'maintenance'), ''),
      'message_en', coalesce((select payload ->> 'message_en' from app_flags where key = 'maintenance'), '')),
    'rides', flag_on('rides'), 'rentals', flag_on('rentals'), 'parcels', flag_on('parcels'));
$$;
revoke all on function public_flags() from public;
grant execute on function public_flags() to anon, authenticated;

create or replace function admin_flags() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('key', f.key, 'enabled', f.enabled, 'payload', f.payload, 'updated_at', f.updated_at,
                                                       'updated_by_name', (select full_name from profiles where user_id = f.updated_by))
                                    order by array_position(array['maintenance', 'rides', 'rentals', 'parcels'], f.key))
                     from app_flags f), '[]');
end $$;

create or replace function admin_set_flag(p_key text, p_enabled boolean, p_payload jsonb default null, p_reason text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_before app_flags; v_payload jsonb;
begin
  if p_enabled is null then raise exception 'enabled is required' using errcode = '22023'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'a reason is required' using errcode = '22023'; end if;
  select * into v_before from app_flags where key = p_key for update;
  if v_before.key is null then raise exception 'unknown flag' using errcode = '22023'; end if;
  if p_key = 'maintenance' then
    v_payload := jsonb_build_object('message_fr', left(trim(coalesce(p_payload ->> 'message_fr', v_before.payload ->> 'message_fr', '')), 280),
                                    'message_en', left(trim(coalesce(p_payload ->> 'message_en', v_before.payload ->> 'message_en', '')), 280));
    if p_enabled and (v_payload ->> 'message_fr') = '' then
      raise exception 'the banner needs a French message' using errcode = '22023', hint = 'message';
    end if;
  else
    v_payload := '{}';
  end if;
  update app_flags set enabled = p_enabled, payload = v_payload, updated_by = v_me, updated_at = now() where key = p_key;
  perform audit_change('flag', 'app_flags', null, to_jsonb(v_before),
                       jsonb_build_object('key', p_key, 'enabled', p_enabled, 'payload', v_payload), jsonb_build_object('reason', p_reason));
  return true;
end $$;

-- A paused service refuses new requests here, whatever the app shows.
create or replace function service_paused_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_key text := case tg_table_name when 'bookings' then 'rides' when 'rental_requests' then 'rentals' when 'parcels' then 'parcels' end;
begin
  if not flag_on(v_key) then
    raise exception 'this service is paused for now, please try again later' using errcode = 'P0001', hint = 'service_paused';
  end if;
  return new;
end $$;
revoke all on function service_paused_guard() from public, anon, authenticated;
drop trigger if exists service_paused on bookings;
create trigger service_paused before insert on bookings for each row execute function service_paused_guard();
drop trigger if exists service_paused on rental_requests;
create trigger service_paused before insert on rental_requests for each row execute function service_paused_guard();
drop trigger if exists service_paused on parcels;
create trigger service_paused before insert on parcels for each row execute function service_paused_guard();

-- ---------------------------------------------------------------- 4. retention of ID documents
alter table provider_documents add column if not exists purged_at timestamptz;

insert into private.app_secrets (name, value)
values ('doc_retention', extensions.gen_random_bytes(32))
on conflict (name) do nothing;

create or replace function private.doc_retention_token_ok(p_token text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_token ~ '^[0-9a-f]{64}$'
                  and decode(p_token, 'hex') = (select value from private.app_secrets where name = 'doc_retention'), false);
$$;
revoke all on function private.doc_retention_token_ok(text) from public, anon, authenticated;

-- The rule, in one place: rejected more than 180 days ago, or the account was deleted more than
-- 30 days ago. Pending, approved, suspended and "changes requested" files are kept.
create or replace function private.doc_retention_candidates(p_limit integer) returns table (doc_id uuid, path text, reason text)
language sql stable security definer set search_path = public as $$
  select d.id, d.storage_path,
         case when p.owner_user_id is null then 'account_deleted' else 'rejected' end
    from provider_documents d join providers p on p.id = d.provider_id
   where d.purged_at is null and d.storage_path is not null and d.storage_path !~ '^data:'
     and ((p.verification_status = 'rejected' and coalesce(p.reviewed_at, p.updated_at, p.created_at) < now() - interval '180 days')
          or (p.owner_user_id is null and coalesce(p.updated_at, p.created_at) < now() - interval '30 days'))
   order by d.id
   limit least(greatest(coalesce(p_limit, 200), 1), 500);
$$;
revoke all on function private.doc_retention_candidates(integer) from public, anon, authenticated;

-- Called by the doc-retention function (service key + the retention token).
create or replace function doc_retention_due(p_token text, p_limit integer default 200) returns table (doc_id uuid, path text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not private.doc_retention_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  return query select c.doc_id, c.path from private.doc_retention_candidates(p_limit) c;
end $$;

create or replace function doc_retention_done(p_token text, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer := 0; r record;
begin
  if not private.doc_retention_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  for r in select c.doc_id, c.reason, d.provider_id, d.doc_type
             from private.doc_retention_candidates(500) c join provider_documents d on d.id = c.doc_id
            where c.doc_id = any (coalesce(p_ids, '{}')) loop
    update provider_documents set purged_at = now(), storage_path = null where id = r.doc_id;
    insert into audit_log (actor, actor_role, action, entity, entity_id, diff)
    values (null, 'system', 'doc_purged', 'provider', r.provider_id,
            jsonb_build_object('document', r.doc_id, 'doc_type', r.doc_type, 'rule', r.reason));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function doc_retention_due(text, integer), doc_retention_done(text, uuid[]) from public, anon, authenticated;
grant execute on function doc_retention_due(text, integer), doc_retention_done(text, uuid[]) to service_role;

-- Nightly: ask the doc-retention function to run (its address is next to push-dispatch's).
create or replace function private.doc_retention_kick() returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_token text;
begin
  if not exists (select 1 from private.doc_retention_candidates(1)) then return; end if;
  select regexp_replace(decrypted_secret, '/push-dispatch/?$', '/doc-retention') into v_url
    from vault.decrypted_secrets where name = 'push_dispatch_url';
  if v_url is null or v_url !~ '/doc-retention$' then
    raise warning 'doc_retention_kick: no function address';
    return;
  end if;
  select encode(value, 'hex') into v_token from private.app_secrets where name = 'doc_retention';
  perform net.http_post(url := v_url, body := '{}'::jsonb,
                        headers := jsonb_build_object('Content-Type', 'application/json', 'x-retention-token', v_token),
                        timeout_milliseconds := 20000);
exception when others then
  raise warning 'doc_retention_kick: %', sqlerrm;
end $$;
revoke all on function private.doc_retention_kick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('gobert-doc-retention', '40 2 * * *', 'select private.doc_retention_kick()');
  end if;
end $$;

-- What the rule will delete next, for the console (super admin).
create or replace function admin_retention() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object(
    'rule', jsonb_build_object('rejected_days', 180, 'account_deleted_days', 30),
    'due', (select count(*) from private.doc_retention_candidates(500)),
    'purged_30d', (select count(*) from audit_log where action = 'doc_purged' and created_at > now() - interval '30 days'),
    'kept', (select count(*) from provider_documents where purged_at is null and storage_path is not null));
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function admin_live(), admin_pricing(), admin_schedule_pricing(text, integer, integer, integer, integer, numeric, timestamptz, text),
  admin_undo_pricing(uuid, text), admin_flags(), admin_set_flag(text, boolean, jsonb, text), admin_retention() from public, anon;
grant execute on function admin_live(), admin_pricing(), admin_schedule_pricing(text, integer, integer, integer, integer, numeric, timestamptz, text),
  admin_undo_pricing(uuid, text), admin_flags(), admin_set_flag(text, boolean, jsonb, text), admin_retention() to authenticated;
