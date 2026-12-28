-- What an anonymous visitor (the public API key, no session) can and cannot do (pgTAP).
-- Replaces the old rls.test.sql, which expected visitors to read the providers table directly:
-- since migration 0008 public profiles only come out of functions with safe columns.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

-- Counts the rows a role can see; "no permission" counts as 0 rows seen.
create function pg_temp.visible(p_table text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I', p_table) into n;
  return n;
exception when insufficient_privilege then
  return 0;
end $$;
grant execute on function pg_temp.visible(text) to anon;

-- At least one profile of each kind the visitor must never see.
insert into auth.users (instance_id, id, aud, role, is_anonymous, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-a000-0000000000a1', 'authenticated', 'authenticated', false, now(), now());
insert into providers (id, owner_user_id, kind, display_name, verification_status, phone, city_name)
values ('00000000-0000-4000-a000-0000000000b1', '00000000-0000-4000-a000-0000000000a1', 'rider', 'Pending Test Rider', 'pending', '+237690000001', 'Bertoua'),
       ('00000000-0000-4000-a000-0000000000b2', null, 'rider', 'Approved Test Rider', 'approved', '+237690000002', 'Bertoua');
insert into provider_documents (provider_id, doc_type, storage_path, status)
values ('00000000-0000-4000-a000-0000000000b1', 'id_card', 'x/id.jpg', 'pending');

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is(pg_temp.visible('provider_documents'), 0::bigint, 'visitors read no identity documents');
select is(pg_temp.visible('providers'), 0::bigint, 'visitors read no provider rows directly');
select is(pg_temp.visible('profiles'), 0::bigint, 'visitors read no profiles');
select is(pg_temp.visible('bookings'), 0::bigint, 'visitors read no trips');
select is(pg_temp.visible('parcels'), 0::bigint, 'visitors read no parcels');

select ok(exists (select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') e
                   where e ->> 'id' = '00000000-0000-4000-a000-0000000000b2'),
  'approved providers are listed for visitors');
select ok(not exists (select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') e
                       where e ->> 'id' = '00000000-0000-4000-a000-0000000000b1'),
  'pending providers are not listed');
select ok(not exists (select 1 from jsonb_array_elements(search_providers(p_limit => 60) -> 'items') e where e ->> 'phone' is not null),
  'visitors get no phone numbers');
select throws_ok($$ select admin_queue() $$, '42501', null, 'visitors cannot open the admin queue');

select * from finish();
rollback;
