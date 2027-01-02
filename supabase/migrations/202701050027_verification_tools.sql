-- Phase 8, item 7 (verification queue): what a verifier needs next to each application.
--
--  1. Document checks: the verifier records the number and expiry date read on each document.
--     Expiring and expired documents are listed for follow-up.
--  2. Duplicates: the same plate, phone, registration number or document number on another
--     profile is shown before deciding (a sign of a stolen identity or a second account).
--  3. Result by SMS: every decision (approved, rejected, changes requested, suspended) texts the
--     applicant in their language, with the reason. Messages go through an outbox sent by the
--     notify-sms function; they never use more than 80 % of the daily SMS budget, so sign-in codes
--     always have room.
-- Adds objects only. Rollback: a new migration (the outbox can simply stop being sent).

-- ---------------------------------------------------------------- permissions for the new functions
insert into private.admin_permissions (fn, roles, reauth) values
  ('admin_check_document',      '{verifier}', false),
  ('admin_duplicates',          '{support,verifier}', false),
  ('admin_expiring_documents',  '{support,verifier}', false),
  ('admin_sms_outbox',          '{support,verifier}', false)
on conflict (fn) do update set roles = excluded.roles, reauth = excluded.reauth;

-- ---------------------------------------------------------------- 1. document checks
alter table provider_documents add column if not exists doc_number text check (length(doc_number) <= 40);
alter table provider_documents add column if not exists expires_on date;
alter table provider_documents add column if not exists checked_by uuid references auth.users (id) on delete set null;
alter table provider_documents add column if not exists checked_at timestamptz;
create index if not exists provider_documents_doc_number_idx on provider_documents (doc_number) where doc_number is not null;
create index if not exists provider_documents_expires_on_idx on provider_documents (expires_on) where expires_on is not null;

-- Numbers are compared without spaces, dashes or dots, in capitals.
create or replace function norm_ref(p text) returns text
language sql immutable set search_path = public as $$
  select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '');
$$;

create or replace function admin_check_document(p_doc uuid, p_number text, p_expires_on date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me uuid := require_admin(); d provider_documents; v_number text := norm_ref(p_number);
begin
  if v_number is not null and length(v_number) not between 4 and 40 then
    raise exception 'the document number must have 4 to 40 letters or digits' using errcode = '22023', hint = 'doc_number';
  end if;
  if p_expires_on is not null and (p_expires_on < date '2000-01-01' or p_expires_on > current_date + interval '30 years') then
    raise exception 'the expiry date is not plausible' using errcode = '22023', hint = 'expires_on';
  end if;
  select * into d from provider_documents where id = p_doc for update;
  if d.id is null then raise exception 'document not found' using errcode = '22023'; end if;
  update provider_documents set doc_number = v_number, expires_on = p_expires_on, checked_by = v_me, checked_at = now() where id = p_doc;
  perform audit_change('doc_check', 'provider', d.provider_id,
    jsonb_build_object('document', d.id, 'doc_number', d.doc_number, 'expires_on', d.expires_on),
    jsonb_build_object('document', d.id, 'doc_number', v_number, 'expires_on', p_expires_on));
  return jsonb_build_object('doc_number', v_number, 'expires_on', p_expires_on,
                            'expired', p_expires_on is not null and p_expires_on < current_date);
end $$;

-- Documents that expire within p_days (or already did), on profiles that are active or waiting.
create or replace function admin_expiring_documents(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('document', d.id, 'doc_type', d.doc_type, 'expires_on', d.expires_on,
                                        'expired', d.expires_on < current_date, 'provider_id', p.id, 'name', p.display_name,
                                        'status', p.verification_status, 'phone', p.phone, 'city', p.city_name)
                     order by d.expires_on)
      from provider_documents d join providers p on p.id = d.provider_id
     where d.expires_on is not null and d.purged_at is null
       and d.expires_on <= current_date + make_interval(days => least(greatest(coalesce(p_days, 30), 0), 365))
       and p.verification_status in ('approved', 'pending', 'changes_requested')), '[]');
end $$;

