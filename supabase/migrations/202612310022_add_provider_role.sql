-- Phase 5, item 9 (L11): one account can be a customer AND a rider (or a business).
-- Booking, parcels and rentals never depended on the account type, so a rider or business
-- account keeps every customer feature. What was missing: a customer could not add the rider or
-- business side later (the type was chosen once at sign-up). add_provider_role does that, once.
-- The new side grants nothing until its application is approved by an admin (verified separately).
-- Additive only. Undo: drop function add_provider_role(text).

create or replace function add_provider_role(p_kind text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid := require_registered(); pr profiles;
begin
  if p_kind not in ('rider', 'business') then raise exception 'invalid account type'; end if;
  select * into pr from profiles where user_id = uid for update;
  if not found then raise exception 'finish signing up first' using errcode = '42501'; end if;
  if pr.role <> 'passenger' then raise exception 'this account already has a rider or business side' using errcode = '42501'; end if;
  perform check_rate('add_role', 3, '1 day');

  update profiles set role = 'provider', provider_kind = p_kind::provider_kind, updated_at = now()
   where user_id = uid returning * into pr;
  -- Same as at sign-up: claim a listing an admin prepared for this phone number.
  if pr.phone is not null then
    update providers set owner_user_id = uid, profile_id = pr.id
     where owner_user_id is null and claim_phone = pr.phone and kind = p_kind::provider_kind;
  end if;
  perform audit('add_role', 'profile', pr.id, jsonb_build_object('kind', p_kind));
  return user_json(pr);
end $$;

revoke execute on function add_provider_role(text) from public, anon;
grant execute on function add_provider_role(text) to authenticated;
