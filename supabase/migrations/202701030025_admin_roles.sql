-- Phase 8 (1/2): the admin section as a target.
--
--  1. Admin roles: support, verifier, finance, super_admin (table admin_roles, one row per admin
--     account with profiles.role = 'admin'). The existing admins become super_admin. Every admin function names the roles allowed to call it in ONE
--     table (private.admin_permissions); require_admin() looks up its caller there, and a function
--     missing from the table is for super_admin only (closed by default).
--  2. Sessions: an admin session counts only for 12 hours after the last authenticator code, and
--     sensitive actions need a code from the last 10 minutes (error hint reauth_required).
--  3. The e-mail reset of two-factor is removed (anyone with the admin mailbox could pass 2FA).
--     Admins may register a second authenticator; a super admin can reset another admin.
--  4. Audit log: append-only for everyone (triggers + privileges), with the caller role, the
--     internet address, and before / after values for admin changes to sensitive tables.
--  5. ID documents: admins no longer read the private bucket. A document is opened only through
--     admin_open_document (verifier role, the document must belong to the applicant folder,
--     60 per hour, every view logged); the admin-document function serves a watermarked copy.
--  6. Mistakes: no admin changes their own role, the last super admin cannot be removed or
--     blocked, provider decisions follow the verification states, finance corrections above
--     the approval threshold (50,000 XAF) and visibility changes on more than 20 profiles need
--     a second admin.
--  7. Admins join by invitation only (admin_invite, accepted by the invited e-mail address).
--  8. AI settings change only through a function (validated and audited).

-- ---------------------------------------------------------------- 1. roles
create table if not exists admin_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('support', 'verifier', 'finance', 'super_admin')),
  granted_by uuid,
  granted_at timestamptz not null default now()
);
alter table admin_roles enable row level security;
revoke all on admin_roles from public, anon, authenticated;
insert into admin_roles (user_id, role)
select user_id, 'super_admin' from profiles where role = 'admin' and user_id is not null
on conflict (user_id) do nothing;

-- Time of the last authenticator code in this session (from the signed token).
create or replace function admin_mfa_at() returns timestamptz
language sql stable set search_path = public as $$
  select to_timestamp(max((e ->> 'timestamp')::bigint))
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
   where e ->> 'method' = 'totp' and e ->> 'timestamp' ~ '^[0-9]{1,12}$';
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and coalesce(admin_mfa_at() > now() - interval '12 hours', false)
     and exists (select 1 from profiles p join admin_roles r on r.user_id = p.user_id
                  where p.user_id = auth.uid() and p.role = 'admin' and not p.is_blocked);
$$;

create or replace function my_admin_role() returns text
language sql stable security definer set search_path = public as $$
  select role from admin_roles where user_id = auth.uid() and is_admin();
$$;

create or replace function has_admin_role(variadic p_roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r = 'super_admin' or r = any (p_roles) from my_admin_role() r), false);
$$;

create table if not exists private.admin_permissions (
  fn text primary key,
  roles text[] not null default '{}',
  reauth boolean not null default false
);
revoke all on private.admin_permissions from public, anon, authenticated;

-- super_admin may call everything; roles lists the others. reauth: code from the last 10 minutes.
insert into private.admin_permissions (fn, roles, reauth) values
  ('admin_overview',        '{support,verifier,finance}', false),
  ('admin_counts',          '{support,verifier,finance}', false),
  ('admin_stats',           '{support,verifier,finance}', false),
  ('admin_cities',          '{support,verifier,finance}', false),
  ('admin_fare_preview',    '{support,verifier,finance}', false),
  ('admin_activity',        '{support,verifier,finance}', false),
  ('admin_approvals',       '{support,verifier,finance}', false),
  ('admin_users',           '{support,verifier}', false),
  ('admin_queue',           '{support,verifier}', false),
  ('admin_provider_detail', '{support,verifier}', false),
  ('admin_fraud_flags',     '{support,verifier}', false),
  ('admin_review_flag',     '{support,verifier}', false),
  ('admin_reviews',         '{support}', false),
  ('admin_hide_review',     '{support}', false),
  ('admin_cancel_trip',     '{support}', false),
  ('admin_block_user',      '{support}', true),
  ('admin_decide',          '{verifier}', true),
  ('admin_create_provider', '{verifier}', true),
  ('admin_update_provider', '{verifier}', false),
  ('admin_set_media',       '{verifier}', false),
  ('admin_review_media',    '{verifier}', false),
  ('admin_set_visibility',  '{verifier}', false),
  ('admin_open_document',   '{verifier}', false),
  ('admin_finance',         '{finance}', false),
  ('finance_adjust',        '{finance}', true),
  ('admin_decide_approval', '{verifier,finance}', true),
  ('admin_set_pricing',     '{}', true),
  ('admin_save_city',       '{}', true),
  ('admin_set_finance',     '{}', true),
  ('admin_audit_log',       '{}', false),
  ('admin_list_admins',     '{}', false),
  ('admin_set_admin_role',  '{}', true),
  ('admin_reset_mfa_for',   '{}', true),
  ('admin_invite',          '{}', true),
  ('admin_revoke_invite',   '{}', false),
  ('admin_ai_settings',     '{}', false),
  ('admin_set_ai',          '{}', true)
