-- Phase 5, item 5: phone recycling. Cameroonian numbers get reassigned. A new owner of a number
-- must not silently inherit a rider or business account (documents, earnings, reviews).
--
-- When someone signs in to an account whose approved rider/business listing has been unused for
-- 180 days, the listing is suspended until an admin checks the ID photo again (admin_decide
-- 'approve' restores it). Suspension already blocks going online, accepting work and the
-- directory. Customer accounts are not affected.
--
-- "Unused" = the latest of: the previous sign-in, the rider's last online/location update, and
-- any earlier session's last refresh (people who stay signed in for months are not held).
-- The trigger never blocks a sign-in: any error inside it is swallowed.
-- Additive only. Undo: drop trigger hold_inactive_provider on auth.users; drop function hold_inactive_provider().

create or replace function hold_inactive_provider() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_last timestamptz;
  p providers;
  v_reason constant text := 'Vérification d''identité requise après une longue inactivité. / ID check required after a long time without use.';
begin
  if new.last_sign_in_at is null or new.last_sign_in_at is not distinct from old.last_sign_in_at then return new; end if;
  select * into p from providers where owner_user_id = new.id and verification_status = 'approved' limit 1;
  if not found then return new; end if;

  select greatest(old.last_sign_in_at, p.last_seen_at,
                  (select max(greatest(s.updated_at, s.refreshed_at at time zone 'UTC'))
                     from auth.sessions s
                    where s.user_id = new.id and s.created_at < now() - interval '1 minute'))
    into v_last;
  if v_last is null or v_last > now() - interval '180 days' then return new; end if;

  update providers set verification_status = 'suspended', is_online = false, review_note = v_reason,
         reviewed_at = now(), reviewed_by = null, updated_at = now()
   where owner_user_id = new.id and verification_status = 'approved';
  insert into audit_log (actor, action, entity, entity_id, diff)
  values (null, 'hold_inactive', 'provider', p.id, jsonb_build_object('last_active', v_last));
  perform notify_user(new.id, 'provider_suspended', jsonb_build_object('reason', v_reason));
  perform notify_user(a.user_id, 'provider_reverify', jsonb_build_object('name', p.display_name, 'days', extract(day from now() - v_last)::int))
     from profiles a where a.role = 'admin' and not a.is_blocked;
  return new;
exception when others then
  raise warning 'hold_inactive_provider: %', sqlerrm;
  return new;
end $$;

revoke execute on function hold_inactive_provider() from public, anon, authenticated;

drop trigger if exists hold_inactive_provider on auth.users;
create trigger hold_inactive_provider after update of last_sign_in_at on auth.users
  for each row execute function hold_inactive_provider();
