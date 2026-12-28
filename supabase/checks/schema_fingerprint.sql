-- Fingerprint of everything our migrations define: one row per object, with a hash of its
-- definition. Run it on two databases and compare to see whether their schemas differ.
-- Read-only. Objects owned by extensions (PostGIS, pg_net…) and by Supabase itself are left out.
with ext as (
  select objid from pg_depend where deptype = 'e'
)
select kind, name, md5(detail) as hash, detail from (
  select 'table' as kind, c.relname as name,
         'rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity as detail
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and c.oid not in (select objid from ext)
  union all
  select 'column', c.relname || '.' || a.attname,
         format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v') and a.attnum > 0 and not a.attisdropped and c.oid not in (select objid from ext)
  union all
  select 'constraint', c.relname || '.' || k.conname, pg_get_constraintdef(k.oid)
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.oid not in (select objid from ext)
  union all
  select 'index', i.indexname, i.indexdef from pg_indexes i
   where i.schemaname = 'public' and i.tablename not in ('spatial_ref_sys')
  union all
  select 'policy', p.schemaname || '.' || p.tablename || '.' || p.policyname,
         p.cmd || ' roles=' || p.roles::text || ' using=' || coalesce(p.qual, '') || ' check=' || coalesce(p.with_check, '')
    from pg_policies p where p.schemaname in ('public', 'storage')
  union all
  select 'function', p.oid::regprocedure::text,
         'definer=' || p.prosecdef || ' config=' || coalesce(p.proconfig::text, '') || ' returns=' || pg_get_function_result(p.oid)
         || ' anon=' || has_function_privilege('anon', p.oid, 'execute') || ' auth=' || has_function_privilege('authenticated', p.oid, 'execute')
         || ' body=' || md5(replace(coalesce(p.prosrc, ''), chr(13), ''))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.oid not in (select objid from ext)
  union all
  select 'trigger', c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and not t.tgisinternal
  union all
  select 'view', c.relname, coalesce(c.reloptions::text, '') || ' ' || md5(pg_get_viewdef(c.oid))
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v' and c.oid not in (select objid from ext)
  union all
  select 'enum', t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder)
    from pg_type t join pg_enum e on e.enumtypid = t.oid join pg_namespace n on n.oid = t.typnamespace
   where n.nspname = 'public' group by t.typname
  union all
  select 'grant', c.relname || ' ' || r.role,
         concat_ws(',', case when has_table_privilege(r.role, c.oid, 'select') then 'select' end, case when has_table_privilege(r.role, c.oid, 'insert') then 'insert' end,
                   case when has_table_privilege(r.role, c.oid, 'update') then 'update' end, case when has_table_privilege(r.role, c.oid, 'delete') then 'delete' end)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace, (values ('anon'), ('authenticated')) r(role)
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v') and c.oid not in (select objid from ext)
  union all
  select 'bucket', b.id, 'public=' || b.public || ' limit=' || coalesce(b.file_size_limit::text, '') || ' types=' || coalesce(b.allowed_mime_types::text, '')
    from storage.buckets b
  union all
  select 'extension', e.extname, '' from pg_extension e
) x
order by kind, name;
