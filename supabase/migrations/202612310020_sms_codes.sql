-- Phase 5 (sign-in codes). Supabase Auth only limits code guesses per internet address, so a
-- crowd of machines could keep guessing a 6-digit SMS code. From now on:
--   * Supabase's own code (10 digits) is never sent to anyone. The "Send SMS" hook stores it
--     encrypted here and texts the person a separate 6-digit code instead.
--   * The phone-verify function accepts that 6-digit code at most 5 times, then the code is dead.
--     Only on a match does it hand Supabase's code to Supabase Auth to open the session.
--   * The hook also refuses replays, numbers outside the countries we serve, more than
--     5 codes an hour or 10 a day per number, and more than 200 texts a day in total; reaching
--     the daily budget alerts the admins once.
-- Everything lives in the private schema and is reached only through service-role functions.
-- Additive only. Undo: drop the functions and the private.sms_* tables (no other object uses them).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.sms_codes (
  id bigint generated always as identity primary key,
  phone text not null check (phone ~ '^[0-9]{8,15}$'),
  code_hmac text not null,
  otp_enc text not null,
  attempts int not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  locked_at timestamptz
);
create index if not exists sms_codes_phone_idx on private.sms_codes (phone, created_at desc);

create table if not exists private.sms_hook_ids (
  id text primary key,
  seen_at timestamptz not null default now()
);

create table if not exists private.sms_verify_ips (
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists sms_verify_ips_idx on private.sms_verify_ips (ip, at);

create table if not exists private.sms_daily (
  day date primary key,
  sent int not null default 0,
  refused int not null default 0,
  alerted_at timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['sms_codes', 'sms_hook_ids', 'sms_verify_ips', 'sms_daily'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('revoke all on private.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- Settings in one place (also read by the tests).
create or replace function sms_settings() returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'countries', jsonb_build_array('237', '236', '235', '241', '234'),  -- CM, CF, TD, GA, NG
    'per_hour', 5, 'per_day', 10, 'daily_budget', 200,
    'ttl_seconds', 300, 'max_attempts', 5, 'ip_attempts_10min', 30);
$$;

-- Called by the Send SMS hook before it texts anything. Returns 'ok' or the reason for refusing.
create or replace function sms_issue(p_hook_id text, p_phone text, p_code_hmac text, p_otp_enc text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  s jsonb := sms_settings();
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_day date := (now() at time zone 'Africa/Douala')::date;
  v_sent int;
  n int;
begin
  if coalesce(p_hook_id, '') = '' or coalesce(p_code_hmac, '') = '' or coalesce(p_otp_enc, '') = '' then
    return 'bad_request';
  end if;
  -- Replays: every hook call has a unique id; the signature check already refuses anything older than 5 minutes.
  insert into private.sms_hook_ids (id) values (p_hook_id) on conflict do nothing;
  if not found then return 'replay'; end if;
  delete from private.sms_hook_ids where seen_at < now() - interval '1 day';

  if v_phone !~ '^[0-9]{8,15}$' then return 'bad_phone'; end if;
  if not exists (select 1 from jsonb_array_elements_text(s -> 'countries') c where v_phone like c || '%') then
    insert into private.sms_daily as d (day, refused) values (v_day, 1) on conflict (day) do update set refused = d.refused + 1;
    return 'country';
  end if;

  -- One number at a time, so two parallel requests cannot both slip under the limits.
  perform pg_advisory_xact_lock(hashtext('sms:' || v_phone));
  select count(*) into n from private.sms_codes where phone = v_phone and created_at > now() - interval '1 hour';
  if n >= (s ->> 'per_hour')::int then return 'phone_limit'; end if;
  select count(*) into n from private.sms_codes where phone = v_phone and created_at > now() - interval '1 day';
  if n >= (s ->> 'per_day')::int then return 'phone_limit'; end if;

  insert into private.sms_daily as d (day, sent) values (v_day, 1)
  on conflict (day) do update set sent = d.sent + 1
  returning sent into v_sent;
  if v_sent > (s ->> 'daily_budget')::int then
    update private.sms_daily set sent = sent - 1, refused = refused + 1 where day = v_day;
    -- Alert the admins once a day.
    update private.sms_daily set alerted_at = now() where day = v_day and alerted_at is null;
    if found then
      perform notify_user(p.user_id, 'sms_budget', jsonb_build_object('limit', (s ->> 'daily_budget')))
         from profiles p where p.role = 'admin' and not p.is_blocked;
      insert into audit_log (actor, action, entity, diff)
      values (null, 'sms_budget_reached', 'sms', jsonb_build_object('day', v_day, 'limit', s -> 'daily_budget'));
    end if;
    return 'budget';
  end if;

  -- A new code replaces any earlier one for this number.
  update private.sms_codes set used_at = now() where phone = v_phone and used_at is null and locked_at is null;
  insert into private.sms_codes (phone, code_hmac, otp_enc, expires_at)
  values (v_phone, p_code_hmac, p_otp_enc, now() + make_interval(secs => (s ->> 'ttl_seconds')::int));
  delete from private.sms_codes where created_at < now() - interval '2 days';
  return 'ok';
end $$;

-- Called by phone-verify for each try. On a match returns the stored (encrypted) Supabase code.
-- Answers: {ok:true, otp_enc} | {ok:false, reason: 'invalid' | 'locked' | 'rate'}.
-- 'invalid' is the same whether the number exists, has no code, or the code is wrong.
create or replace function sms_attempt(p_phone text, p_code_hmac text, p_ip text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  s jsonb := sms_settings();
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_ip text := left(coalesce(nullif(p_ip, ''), 'unknown'), 64);
  c private.sms_codes;
  n int;
begin
  select count(*) into n from private.sms_verify_ips where ip = v_ip and at > now() - interval '10 minutes';
  if n >= (s ->> 'ip_attempts_10min')::int then return jsonb_build_object('ok', false, 'reason', 'rate'); end if;
  insert into private.sms_verify_ips (ip) values (v_ip);
  if n = 0 then delete from private.sms_verify_ips where at < now() - interval '1 day'; end if;

  -- Row lock: parallel tries on the same code are counted one after the other.
  select * into c from private.sms_codes
   where phone = v_phone and used_at is null and locked_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;

  if c.code_hmac = coalesce(p_code_hmac, '') then
    update private.sms_codes set used_at = now(), attempts = attempts + 1 where id = c.id;
    return jsonb_build_object('ok', true, 'otp_enc', c.otp_enc);
  end if;
  if c.attempts + 1 >= (s ->> 'max_attempts')::int then
    update private.sms_codes set attempts = attempts + 1, locked_at = now() where id = c.id;
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  update private.sms_codes set attempts = attempts + 1 where id = c.id;
  return jsonb_build_object('ok', false, 'reason', 'invalid');
end $$;

-- Today's numbers, for the admins (no phone numbers, no codes).
create or replace function admin_sms_today() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d private.sms_daily;
begin
  if not is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into d from private.sms_daily where day = (now() at time zone 'Africa/Douala')::date;
  return jsonb_build_object('sent', coalesce(d.sent, 0), 'refused', coalesce(d.refused, 0),
                            'budget', (sms_settings() ->> 'daily_budget')::int, 'alerted', d.alerted_at is not null);
end $$;

revoke execute on function sms_issue(text, text, text, text), sms_attempt(text, text, text), sms_settings(), admin_sms_today()
  from public, anon, authenticated;
grant execute on function sms_issue(text, text, text, text), sms_attempt(text, text, text) to service_role;
grant execute on function admin_sms_today() to authenticated;
