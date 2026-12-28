-- Makes the migrations describe what production really enforces, and removes write rights that
-- nothing uses. Additive and idempotent: no table, column or row is changed or dropped.
--
-- 1. Row Level Security on 6 tables. Production already has it, only because Supabase's
--    platform event trigger (ensure_rls) switched it on automatically; a database rebuilt from
--    these files (restore, staging, Test Lab) had these tables open. Policies are unchanged.
-- 2. match_knowledge(): created by hand in production, missing from the migrations. Same
--    definition and rights as production.
-- 3. Write rights. Supabase grants INSERT/UPDATE/DELETE on every new table to the public roles,
--    and only RLS stopped the writes. Visitors (anon) lose them everywhere. Signed-in users
--    (authenticated) keep them only on tables that have a write policy (admin screens such as
--    the AI settings); everywhere else RLS already refused every write, so nothing changes for
--    the app. All writes keep going through the SECURITY DEFINER functions.
--
-- Undo, if ever needed (restores the previous rights; RLS on these tables should stay on):
--   grant insert, update, delete on all tables in schema public to anon, authenticated;
--   drop function if exists public.match_knowledge(vector, integer);

alter table if exists public.ai_conversations enable row level security;
alter table if exists public.ai_messages enable row level security;
alter table if exists public.availability enable row level security;
alter table if exists public.booking_events enable row level security;
alter table if exists public.rentals enable row level security;
alter table if exists public.sos_alerts enable row level security;

create or replace function public.match_knowledge(query_embedding vector, match_count integer default 4)
returns table (id uuid, title text, content text)
language sql stable
set search_path to 'public', 'extensions'
as $function$ select id, title, content from ai_knowledge order by embedding <=> query_embedding limit match_count; $function$;

do $$
declare t record;
begin
  for t in
    select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and c.oid not in (select objid from pg_depend where deptype = 'e')
  loop
    execute format('revoke insert, update, delete on public.%I from anon', t.relname);
    if not exists (select 1 from pg_policies p
                    where p.schemaname = 'public' and p.tablename = t.relname
                      and p.cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
                      and p.roles && array['authenticated', 'public']::name[]) then
      execute format('revoke insert, update, delete on public.%I from authenticated', t.relname);
    end if;
  end loop;
end $$;
