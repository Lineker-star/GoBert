-- GoBert assistant without an AI provider: a full-text search over ai_knowledge, plus live prices.
--
-- Until now the web assistant only worked through a demo route (/api/mock/assistant), which is
-- switched off in production, so every visitor saw "I'm offline". match_knowledge() needs an
-- embedding that only an AI provider can compute. search_knowledge() needs none: it uses
-- Postgres full-text search (french and english configurations, accents folded) and answers
-- price questions with estimate_trip(), so prices always follow the admin's pricing rules.
--
--   search_knowledge(p_query text, p_locale text default 'fr', p_limit int default 3)
--     returns table (title text, content text, language text, score real)
--   * callable by visitors (anon) and signed-in users; SECURITY DEFINER, fixed search_path
--   * read-only (STABLE); input capped at 300 characters, at most 5 rows
--   * respects the admin switch: when the latest ai_settings row says enabled = false it
--     returns no rows (the page then shows its built-in answers and the human contact)
--
-- Also adds public product facts as knowledge rows in French and English (taken from the web
-- app's own texts, apps/web/messages/*.json; no prices: those come from estimate_trip). Rows
-- are only added when no row with the same title and language exists. embedding stays null
-- (match_knowledge() sorts them last).
--
-- Additive and idempotent: no existing table, column, row or function is changed.
-- Undo, if ever needed:
--   drop function if exists public.search_knowledge(text, text, int);
--   drop function if exists public.assistant_prices(text);
--   drop function if exists public.assistant_tsquery(regconfig, text);
--   drop function if exists public.assistant_fold(text);
--   delete from public.ai_knowledge where embedding is null and (title, language) in (
--     ('Réserver une course', 'fr'), ('Book a ride', 'en'), ('Devenir rider', 'fr'), ('Become a rider', 'en'),
--     ('Sécurité et urgence', 'fr'), ('Safety and emergencies', 'en'), ('Paiement', 'fr'), ('Payment', 'en'),
--     ('Livraison express', 'fr'), ('Express delivery', 'en'), ('Location de véhicules', 'fr'), ('Vehicle rental', 'en'),
--     ('Contacter le support', 'fr'), ('Contact support', 'en'), ('À propos de GoBert', 'fr'), ('About GoBert', 'en'));

-- Lower case without accents or apostrophes, so "Coûte", "coute" and "l'appli" all match.
create or replace function public.assistant_fold(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select lower(translate(coalesce(p, ''),
    'àáâãäåÀÁÂÃÄÅçÇèéêëÈÉÊËìíîïÌÍÎÏñÑòóôõöÒÓÔÕÖùúûüÙÚÛÜýÿÝœŒ''’',
    'aaaaaaaaaaaacceeeeeeeeiiiiiiiinnoooooooooouuuuuuuuyyyoo  '));
$$;

-- Any-word query: the question's stemmed words joined with OR (longer words also match as prefixes).
create or replace function public.assistant_tsquery(p_cfg regconfig, p_text text) returns tsquery
language sql immutable parallel safe set search_path = '' as $$
  select nullif(string_agg('''' || replace(replace(l, '\', '\\'), '''', '''''') || '''' || case when length(l) >= 4 then ':*' else '' end, ' | '), '')::tsquery
    from unnest(tsvector_to_array(to_tsvector(p_cfg, p_text))) l;
$$;

-- Typical prices for a 5 km trip, computed by estimate_trip() for every vehicle type.
create or replace function public.assistant_prices(p_locale text) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  en boolean := p_locale = 'en';
  v record;
  est jsonb;
  lines text := '';
  eta int;
  n text;
begin
  for v in select * from (values (1, 'moto', 'Moto', 'Moto'), (2, 'taxi', 'Taxi', 'Taxi'),
                                 (3, 'tricycle', 'Tricycle', 'Tricycle'), (4, 'truck', 'Camion', 'Truck')) t(i, vt, fr, en_name)
           order by i loop
    begin
      -- Bertoua centre to a point 0.0449° north (about 4.99 km in a straight line), 5 km by road.
      est := estimate_trip(4.5774, 13.6846, 4.6223, 13.6846, v.vt, 5000);
    exception when others then
      continue;
    end;
    eta := coalesce(eta, (est ->> 'eta_min')::int);
    n := regexp_replace((est ->> 'fare_estimate_xaf')::int::text, '(\d)(?=(\d{3})+$)', case when en then '\1,' else '\1 ' end, 'g');
    lines := lines || E'\n• ' || case when en then v.en_name || ': ' else v.fr || ' : ' end || n || ' FCFA';
  end loop;
  if lines = '' then
    return case when en
      then 'Prices are calculated from the distance. Your exact price is shown in FCFA before you confirm.'
      else 'Les prix sont calculés selon la distance. Le prix exact s''affiche en FCFA avant de confirmer.' end;
  end if;
  return case when en
    then 'Typical prices for a 5 km trip (about ' || eta || ' min):' || lines
         || E'\n\nYour exact price is shown in FCFA before you confirm. Pay the rider in cash, MTN MoMo or Orange Money.'
    else 'Prix indicatifs pour un trajet de 5 km (environ ' || eta || ' min) :' || lines
         || E'\n\nLe prix exact de votre trajet s''affiche en FCFA avant de confirmer. Payez le rider en espèces, MTN MoMo ou Orange Money.' end;
end $$;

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
  if not coalesce((select s.enabled from ai_settings s order by s.updated_at desc nulls last limit 1), true) then
    return;
  end if;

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

revoke execute on function public.assistant_fold(text), public.assistant_tsquery(regconfig, text),
  public.assistant_prices(text), public.search_knowledge(text, text, int) from public, anon, authenticated;
grant execute on function public.search_knowledge(text, text, int) to anon, authenticated;

-- Public product facts, in both languages (from apps/web/messages/fr.json and en.json).
insert into public.ai_knowledge (title, content, language)
select v.title, v.content, v.language
  from (values
  ('Réserver une course', 'fr',
   'Pour réserver une course ou commander un taxi : sur l''accueil, touchez « Où allez-vous ? » et choisissez votre destination ou un lieu connu. '
   || 'Choisissez le véhicule : moto (le plus rapide, 1 passager), taxi (confort, jusqu''à 4 passagers), tricycle (petites charges, 2 passagers) '
   || 'ou camion (marchandises et déménagement). Le prix s''affiche en FCFA avant de réserver. Confirmez : nous contactons les riders vérifiés '
   || 'près de vous, en général en moins d''une minute. Vous pouvez réserver en invité, sans compte, et annuler la course tant qu''elle n''a pas commencé. '
   || 'Si aucun rider n''accepte à temps, réessayez ou appelez un prestataire de l''annuaire.'),
  ('Book a ride', 'en',
   'To book a ride or get a taxi: on the home page, tap "Where to?" and choose your destination or a well-known place. '
   || 'Choose a vehicle: moto (fastest, 1 passenger), taxi (comfort, up to 4 passengers), tricycle (small loads, 2 passengers) '
   || 'or truck (goods and moving). The price is shown in FCFA before you book. Confirm: we contact verified riders near you, '
   || 'usually in less than a minute. You can book as a guest, without an account, and cancel the trip until it starts. '
   || 'If no rider accepts in time, try again or call a provider from the directory.'),
  ('Devenir rider', 'fr',
   'Pour devenir rider et inscrire votre moto, taxi, tricycle ou camion : inscrivez-vous avec votre téléphone (code SMS) et choisissez « Rider ». '
   || 'Complétez ensuite les étapes : à propos de vous, véhicule, documents (CNI, permis, carte grise, photographiés avec votre téléphone), '
   || 'services & tarifs, horaires, puis vérifier & envoyer. Un administrateur GoBert vérifie vos documents, en général en moins de 24 heures. '
   || 'Une fois approuvé, vos services deviennent visibles et réservables, et vous vous connectez quand vous voulez.'),
  ('Become a rider', 'en',
   'To become a rider and register your moto, taxi, tricycle or truck: sign up with your phone (SMS code) and choose "Rider". '
   || 'Then complete the steps: about you, vehicle, documents (ID, licence, vehicle papers, photographed with your phone), '
   || 'services & prices, working hours, then review & submit. A GoBert admin checks your documents, usually in less than 24 hours. '
   || 'Once approved, your services become visible and bookable, and you go online whenever you want.'),
  ('Sécurité et urgence', 'fr',
   'Chaque rider et chaque entreprise est vérifié par un administrateur GoBert (CNI, permis, carte grise) avant d''apparaître aux clients. '
   || 'Pendant la course, vous voyez le rider et la plaque de son véhicule, et vous pouvez partager le trajet. '
   || 'En cas d''urgence pendant la course, touchez SOS 117 dans l''application ou appelez le 117.'),
  ('Safety and emergencies', 'en',
   'Every rider and business is checked by a GoBert admin (ID, licence, vehicle papers) before customers can see them. '
   || 'During the trip you see your rider and their vehicle plate, and you can share the trip. '
   || 'In an emergency during the trip, tap SOS 117 in the app or call 117.'),
  ('Paiement', 'fr',
   'Vous payez le rider à la fin de la course : en espèces, par MTN MoMo ou par Orange Money. Le prix est affiché en FCFA avant de réserver.'),
  ('Payment', 'en',
   'You pay the rider at the end of the trip: in cash, with MTN MoMo or with Orange Money. The price is shown in FCFA before you book.'),
  ('Livraison express', 'fr',
   'GoBert Express livre vos colis : un livreur vérifié récupère le colis et le livre. Le destinataire donne un code pour confirmer la livraison.'),
  ('Express delivery', 'en',
   'GoBert Express delivers your parcels: a verified courier picks the parcel up and delivers it. The receiver gives a code to confirm delivery.'),
  ('Location de véhicules', 'fr',
   'Louez auprès d''agences vérifiées : voitures, minibus et camions, avec ou sans chauffeur, à la journée. '
   || 'Ouvrez « Location », choisissez un véhicule et envoyez votre demande.'),
  ('Vehicle rental', 'en',
   'Rent from verified agencies: cars, minibuses and trucks, with or without a driver, by the day. '
   || 'Open "Rent", choose a vehicle and send your request.'),
  ('Contacter le support', 'fr',
   'Pour parler à une personne de l''équipe GoBert (aide, problème, réclamation), écrivez à support@gobert.online.'),
  ('Contact support', 'en',
   'To talk to a person from the GoBert team (help, a problem, a complaint), write to support@gobert.online.'),
  ('À propos de GoBert', 'fr',
   'GoBert : motos, taxis, tricycles, camions, location de véhicules et livraison express, par des riders et entreprises locaux vérifiés. '
   || 'Pensé pour la 2G/3G : pages légères et mode hors ligne.'),
  ('About GoBert', 'en',
   'GoBert: motorbikes, taxis, tricycles, trucks, vehicle rental and express delivery, from verified local riders and businesses. '
   || 'Built for 2G/3G: light pages and offline mode.')
  ) as v(title, language, content)
 where not exists (select 1 from public.ai_knowledge k where k.title = v.title and k.language = v.language);