on conflict (fn) do update set roles = excluded.roles, reauth = excluded.reauth;

-- Called at the top of every admin function. The caller is read from the call stack, so the
-- rule for each function lives in private.admin_permissions and cannot be passed in.
create or replace function require_admin() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare
  v_ctx text; v_fn text; v_roles text[]; v_reauth boolean; v_role text;
begin
  if not is_admin() then
    raise exception 'admin with a two-factor session from the last 12 hours required' using errcode = '42501', hint = 'admin_session';
  end if;
  get diagnostics v_ctx = pg_context;
  -- first line = this function; the caller is the next "function" line (PERFORM adds a
  -- "SQL statement" line in between)
  v_fn := (regexp_match(v_ctx, '\n(?:PL/pgSQL|SQL) function "?(?:public\.)?([a-z0-9_]+)'))[1];
  select roles, reauth into v_roles, v_reauth from private.admin_permissions where fn = v_fn;
  select role into v_role from admin_roles where user_id = auth.uid();
  if v_role <> 'super_admin' and (v_roles is null or not v_role = any (v_roles)) then
    raise exception 'your admin role cannot do this' using errcode = '42501', hint = 'admin_role';
  end if;
  if coalesce(v_reauth, true) and admin_mfa_at() < now() - interval '10 minutes' then
    raise exception 'confirm with a new authenticator code' using errcode = '42501', hint = 'reauth_required';
  end if;
  return auth.uid();
end $$;

-- What the admin console needs to know about the current session (never raises).
create or replace function admin_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'admin', is_admin(),
    'role', (select r.role from admin_roles r join profiles p on p.user_id = r.user_id
              where r.user_id = auth.uid() and p.role = 'admin' and not p.is_blocked),
    'name', (select full_name from profiles where user_id = auth.uid()),
    'aal', auth.jwt() ->> 'aal',
    'mfa_at', admin_mfa_at(),
    'session_ends_at', admin_mfa_at() + interval '12 hours',
    'reauth_until', admin_mfa_at() + interval '10 minutes');
$$;

-- ---------------------------------------------------------------- 2. audit log
alter table audit_log add column if not exists actor_role text;
alter table audit_log add column if not exists ip text;
alter table audit_log add column if not exists before jsonb;
alter table audit_log add column if not exists after jsonb;
create index if not exists audit_log_action_idx on audit_log (action, created_at desc);

-- Only headers the hosting platform sets (same rule as api_throttle).
create or replace function request_ip() returns text
language plpgsql stable set search_path = public as $$
declare v_hdr json;
begin
  begin
    v_hdr := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    return null;
  end;
  return left(coalesce(nullif(v_hdr ->> 'cf-connecting-ip', ''), nullif(v_hdr ->> 'x-real-ip', '')), 64);
end $$;

