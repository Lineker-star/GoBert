-- PostGIS's coordinate-system table must be read-only for the API roles (migration 0013).
-- Deleting SRID 4326 would break every distance, fare quote and booking.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select ok(exists (select 1 from pg_trigger where tgrelid = 'public.spatial_ref_sys'::regclass and tgname = 'spatial_ref_sys_read_only'), 'read-only trigger is installed');
-- Same grants as production: the trigger, not a missing privilege, is what refuses the writes.
select ok(has_table_privilege('anon', 'public.spatial_ref_sys', 'DELETE'), 'visitors still hold the DELETE grant (as in production)');

set local role anon;
select ok((select count(*) from public.spatial_ref_sys where srid = 4326) = 1, 'visitors can still read SRID 4326');
select throws_ok($$delete from public.spatial_ref_sys where srid = 4326$$, '42501', null, 'visitors cannot delete');
select throws_ok($$update public.spatial_ref_sys set auth_name = 'x' where srid = 4326$$, '42501', null, 'visitors cannot update');
select throws_ok($$insert into public.spatial_ref_sys (srid) values (999999)$$, '42501', null, 'visitors cannot insert');
select throws_ok($$truncate public.spatial_ref_sys$$, '42501', null, 'visitors cannot truncate');
reset role;

set local role authenticated;
select throws_ok($$delete from public.spatial_ref_sys where srid = 4326$$, '42501', null, 'signed-in users cannot delete');
select throws_ok($$update public.spatial_ref_sys set auth_name = 'x' where srid = 4326$$, '42501', null, 'signed-in users cannot update');
reset role;

select ok((select count(*) from public.spatial_ref_sys where srid = 4326) = 1, 'SRID 4326 still there');

select * from finish();
rollback;
