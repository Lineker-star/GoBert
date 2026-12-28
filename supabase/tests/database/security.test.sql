-- Database-wide security rules (pgTAP). Runs in the Test Lab with `supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

create temp view ours as
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.reloptions
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.oid not in (select objid from pg_depend where deptype = 'e');

create temp view our_functions as
  select p.oid, p.proname, p.prosecdef, p.proconfig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.oid not in (select objid from pg_depend where deptype = 'e');

select is_empty($$ select relname from ours where relkind in ('r', 'p') and not relrowsecurity $$,
  'every table has Row Level Security');

select is_empty($$ select relname from ours where relkind = 'v'
                     and not coalesce(reloptions::text ~* 'security_invoker=(true|on|1)', false) $$,
  'no view bypasses Row Level Security');

select is_empty($$ select proname from our_functions where prosecdef
                     and not exists (select 1 from unnest(coalesce(proconfig, '{}')) x where x like 'search_path=%') $$,
  'every SECURITY DEFINER function has a fixed search_path');

select is_empty($$ select proname from our_functions where proname like 'admin\_%' and has_function_privilege('anon', oid, 'execute') $$,
  'visitors cannot call any admin function');

select is_empty($$ select schemaname || '.' || tablename || '.' || policyname from pg_policies
                    where schemaname in ('public', 'storage') and cmd <> 'SELECT' and (qual = 'true' or with_check = 'true') $$,
  'no policy lets anyone write');

select is_empty($$ select t || ' ' || r from unnest(array['push_subscriptions', 'rate_limits', 'audit_log', 'provider_documents']) t,
                                         unnest(array['anon', 'authenticated']) r
                    where has_table_privilege(r, 'public.' || t, 'insert') or has_table_privilege(r, 'public.' || t, 'update')
                       or has_table_privilege(r, 'public.' || t, 'delete') $$,
  'nobody writes push subscriptions, rate limits, the audit log or documents directly');

select is_empty($$ select r from unnest(array['anon', 'authenticated']) r
                    where has_column_privilege(r, 'public.parcels', 'otp', 'select') $$,
  'nobody reads delivery codes directly');

select is_empty($$ select c.relname from ours c where c.relkind in ('r', 'p')
                     and (has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')) $$,
  'visitors hold no write right on any table');

select is_empty($$ select c.relname from ours c where c.relkind in ('r', 'p')
                     and (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete'))
                     and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                                       and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL') and p.roles && array['authenticated', 'public']::name[]) $$,
  'signed-in users hold write rights only where a write policy exists');

select * from finish();
rollback;