create or replace function audit(p_action text, p_entity text, p_entity_id uuid, p_diff jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into audit_log (actor, actor_role, action, entity, entity_id, diff, ip)
  values (auth.uid(), (select role from admin_roles where user_id = auth.uid()), p_action, p_entity, p_entity_id, coalesce(p_diff, '{}'), request_ip());
$$;

create or replace function audit_change(p_action text, p_entity text, p_entity_id uuid, p_before jsonb, p_after jsonb, p_diff jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into audit_log (actor, actor_role, action, entity, entity_id, diff, before, after, ip)
  values (auth.uid(), (select role from admin_roles where user_id = auth.uid()), p_action, p_entity, p_entity_id,
          coalesce(p_diff, '{}'), p_before, p_after, request_ip());
$$;

create or replace function audit_log_locked() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'the audit log cannot be changed or deleted' using errcode = '42501';
end $$;

drop trigger if exists audit_log_no_change on audit_log;
create trigger audit_log_no_change before update or delete on audit_log for each row execute function audit_log_locked();
drop trigger if exists audit_log_no_truncate on audit_log;
create trigger audit_log_no_truncate before truncate on audit_log for each statement execute function audit_log_locked();
revoke insert, update, delete, truncate on audit_log from public, anon, authenticated, service_role;

drop policy if exists "audit admin read" on audit_log;
create policy "audit admin read" on audit_log for select using ((select has_admin_role('super_admin')));

-- Before / after of every change an admin session makes to a sensitive table. Arguments name the
-- columns to keep; none = the whole row.
create or replace function audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb; v_key text; v_role text;
begin
  if auth.uid() is null then return null; end if;
  select role into v_role from admin_roles where user_id = auth.uid();
  if v_role is null then return null; end if;
  v_old := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  if tg_nargs > 0 then
    v_old := (select jsonb_object_agg(a, v_old -> a) from unnest(tg_argv) a where v_old is not null);
    v_new := (select jsonb_object_agg(a, v_new -> a) from unnest(tg_argv) a where v_new is not null);
  end if;
  if v_old is not distinct from v_new then return null; end if;
  v_key := coalesce(to_jsonb(coalesce(new, old)) ->> 'id', to_jsonb(coalesce(new, old)) ->> 'user_id');
  insert into audit_log (actor, actor_role, action, entity, entity_id, diff, before, after, ip)
  values (auth.uid(), v_role, 'row_' || lower(tg_op), tg_table_name,
          case when v_key ~ '^[0-9a-f-]{36}$' then v_key::uuid end,
          case when v_key is not null and v_key !~ '^[0-9a-f-]{36}$' then jsonb_build_object('key', v_key) else '{}' end,
          v_old, v_new, request_ip());
  return null;
end $$;

drop trigger if exists audit_providers on providers;
create trigger audit_providers after update of verification_status, review_note, is_visible, display_name, phone, whatsapp on providers
  for each row execute function audit_row('verification_status', 'review_note', 'is_visible', 'display_name', 'phone', 'whatsapp');
drop trigger if exists audit_profiles on profiles;
create trigger audit_profiles after update of role, is_blocked on profiles
  for each row execute function audit_row('role', 'is_blocked');
drop trigger if exists audit_admin_roles on admin_roles;
create trigger audit_admin_roles after insert or update or delete on admin_roles for each row execute function audit_row('user_id', 'role');
drop trigger if exists audit_pricing on pricing_rules;
create trigger audit_pricing after insert or update or delete on pricing_rules for each row execute function audit_row();
drop trigger if exists audit_cities on cities;
create trigger audit_cities after insert or update or delete on cities
  for each row execute function audit_row('name', 'region', 'lat', 'lng', 'radius_km', 'tier', 'is_active');
drop trigger if exists audit_finance_settings on finance_settings;
create trigger audit_finance_settings after update on finance_settings for each row execute function audit_row();
drop trigger if exists audit_ai_settings on ai_settings;
create trigger audit_ai_settings after insert or update or delete on ai_settings for each row execute function audit_row();

drop function if exists admin_audit_log();
create or replace function admin_audit_log(p_limit integer default 200, p_before timestamptz default null, p_action text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
            'id', a.id, 'actor', a.actor, 'actor_name', (select full_name from profiles where user_id = a.actor), 'actor_role', a.actor_role,
            'action', a.action, 'entity', a.entity, 'entity_id', a.entity_id, 'reason', a.diff ->> 'reason', 'diff', a.diff,
            'before', a.before, 'after', a.after, 'ip', a.ip, 'at', a.created_at) order by a.created_at desc)
     from (select * from audit_log
            where (p_before is null or created_at < p_before) and (p_action is null or action like p_action || '%')
            order by created_at desc limit least(greatest(coalesce(p_limit, 200), 1), 1000)) a), '[]');
end $$;

-- ---------------------------------------------------------------- 3. two-factor recovery
-- The e-mail code reset is gone (P1-2). Recovery: a second authenticator, or another super admin.
drop function if exists admin_reset_own_mfa();

create or replace function admin_reset_mfa_for(p_user uuid, p_reason text) returns integer
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); n int;
begin
  if p_user = v_me then raise exception 'ask another super admin to reset your authenticator' using errcode = '42501', hint = 'self'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'a reason is required' using errcode = '22023'; end if;
  if not exists (select 1 from profiles where user_id = p_user and role = 'admin') then raise exception 'not an admin' using errcode = '22023'; end if;
  delete from auth.mfa_factors where user_id = p_user;
  get diagnostics n = row_count;
  delete from auth.sessions where user_id = p_user;
  perform audit('admin_mfa_reset', 'user', p_user, jsonb_build_object('factors_removed', n, 'reason', trim(p_reason)));
  return n;
end $$;

-- ---------------------------------------------------------------- 4. admin accounts
-- Role changes only through the functions below (flag set for the transaction), never by an
-- account on itself, and the last active super admin always stays.
create or replace function other_super_admins(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from admin_roles r join profiles p on p.user_id = r.user_id
                  where r.role = 'super_admin' and p.role = 'admin' and not p.is_blocked and r.user_id <> p_user);
$$;