-- The application as the console shows it: documents now carry their number, expiry and whether
-- the retention rule deleted them; the history lists decisions only (views and checks are in the
-- audit log, not here).
create or replace function admin_provider_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p providers;
begin
  perform require_admin();
  select * into p from providers where id = p_id;
  if not found then return null; end if;
  return jsonb_build_object(
    'provider', provider_json(p, 'private'),
    'documents', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'type', d.doc_type, 'name', d.doc_type,
                                                               'size', 0, 'storage_path', d.storage_path,
                                                               'doc_number', d.doc_number, 'expires_on', d.expires_on,
                                                               'expired', d.expires_on < current_date, 'checked_at', d.checked_at,
                                                               'purged', d.purged_at is not null) order by d.doc_type)
                             from provider_documents d where d.provider_id = p_id), '[]'),
    'owner', (select user_json(pr) from profiles pr where pr.user_id = p.owner_user_id),
    'owner_language', (select coalesce(language, 'fr') from profiles where user_id = p.owner_user_id),
    'fleet', coalesce((select jsonb_agg(rental_vehicle_json(v)) from rental_vehicles v where v.provider_id = p_id), '[]'),
    'audit', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'provider_id', a.entity_id, 'decision', a.action,
                                                          'reason', a.diff ->> 'reason', 'at', a.created_at) order by a.created_at desc)
                         from audit_log a where a.entity = 'provider' and a.entity_id = p_id
                          and a.action in ('approve', 'reject', 'request_changes', 'suspend')), '[]'));
end $$;

-- ---------------------------------------------------------------- 2. duplicates
-- Other profiles that share a plate, a phone, a registration number or a document number with
-- this one. Shown to the verifier before deciding; nothing is blocked automatically.
create or replace function admin_duplicates(p_provider uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p providers; v_plate text; v_phones text[]; v_reg text;
begin
  perform require_admin();
  select * into p from providers where id = p_provider;
  if p.id is null then return '[]'; end if;
  v_plate := norm_ref(p.vehicle ->> 'plate');
  v_reg := norm_ref(p.business ->> 'registration_number');
  v_phones := array_remove(array[nullif(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), ''),
                                 nullif(regexp_replace(coalesce(p.whatsapp, ''), '\D', '', 'g'), '')], null);
  return coalesce((
    select jsonb_agg(jsonb_build_object('kind', m.kind, 'value', m.value, 'provider_id', o.id, 'name', o.display_name,
                                        'status', o.verification_status, 'city', o.city_name) order by m.kind, o.display_name)
      from (
        select 'plate' as kind, v_plate as value, x.id from providers x
         where v_plate is not null and length(v_plate) >= 4 and x.id <> p.id and norm_ref(x.vehicle ->> 'plate') = v_plate
        union
        select 'phone', right(ph, 9), x.id from providers x, unnest(v_phones) ph
         where x.id <> p.id and length(ph) >= 8
           and (right(regexp_replace(coalesce(x.phone, ''), '\D', '', 'g'), 9) = right(ph, 9)
                or right(regexp_replace(coalesce(x.whatsapp, ''), '\D', '', 'g'), 9) = right(ph, 9))
        union
        select 'registration', v_reg, x.id from providers x
         where v_reg is not null and x.id <> p.id and norm_ref(x.business ->> 'registration_number') = v_reg
        union
        select 'document', d2.doc_number, d2.provider_id from provider_documents d1 join provider_documents d2
            on d2.doc_number = d1.doc_number and d2.provider_id <> d1.provider_id
         where d1.provider_id = p.id and d1.doc_number is not null
      ) m join providers o on o.id = m.id), '[]');
end $$;

