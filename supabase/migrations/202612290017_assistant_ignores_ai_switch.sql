-- The assistant's knowledge search no longer obeys the AI switch (Phase 2 follow-up, finding L2).
--
-- ai_settings.enabled is the admin's switch for a paid AI model. search_knowledge() uses no AI:
-- it is a full-text search over public product facts plus live prices from estimate_trip().
-- With the switch off (as in production on 29 Dec 2026, no AI key yet), visitors got only the
-- page's built-in answers. From now on search_knowledge() always answers; the switch keeps its
-- meaning for the AI model.
--
-- Additive: one function body replaced (same name, arguments, result, grants and settings).
-- Undo, if ever needed: re-run the search_knowledge() definition from 202612290015_assistant_search.sql.

create or replace function public.search_knowledge(p_query text, p_locale text default 'fr', p_limit int default 3)
returns table (title text, content text, language text, score real)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  q text := assistant_fold(left(coalesce(p_query, ''), 300));
  loc text := case when p_locale = 'en' then 'en' else 'fr' end;
  lim int := least(greatest(coalesce(p_limit, 3), 1), 5);
  q_fr tsquery;
  q_en tsquery;
begin
  if btrim(q) = '' then return; end if;

  -- Price questions get today's prices from the fare function, never numbers stored as text.
  if q ~ '\m(prix|tarifs?|couts?|coute|coutent|combien|cher|chere|price|prices|pricing|cost|costs|fare|fares|how much|expensive|cheap)\M' then
    return query select case when loc = 'en' then 'Prices' else 'Tarifs' end, assistant_prices(loc), loc, 1::real;
    return;
  end if;

  q_fr := assistant_tsquery('french', q);
  q_en := assistant_tsquery('english', q);
  if q_fr is null and q_en is null then return; end if;

  return query
    select r.title, r.content, r.language, r.score from (
      select k.title, k.content, coalesce(k.language, 'fr') as language,
             ts_rank(setweight(to_tsvector(c.cfg, assistant_fold(k.title)), 'A')
                     || setweight(to_tsvector(c.cfg, assistant_fold(k.content)), 'B'),
                     c.tsq)::real as score
        from ai_knowledge k
        cross join lateral (select case when k.language = 'en' then 'english'::regconfig else 'french'::regconfig end as cfg,
                                   case when k.language = 'en' then q_en else q_fr end as tsq) c
       where c.tsq is not null and coalesce(k.content, '') <> ''
    ) r
    where r.score > 0
    order by (r.language = loc) desc, r.score desc
    limit lim;
end $$;
