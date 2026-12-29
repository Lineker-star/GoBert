-- Stops visitors and signed-in users from changing PostGIS's coordinate-system table.
--
-- public.spatial_ref_sys belongs to the PostGIS extension (owner supabase_admin), has no RLS and
-- grants INSERT/UPDATE/DELETE/TRUNCATE to anon and authenticated, so the public REST API serves it
-- like an app table. One request with the public key could delete SRID 4326 (GPS) and break every
-- distance, fare quote and booking. Migration 0012 could not revoke those grants: postgres does not
-- own the table and has no grant option on it. postgres does hold the TRIGGER right, so a trigger
-- refuses every write that is not made by the database owners, whatever path it comes from.
-- Reads are unchanged. PostGIS upgrades run as supabase_admin and keep working.
--
-- Additive: no table, column or row is changed.
-- Undo, if ever needed:
--   drop trigger if exists spatial_ref_sys_read_only on public.spatial_ref_sys;
--   drop function if exists public.spatial_ref_sys_read_only();

create or replace function public.spatial_ref_sys_read_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('postgres', 'supabase_admin') then
    raise exception 'spatial_ref_sys is read-only' using errcode = '42501';
  end if;
  return null;
end $$;

revoke execute on function public.spatial_ref_sys_read_only() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.spatial_ref_sys') is not null
     and not exists (select 1 from pg_trigger
                      where tgrelid = 'public.spatial_ref_sys'::regclass
                        and tgname = 'spatial_ref_sys_read_only') then
    create trigger spatial_ref_sys_read_only
      before insert or update or delete or truncate on public.spatial_ref_sys
      for each statement execute function public.spatial_ref_sys_read_only();
  end if;
end $$;