-- ---------------------------------------------------------------- 3. result by SMS
create table if not exists sms_outbox (
  id uuid primary key default gen_random_uuid(),
  phone text not null check (phone ~ '^[0-9]{8,15}$'),
  body text not null check (length(body) between 1 and 320),
  kind text not null check (kind in ('provider_approved', 'provider_rejected', 'provider_changes_requested', 'provider_suspended')),
  provider_id uuid references providers (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  error text check (length(error) <= 200),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists sms_outbox_pending_idx on sms_outbox (created_at) where status in ('pending', 'sending');
alter table sms_outbox enable row level security;
revoke all on sms_outbox from public, anon, authenticated;

insert into private.app_secrets (name, value)
values ('notify_sms', extensions.gen_random_bytes(32))
on conflict (name) do nothing;

create or replace function private.notify_sms_token_ok(p_token text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_token ~ '^[0-9a-f]{64}$'
                  and decode(p_token, 'hex') = (select value from private.app_secrets where name = 'notify_sms'), false);
$$;
revoke all on function private.notify_sms_token_ok(text) from public, anon, authenticated;

-- The text of each decision, in French or English; the reason is cut to fit one or two SMS.
create or replace function private.decision_sms(p_kind text, p_lang text, p_reason text) returns text
language sql immutable set search_path = public as $$
  select case when coalesce(p_lang, 'fr') = 'en' then
    case p_kind
      when 'provider_approved' then 'GoBert: your application is approved. You can now receive requests in the app.'
      when 'provider_rejected' then 'GoBert: your application was not accepted. Reason: ' || left(coalesce(p_reason, '-'), 140)
      when 'provider_changes_requested' then 'GoBert: please correct your application: ' || left(coalesce(p_reason, '-'), 140) || '. Open the app to update it.'
      else 'GoBert: your provider account is suspended. Reason: ' || left(coalesce(p_reason, '-'), 140) || '. Contact support in the app.' end
  else
    case p_kind
      when 'provider_approved' then 'GoBert : votre dossier est approuvé. Vous pouvez recevoir des demandes dans l''application.'
      when 'provider_rejected' then 'GoBert : votre dossier n''a pas été accepté. Motif : ' || left(coalesce(p_reason, '-'), 140)
      when 'provider_changes_requested' then 'GoBert : corrigez votre dossier : ' || left(coalesce(p_reason, '-'), 140) || '. Ouvrez l''application pour le modifier.'
      else 'GoBert : votre compte prestataire est suspendu. Motif : ' || left(coalesce(p_reason, '-'), 140) || '. Contactez le support dans l''application.' end
  end;
$$;
revoke all on function private.decision_sms(text, text, text) from public, anon, authenticated;

-- A decision on a profile with an account queues one SMS to the profile's phone.
create or replace function queue_decision_sms() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_kind text; v_phone text; v_lang text;
begin
  if new.owner_user_id is null or new.verification_status is not distinct from old.verification_status then return new; end if;
  v_kind := case new.verification_status when 'approved' then 'provider_approved' when 'rejected' then 'provider_rejected'
                                         when 'changes_requested' then 'provider_changes_requested' when 'suspended' then 'provider_suspended' end;
  if v_kind is null then return new; end if;
  v_phone := regexp_replace(coalesce(new.phone, (select phone from profiles where user_id = new.owner_user_id), ''), '\D', '', 'g');
  if v_phone !~ '^[0-9]{8,15}$' then return new; end if;
  select language into v_lang from profiles where user_id = new.owner_user_id;
  insert into sms_outbox (phone, body, kind, provider_id)
  values (v_phone, private.decision_sms(v_kind, v_lang, new.review_note), v_kind, new.id);
  return new;
end $$;
revoke all on function queue_decision_sms() from public, anon, authenticated;
drop trigger if exists queue_decision_sms on providers;
create trigger queue_decision_sms after update of verification_status on providers
  for each row execute function queue_decision_sms();

-- notify-sms takes up to p_limit messages. Each one counts in the day's SMS budget; decision
-- messages stop at 80 % of it so sign-in codes always have room. Countries as for codes.
create or replace function sms_outbox_claim(p_token text, p_limit integer default 20) returns table (id uuid, phone text, body text)
language plpgsql security definer set search_path = public as $$
declare s jsonb := sms_settings(); v_day date := (now() at time zone 'Africa/Douala')::date; v_sent int; r sms_outbox;
        v_cap int := floor((s ->> 'daily_budget')::int * 0.8);
begin
  if not private.notify_sms_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  -- Messages stuck in "sending" (the function died) go back to the queue after 10 minutes.
  update sms_outbox o set status = 'pending' where o.status = 'sending' and o.created_at < now() - interval '10 minutes' and o.attempts < 3;
  for r in select * from sms_outbox o where o.status = 'pending' order by o.created_at
            limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked loop
    if r.created_at < now() - interval '2 days' then
      update sms_outbox set status = 'skipped', error = 'too old' where sms_outbox.id = r.id;
      continue;
    end if;
    if not exists (select 1 from jsonb_array_elements_text(s -> 'countries') c where r.phone like c || '%') then
      update sms_outbox set status = 'skipped', error = 'country' where sms_outbox.id = r.id;
      continue;
    end if;
    insert into private.sms_daily as d (day, sent) values (v_day, 1)
    on conflict (day) do update set sent = d.sent + 1 returning sent into v_sent;
    if v_sent > v_cap then
      update private.sms_daily set sent = sent - 1 where day = v_day;
      exit; -- budget for today used: the rest waits for tomorrow
    end if;
    update sms_outbox set status = 'sending', attempts = attempts + 1 where sms_outbox.id = r.id;
    id := r.id; phone := r.phone; body := r.body;
    return next;
  end loop;
end $$;

create or replace function sms_outbox_result(p_token text, p_id uuid, p_ok boolean, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not private.notify_sms_token_ok(p_token) then raise exception 'forbidden' using errcode = '42501'; end if;
  update sms_outbox set status = case when p_ok then 'sent' when attempts >= 3 then 'failed' else 'pending' end,
         sent_at = case when p_ok then now() end, error = case when p_ok then null else left(p_error, 200) end
   where id = p_id and status = 'sending';
end $$;
revoke all on function sms_outbox_claim(text, integer), sms_outbox_result(text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function sms_outbox_claim(text, integer), sms_outbox_result(text, uuid, boolean, text) to service_role;

-- Every two minutes when messages wait: ask notify-sms to send them (address next to push-dispatch's).
create or replace function private.notify_sms_kick() returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_token text;
begin
  if not exists (select 1 from sms_outbox where status = 'pending') then return; end if;
  select regexp_replace(decrypted_secret, '/push-dispatch/?$', '/notify-sms') into v_url
    from vault.decrypted_secrets where name = 'push_dispatch_url';
  if v_url is null or v_url !~ '/notify-sms$' then
    raise warning 'notify_sms_kick: no function address';
    return;
  end if;
  select encode(value, 'hex') into v_token from private.app_secrets where name = 'notify_sms';
  perform net.http_post(url := v_url, body := '{}'::jsonb,
                        headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-token', v_token),
                        timeout_milliseconds := 20000);
exception when others then
  raise warning 'notify_sms_kick: %', sqlerrm;
end $$;
revoke all on function private.notify_sms_kick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('gobert-notify-sms', '*/2 * * * *', 'select private.notify_sms_kick()');
  end if;
end $$;

-- The SMS sent for one profile (or the latest ones), for the console.
create or replace function admin_sms_outbox(p_provider uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'kind', o.kind, 'status', o.status, 'body', o.body,
                                                       'phone', '…' || right(o.phone, 4), 'created_at', o.created_at, 'sent_at', o.sent_at,
                                                       'error', o.error, 'provider_id', o.provider_id) order by o.created_at desc)
                     from (select * from sms_outbox where p_provider is null or provider_id = p_provider order by created_at desc limit 50) o), '[]');
end $$;

-- ---------------------------------------------------------------- grants
revoke all on function norm_ref(text) from public, anon, authenticated;
revoke all on function admin_check_document(uuid, text, date), admin_expiring_documents(integer), admin_duplicates(uuid),
  admin_sms_outbox(uuid) from public, anon;
grant execute on function admin_check_document(uuid, text, date), admin_expiring_documents(integer), admin_duplicates(uuid),
  admin_sms_outbox(uuid) to authenticated;
