-- The assistant's knowledge search (migration 0015), as a visitor would call it (pgTAP).
begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

select has_function('public', 'search_knowledge', array['text', 'text', 'integer'], 'search_knowledge(text, text, int) exists');
select ok(has_function_privilege('anon', 'public.search_knowledge(text, text, int)', 'execute'), 'visitors may call search_knowledge');
select ok(has_function_privilege('authenticated', 'public.search_knowledge(text, text, int)', 'execute'), 'signed-in users may call search_knowledge');
select ok(not has_function_privilege('anon', 'public.assistant_prices(text)', 'execute')
          and not has_function_privilege('anon', 'public.assistant_tsquery(regconfig, text)', 'execute'),
  'visitors cannot call the helper functions directly');
select is((select provolatile::text from pg_proc where oid = 'public.search_knowledge(text, text, int)'::regprocedure), 's',
  'search_knowledge is STABLE, so it can never write');

create temp table before_counts as
  select (select count(*) from ai_knowledge) as knowledge;
grant select on before_counts to anon;

-- Today's moto price for the 5 km sample trip, as the fare function computes it.
create temp table moto as
  select (estimate_trip(4.5774, 13.6846, 4.6223, 13.6846, 'moto', 5000) ->> 'fare_estimate_xaf')::int as fare;
grant select on moto to anon;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

-- Prices come from estimate_trip, in both languages.
select ok((select content from search_knowledge('What are the prices?', 'en') limit 1)
            ~ ('Moto: ' || regexp_replace((select fare from moto)::text, '(\d)(?=(\d{3})+$)', '\1,', 'g') || ' FCFA'),
  'EN price question answers with the live moto price');
select ok((select content from search_knowledge('Combien coûte une course ?', 'fr') limit 1)
            ~ ('Moto : ' || regexp_replace((select fare from moto)::text, '(\d)(?=(\d{3})+$)', '\1 ', 'g') || ' FCFA'),
  'FR price question answers with the live moto price');
select ok((select content from search_knowledge('Quels sont les tarifs ?', 'fr') limit 1) ~ 'Camion : [0-9 ]+ FCFA',
  'FR price answer lists every vehicle');
select is((select title from search_knowledge('How much is a taxi?', 'en') limit 1), 'Prices', 'EN "how much" is a price question');

-- The page's suggested questions all get an answer in the visitor's language.
select is((select title from search_knowledge('Comment réserver une course ?', 'fr') limit 1), 'Réserver une course', 'FR: how to book');
select is((select title from search_knowledge('How do I book a ride?', 'en') limit 1), 'Book a ride', 'EN: how to book');
select is((select title from search_knowledge('Comment devenir rider ?', 'fr') limit 1), 'Devenir rider', 'FR: become a rider');
select is((select title from search_knowledge('How do I become a rider?', 'en') limit 1), 'Become a rider', 'EN: become a rider');
select is((select title from search_knowledge('Que faire en cas d''urgence ?', 'fr') limit 1), 'Sécurité et urgence', 'FR: emergency');
select is((select title from search_knowledge('What do I do in an emergency?', 'en') limit 1), 'Safety and emergencies', 'EN: emergency');

-- Sample answers, printed in the Test Lab log.
select diag('EN "What are the prices?" -> ' || (select content from search_knowledge('What are the prices?', 'en') limit 1));
select diag('FR "Combien coûte une course ?" -> ' || (select content from search_knowledge('Combien coûte une course ?', 'fr') limit 1));

-- Bad input is handled, never an error.
select is((select count(*) from search_knowledge('', 'fr')), 0::bigint, 'empty question: no rows');
select is((select count(*) from search_knowledge(null, null, null)), 0::bigint, 'null question: no rows');
select lives_ok($$ select * from search_knowledge(repeat('réserver une moto '' & | ! :* \ ', 2000), 'xx', 100000) $$,
  'a very long question with tsquery operators does not fail');
select ok((select count(*) from search_knowledge('moto taxi camion express location rider', 'fr', 1000)) <= 5, 'at most 5 rows');

select ok((select knowledge from before_counts) = (select count(*) from ai_knowledge),
  'searching changes nothing');

-- The AI switch is for the AI model only: with it off, the search still answers (migration 0017).
reset role;
insert into ai_settings (enabled, updated_at) values (false, now() + interval '1 day');
set local role anon;
select is((select title from search_knowledge('What are the prices?', 'en') limit 1), 'Prices',
  'with the AI switch off, the assistant still answers (prices)');
select ok((select count(*) from search_knowledge('How do I book a ride?', 'en')) > 0,
  'with the AI switch off, the assistant still answers from the knowledge rows');

select * from finish();
rollback;
