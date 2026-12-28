-- Exact number of rows per table (no content), used by the backup restore test.
-- Covers our tables plus the accounts and file records kept by Supabase.
select t.schema || '.' || t.name || '|' ||
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', t.schema, t.name), false, true, '')))[1]::text
  from (select n.nspname as schema, c.relname as name
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind in ('r', 'p')
           and (n.nspname = 'public' or (n.nspname, c.relname) in (('auth', 'users'), ('auth', 'identities'), ('storage', 'buckets'), ('storage', 'objects')))
           and c.relname <> 'spatial_ref_sys'
           and c.oid not in (select objid from pg_depend where deptype = 'e')) t
 order by 1;