create or replace function guard_admin_profile() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_changing boolean := coalesce(current_setting('gobert.admin_change', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.role = 'admin' and auth.uid() is not null and not v_changing then
      raise exception 'admin roles are given by invitation only' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.role is distinct from old.role and 'admin' in (new.role::text, old.role::text)
     and auth.uid() is not null and not v_changing then
    raise exception 'admin roles change only through the admin console' using errcode = '42501';
  end if;
  if old.role = 'admin' and not old.is_blocked
     and exists (select 1 from admin_roles where user_id = old.user_id and role = 'super_admin')
     and (tg_op = 'DELETE' or new.role <> 'admin' or new.is_blocked)
     and not other_super_admins(old.user_id) then
    raise exception 'the last super admin cannot be removed or blocked' using errcode = '42501', hint = 'last_super_admin';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create or replace function guard_admin_roles() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(current_setting('gobert.admin_change', true), '') <> 'on' then
    raise exception 'admin roles change only through the admin console' using errcode = '42501';
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'super_admin'
     and (tg_op = 'DELETE' or new.role <> 'super_admin' or new.user_id <> old.user_id)
     and exists (select 1 from profiles where user_id = old.user_id and role = 'admin' and not is_blocked)
     and not other_super_admins(old.user_id) then
    raise exception 'the last super admin cannot be removed or blocked' using errcode = '42501', hint = 'last_super_admin';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists guard_admin_profile on profiles;
create trigger guard_admin_profile before insert or update of role, is_blocked or delete on profiles
  for each row execute function guard_admin_profile();
drop trigger if exists guard_admin_roles on admin_roles;
create trigger guard_admin_roles before insert or update or delete on admin_roles
  for each row execute function guard_admin_roles();

create table if not exists admin_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  admin_role text not null check (admin_role in ('support', 'verifier', 'finance', 'super_admin')),
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '72 hours',
  used_at timestamptz,
  used_by uuid,
  revoked_at timestamptz
);
create unique index if not exists admin_invites_open on admin_invites (lower(email)) where used_at is null and revoked_at is null;
alter table admin_invites enable row level security;
revoke all on admin_invites from public, anon, authenticated;

create or replace function admin_invite(p_email text, p_role text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_email text := lower(trim(coalesce(p_email, ''))); v_id uuid;
begin
  if p_role not in ('support', 'verifier', 'finance', 'super_admin') then raise exception 'invalid role' using errcode = '22023'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid e-mail address' using errcode = '22023'; end if;
  if exists (select 1 from auth.users u join profiles p on p.user_id = u.id where lower(u.email) = v_email and p.role = 'admin') then
    raise exception 'this address already belongs to an admin' using errcode = '22023';
  end if;
  update admin_invites set revoked_at = now() where lower(email) = v_email and used_at is null and revoked_at is null;
  insert into admin_invites (email, admin_role, invited_by) values (v_email, p_role, v_me) returning id into v_id;
  perform audit('admin_invite', 'admin_invite', v_id, jsonb_build_object('role', p_role, 'email', v_email));
  return v_id;
end $$;

create or replace function admin_revoke_invite(p_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  update admin_invites set revoked_at = now() where id = p_id and used_at is null and revoked_at is null;
  if not found then return false; end if;
  perform audit('admin_invite_revoked', 'admin_invite', p_id, '{}');
  return true;
end $$;

-- Called by the invited person after signing in with the invited, confirmed e-mail address.
create or replace function admin_accept_invite() returns boolean
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_email text; v_ok boolean; v_inv admin_invites; v_role user_role;
begin
  if v_uid is null then return false; end if;
  select lower(email), email_confirmed_at is not null and not coalesce(is_anonymous, false) into v_email, v_ok from auth.users where id = v_uid;
  if v_email is null or not v_ok then return false; end if;
  select * into v_inv from admin_invites
   where lower(email) = v_email and used_at is null and revoked_at is null and expires_at > now() for update;
  if not found then return false; end if;
  select role into v_role from profiles where user_id = v_uid;
  if v_role = 'provider' then raise exception 'use an e-mail address that has no rider or business account' using errcode = '22023'; end if;
  perform set_config('gobert.admin_change', 'on', true);
  insert into profiles (user_id, role, full_name, email, language)
  values (v_uid, 'admin', split_part(v_email, '@', 1), v_email, 'fr')
  on conflict (user_id) do update set role = 'admin', updated_at = now();
  insert into admin_roles (user_id, role, granted_by) values (v_uid, v_inv.admin_role, v_inv.invited_by)
  on conflict (user_id) do update set role = excluded.role, granted_by = excluded.granted_by, granted_at = now();
  perform set_config('gobert.admin_change', 'off', true);
  update admin_invites set used_at = now(), used_by = v_uid where id = v_inv.id;
  perform audit('admin_invite_accepted', 'user', v_uid, jsonb_build_object('role', v_inv.admin_role, 'invite', v_inv.id));
  return true;
end $$;

create or replace function admin_set_admin_role(p_user uuid, p_role text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_old text;
begin
  if p_user = v_me then raise exception 'you cannot change your own admin role' using errcode = '42501', hint = 'self'; end if;
  if p_role is not null and p_role not in ('support', 'verifier', 'finance', 'super_admin') then raise exception 'invalid role' using errcode = '22023'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'a reason is required' using errcode = '22023'; end if;
  select r.role into v_old from admin_roles r join profiles p on p.user_id = r.user_id
   where r.user_id = p_user and p.role = 'admin' for update of r;
  if not found then raise exception 'not an admin (invite new admins)' using errcode = '22023'; end if;
  if v_old is not distinct from p_role then return false; end if;
  perform set_config('gobert.admin_change', 'on', true);
  if p_role is null then
    delete from admin_roles where user_id = p_user;
    update profiles set role = 'passenger', updated_at = now() where user_id = p_user;
  else
    update admin_roles set role = p_role, granted_by = v_me, granted_at = now() where user_id = p_user;
  end if;
  perform set_config('gobert.admin_change', 'off', true);
  delete from auth.sessions where user_id = p_user;
  perform audit_change(case when p_role is null then 'admin_removed' else 'admin_role' end, 'user', p_user,
                       jsonb_build_object('admin_role', v_old), jsonb_build_object('admin_role', p_role),
                       jsonb_build_object('reason', trim(p_reason)));
  return true;
end $$;

create or replace function admin_list_admins() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return jsonb_build_object(
    'admins', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', p.user_id, 'name', p.full_name, 'email', u.email, 'admin_role', r.role, 'is_blocked', p.is_blocked,
        'authenticators', (select count(*) from auth.mfa_factors f where f.user_id = p.user_id and f.status = 'verified'),
        'last_sign_in_at', u.last_sign_in_at, 'is_me', p.user_id = auth.uid()) order by p.created_at)
      from profiles p join auth.users u on u.id = p.user_id left join admin_roles r on r.user_id = p.user_id
     where p.role = 'admin'), '[]'),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'admin_role', i.admin_role,
        'created_at', i.created_at, 'expires_at', i.expires_at) order by i.created_at desc)
      from admin_invites i where i.used_at is null and i.revoked_at is null and i.expires_at > now()), '[]'));
end $$;

create or replace function admin_block_user(p_user uuid, p_blocked boolean, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_role user_role;
begin
  perform require_admin();
  if p_user = auth.uid() then raise exception 'you cannot block yourself' using errcode = '42501', hint = 'self'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'a reason is required' using errcode = '22023'; end if;
  select role into v_role from profiles where user_id = p_user;
  if v_role is null then return false; end if;
  if v_role = 'admin' and not has_admin_role('super_admin') then
    raise exception 'only a super admin can block an admin' using errcode = '42501', hint = 'admin_role';
  end if;
  update profiles set is_blocked = p_blocked, updated_at = now() where user_id = p_user and is_blocked is distinct from p_blocked;
  if not found then return false; end if;
  if p_blocked then
    update providers set is_online = false where owner_user_id = p_user;
    perform release_provider_work(id) from providers where owner_user_id = p_user;
    if v_role = 'admin' then delete from auth.sessions where user_id = p_user; end if;
  end if;
  perform audit(case when p_blocked then 'block' else 'unblock' end, 'user', p_user, jsonb_build_object('reason', trim(p_reason)));
  return true;
end $$;

-- ---------------------------------------------------------------- 5. ID documents
-- Admins no longer read the private bucket directly (no signed links to copy or keep).
drop policy if exists "provider docs owner read" on storage.objects;
create policy "provider docs owner read" on storage.objects for select to authenticated
  using (bucket_id = 'provider-docs' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Checks and logs one view; the admin-document function then serves a watermarked copy.
create or replace function admin_open_document(p_provider uuid, p_doc uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_path text; v_type text; v_owner uuid; v_name text;
begin
  select d.storage_path, d.doc_type, p.owner_user_id into v_path, v_type, v_owner
    from provider_documents d join providers p on p.id = d.provider_id
   where d.id = p_doc and d.provider_id = p_provider;
  if v_path is null then raise exception 'document not found' using errcode = '22023'; end if;
  -- only files the applicant uploaded into their own folder (P1-11)
  if v_owner is null or v_path !~ ('^' || v_owner::text || '/[A-Za-z0-9_.-]{1,120}$') then
    raise exception 'this document is not in the applicant folder' using errcode = '42501', hint = 'doc_path';
  end if;
  perform rate_hit('admin-doc', v_me, 60, interval '1 hour');
  select full_name into v_name from profiles where user_id = v_me;
  perform audit('doc_view', 'provider', p_provider, jsonb_build_object('document', p_doc, 'doc_type', v_type));
  return jsonb_build_object('path', v_path, 'doc_type', v_type,
    'watermark', coalesce(v_name, 'admin') || ' · ' || to_char(now() at time zone 'Africa/Douala', 'YYYY-MM-DD HH24:MI') || ' · GoBert');
end $$;

-- ---------------------------------------------------------------- 6. decisions follow the states (P1-10)
create or replace function admin_decide(p_id uuid, p_decision text, p_reason text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare p providers; v_status verification_status; v_from verification_status;
begin
  perform require_admin();
  if p_decision not in ('approve', 'reject', 'request_changes', 'suspend') then raise exception 'invalid decision'; end if;
  if p_decision <> 'approve' and coalesce(trim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  select verification_status into v_from from providers where id = p_id for update;
  if not found then return false; end if;
  if not (p_decision = 'approve' and v_from in ('pending', 'suspended')
       or p_decision = 'reject' and v_from in ('pending', 'changes_requested', 'suspended')
       or p_decision = 'request_changes' and v_from = 'pending'
       or p_decision = 'suspend' and v_from = 'approved') then
    raise exception 'this decision is not possible for a profile that is %', v_from using errcode = '22023', hint = 'bad_transition';
  end if;
  v_status := case p_decision when 'approve' then 'approved' when 'reject' then 'rejected'
                              when 'request_changes' then 'changes_requested' else 'suspended' end;
  update providers set verification_status = v_status, review_note = case when p_decision = 'approve' then null else trim(p_reason) end,
         reviewed_at = now(), reviewed_by = auth.uid(),
         is_online = case when p_decision = 'approve' then is_online else false end, updated_at = now()
   where id = p_id returning * into p;
  if p_decision = 'request_changes' then update provider_applications set status = 'draft' where provider_id = p_id; end if;
  if p_decision <> 'approve' then perform release_provider_work(p_id); end if;
  perform audit(p_decision, 'provider', p_id, jsonb_build_object('reason', p_reason, 'from', v_from));
  perform notify_user(p.owner_user_id, case p_decision when 'approve' then 'provider_approved' when 'reject' then 'provider_rejected'
                                                         when 'request_changes' then 'provider_changes_requested' else 'provider_suspended' end,
                      jsonb_build_object('reason', coalesce(p_reason, '')));
  return true;
end $$;

-- ---------------------------------------------------------------- 7. second admin for large actions
alter table finance_settings add column if not exists approval_over_xaf integer not null default 50000
  check (approval_over_xaf between 0 and 10000000);

create table if not exists approval_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('finance_adjust', 'set_visibility')),
  payload jsonb not null,
  reason text,
  requested_by uuid not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  decided_by uuid,
  decided_at timestamptz,
  note text,
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days'
);
create index if not exists approval_requests_pending on approval_requests (created_at desc) where status = 'pending';
alter table approval_requests enable row level security;
revoke all on approval_requests from public, anon, authenticated;

-- Internal: the ledger entries of a correction or a payment (checked by the caller).
create or replace function finance_post(p_provider uuid, p_amount integer, p_kind text, p_reason text, p_by uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_tx uuid := gen_random_uuid();
begin
  if p_kind = 'payment' then
    insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind, reason, created_by)
    values (v_tx, 'rider', p_provider, -p_amount, 'payment', p_reason, p_by),
           (v_tx, 'cash_received', p_provider, p_amount, 'payment', p_reason, p_by);
  else
    insert into ledger_entries (tx_id, account, provider_id, amount_xaf, kind, reason, created_by)
    values (v_tx, 'rider', p_provider, p_amount, 'correction', p_reason, p_by),
           (v_tx, 'adjustment', p_provider, -p_amount, 'correction', p_reason, p_by);
  end if;
  return rider_balance(p_provider);
end $$;

drop function if exists finance_adjust(uuid, integer, text, text);
create or replace function finance_adjust(p_provider uuid, p_amount integer, p_kind text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_reason text := nullif(left(trim(coalesce(p_reason, '')), 300), ''); v_id uuid; v_bal bigint;
begin
  if p_kind not in ('correction', 'payment') then raise exception 'invalid kind' using errcode = '22023'; end if;
  if v_reason is null or length(v_reason) < 5 then raise exception 'a reason is required' using errcode = '22023'; end if;
  if p_amount is null or p_amount = 0 or abs(p_amount) > 10000000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  if p_kind = 'payment' and p_amount < 0 then raise exception 'a payment is a positive amount received' using errcode = '22023'; end if;
  if not exists (select 1 from providers where id = p_provider) then raise exception 'provider not found' using errcode = '22023'; end if;
  if abs(p_amount) > (select approval_over_xaf from finance_settings where id) then
    insert into approval_requests (kind, payload, reason, requested_by)
    values ('finance_adjust', jsonb_build_object('provider_id', p_provider, 'amount_xaf', p_amount, 'kind', p_kind), v_reason, v_me)
    returning id into v_id;
    perform audit('approval_requested', 'approval', v_id, jsonb_build_object('kind', 'finance_adjust', 'provider', p_provider,
                                                                            'amount_xaf', p_amount, 'reason', v_reason));
    return jsonb_build_object('status', 'pending', 'request_id', v_id);
  end if;
  v_bal := finance_post(p_provider, p_amount, p_kind, v_reason, v_me);
  perform audit('finance_' || p_kind, 'provider', p_provider, jsonb_build_object('amount_xaf', p_amount, 'reason', v_reason));
  return jsonb_build_object('status', 'done', 'balance_xaf', v_bal);
end $$;

-- Internal: show or hide profiles without an account.
create or replace function apply_visibility(p_ids uuid[], p_visible boolean) returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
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

drop function if exists admin_set_visibility(uuid[], boolean);
create or replace function admin_set_visibility(p_ids uuid[], p_visible boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); v_id uuid;
begin
  if p_visible is null or coalesce(cardinality(p_ids), 0) = 0 or cardinality(p_ids) > 500 then
    raise exception 'between 1 and 500 profiles and a visibility are required' using errcode = '22023';
  end if;
  if cardinality(p_ids) > 20 then
    insert into approval_requests (kind, payload, reason, requested_by)
    values ('set_visibility', jsonb_build_object('ids', to_jsonb(p_ids), 'visible', p_visible),
            case when p_visible then 'show ' else 'hide ' end || cardinality(p_ids) || ' profiles', v_me)
    returning id into v_id;
    perform audit('approval_requested', 'approval', v_id, jsonb_build_object('kind', 'set_visibility', 'count', cardinality(p_ids)));
    return jsonb_build_object('status', 'pending', 'request_id', v_id);
  end if;
  return jsonb_build_object('status', 'done', 'changed', apply_visibility(p_ids, p_visible));
end $$;

create or replace function admin_approvals(p_status text default 'pending') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  update approval_requests set status = 'expired' where status = 'pending' and expires_at <= now();
  return coalesce((select jsonb_agg(jsonb_build_object(
            'id', r.id, 'kind', r.kind, 'payload', r.payload, 'reason', r.reason, 'status', r.status,
            'requested_by', r.requested_by, 'requested_by_name', (select full_name from profiles where user_id = r.requested_by),
            'decided_by_name', (select full_name from profiles where user_id = r.decided_by), 'decided_at', r.decided_at,
            'note', r.note, 'result', r.result, 'created_at', r.created_at, 'expires_at', r.expires_at,
            'provider_name', (select display_name from providers where id::text = r.payload ->> 'provider_id'),
            'mine', r.requested_by = auth.uid()) order by r.created_at desc)
     from (select * from approval_requests where p_status is null or status = p_status order by created_at desc limit 200) r), '[]');
end $$;

create or replace function admin_decide_approval(p_id uuid, p_approve boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); r approval_requests; v_result jsonb; v_note text := nullif(left(trim(coalesce(p_note, '')), 300), '');
begin
  select * into r from approval_requests where id = p_id for update;
  if not found then raise exception 'request not found' using errcode = '22023'; end if;
  if r.status <> 'pending' or r.expires_at <= now() then raise exception 'this request is no longer pending' using errcode = '22023'; end if;
  if r.requested_by = v_me then raise exception 'a second admin must decide' using errcode = '42501', hint = 'same_admin'; end if;
  if r.kind = 'finance_adjust' and not has_admin_role('finance') or r.kind = 'set_visibility' and not has_admin_role('verifier') then
    raise exception 'your admin role cannot decide this request' using errcode = '42501', hint = 'admin_role';
  end if;
  if not p_approve and (v_note is null or length(v_note) < 3) then raise exception 'a reason is required' using errcode = '22023'; end if;
  if p_approve then
    if r.kind = 'finance_adjust' then
      v_result := jsonb_build_object('balance_xaf', finance_post((r.payload ->> 'provider_id')::uuid, (r.payload ->> 'amount_xaf')::int,
                                                                 r.payload ->> 'kind', r.reason, r.requested_by));
      perform audit('finance_' || (r.payload ->> 'kind'), 'provider', (r.payload ->> 'provider_id')::uuid,
                    jsonb_build_object('amount_xaf', (r.payload ->> 'amount_xaf')::int, 'reason', r.reason, 'approval', r.id,
                                       'requested_by', r.requested_by));
    else
      v_result := jsonb_build_object('changed', apply_visibility(array(select jsonb_array_elements_text(r.payload -> 'ids')::uuid),
                                                                 (r.payload ->> 'visible')::boolean));
    end if;
  end if;
  update approval_requests set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_me, decided_at = now(),
         note = v_note, result = v_result where id = p_id;
  perform audit(case when p_approve then 'approval_approved' else 'approval_rejected' end, 'approval', p_id,
                jsonb_build_object('kind', r.kind, 'reason', v_note));
  return jsonb_build_object('status', case when p_approve then 'approved' else 'rejected' end, 'result', v_result);
end $$;

drop function if exists admin_set_finance(numeric, integer);
create or replace function admin_set_finance(p_commission_pct numeric, p_debt_limit_xaf integer, p_approval_over_xaf integer default null) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform require_admin();
  if p_commission_pct is null or p_commission_pct not between 0 and 50 or p_debt_limit_xaf is null or p_debt_limit_xaf not between 0 and 10000000
     or p_approval_over_xaf is not null and p_approval_over_xaf not between 0 and 10000000 then
    raise exception 'invalid settings' using errcode = '22023';
  end if;
  update finance_settings set commission_pct = p_commission_pct, debt_limit_xaf = p_debt_limit_xaf,
         approval_over_xaf = coalesce(p_approval_over_xaf, approval_over_xaf), updated_at = now(), updated_by = auth.uid() where id;
  perform audit('finance_settings', 'finance', null, jsonb_build_object('commission_pct', p_commission_pct, 'debt_limit_xaf', p_debt_limit_xaf,
                                                                       'approval_over_xaf', p_approval_over_xaf));
  return true;
end $$;

-- ---------------------------------------------------------------- 8. AI settings through functions only (P1-21)
drop policy if exists "ai settings admin" on ai_settings;
revoke insert, update, delete, truncate on ai_settings from anon, authenticated;

create or replace function admin_ai_settings() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return (select jsonb_build_object('id', id, 'enabled', enabled, 'model', model, 'system_prompt', system_prompt, 'updated_at', updated_at)
            from ai_settings order by updated_at desc nulls last limit 1);
end $$;

create or replace function admin_set_ai(p_enabled boolean, p_model text, p_system_prompt text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_admin();
  if p_enabled is null or coalesce(p_model, '') !~ '^[a-z0-9][a-z0-9.-]{2,60}$' or length(coalesce(p_system_prompt, '')) > 20000 then
    raise exception 'invalid settings' using errcode = '22023';
  end if;
  select id into v_id from ai_settings order by updated_at desc nulls last limit 1;
  if v_id is null then
    insert into ai_settings (provider, model, system_prompt, enabled) values ('anthropic', p_model, coalesce(p_system_prompt, ''), p_enabled) returning id into v_id;
  else
    update ai_settings set model = p_model, system_prompt = coalesce(p_system_prompt, ''), enabled = p_enabled, updated_at = now() where id = v_id;
  end if;
  perform audit('ai_settings', 'ai_settings', v_id, jsonb_build_object('enabled', p_enabled, 'model', p_model));
  return admin_ai_settings();
end $$;

-- ---------------------------------------------------------------- privileges
do $$
declare f text;
begin
  foreach f in array array[
    'admin_mfa_at()', 'my_admin_role()', 'request_ip()', 'audit_change(text,text,uuid,jsonb,jsonb,jsonb)', 'audit_row()',
    'audit_log_locked()', 'guard_admin_profile()', 'guard_admin_roles()', 'other_super_admins(uuid)', 'finance_post(uuid,integer,text,text,uuid)', 'apply_visibility(uuid[],boolean)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'admin_me()', 'admin_accept_invite()', 'admin_audit_log(integer,timestamptz,text)', 'admin_reset_mfa_for(uuid,text)',
    'admin_invite(text,text)', 'admin_revoke_invite(uuid)', 'admin_set_admin_role(uuid,text,text)', 'admin_list_admins()',
    'admin_block_user(uuid,boolean,text)', 'admin_open_document(uuid,uuid)', 'admin_decide(uuid,text,text)',
    'finance_adjust(uuid,integer,text,text)', 'admin_set_visibility(uuid[],boolean)', 'admin_approvals(text)',
    'admin_decide_approval(uuid,boolean,text)', 'admin_set_finance(numeric,integer,integer)', 'admin_ai_settings()',
    'admin_set_ai(boolean,text,text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- RLS policies call these; they only answer about the caller
  execute 'grant execute on function has_admin_role(text[]) to authenticated';
  execute 'revoke execute on function has_admin_role(text[]) from public, anon';
end $$;
