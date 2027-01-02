-- Test Lab only (run after seed_fake.sql, through scripts/lab/guard.sh): puts script payloads into
-- every free-text field a person can type (names, labels, notes, bios, reviews, assistant
-- messages, application answers...), in a few rows of every table, so the admin console and the
-- public pages can be checked for script injection (apps/web/e2e-xss/xss.spec.ts).
-- Every payload contains "gobertxss" so the test can prove the text is shown, as text.
-- Reviews may be missing in the fake data set: add some first, so they get payloads too.
insert into reviews (kind, ref_id, provider_id, author, author_name, stars, comment)
select 'trip', b.id, b.provider_id, b.passenger_user, 'gobertxss"><img src=x onerror=alert(6)>', 1, 'gobertxss<img src=x onerror=alert(7)>'
  from bookings b where b.status = 'completed' and b.provider_id is not null
 order by b.created_at desc limit 5
on conflict do nothing;
-- Incidents (0028): an open SOS (the console alarm shows on every page) and a dispute with a note.
insert into incidents (kind, booking_id, provider_id, reporter, reporter_side, description, priority, lat, lng)
select k.kind, b.id, b.provider_id, b.passenger_user, 'customer', k.descr, k.prio, 4.5786, 13.6846
  from (select * from bookings where passenger_user is not null and provider_id is not null order by created_at desc limit 1) b,
       (values ('sos', 'SOS', 'urgent'), ('dispute', 'gobertxss<img src=x onerror=alert(8)>', 'normal')) k(kind, descr, prio);
insert into incident_notes (incident_id, body)
select id, 'gobertxss<svg onload=alert(9)>' from incidents where kind = 'dispute' limit 1;

do $$
declare
  c record;
  n int := 0;
  payloads text[] := array[
    'gobertxss<img src=x onerror=alert(1)>',
    '"><svg onload=alert(2)>gobertxss',
    'gobertxss</script><script>alert(3)</script>',
    'gobertxss'' onmouseover=''alert(4)',
    'javascript:alert(5)//gobertxss'];
begin
  if exists (select 1 from auth.users where email not like '%@example.test' and email is not null) then
    raise exception 'refusing: this database has accounts that are not fake';
  end if;
  for c in
    select cl.relname as t, a.attname as col, row_number() over () as i
      from pg_attribute a join pg_class cl on cl.oid = a.attrelid join pg_namespace ns on ns.oid = cl.relnamespace
     where ns.nspname = 'public' and cl.relkind = 'r' and a.attnum > 0 and not a.attisdropped
       and format_type(a.atttypid, null) in ('text', 'character varying')
       and a.attname ~ '(name|label|bio|comment|note|instruction|description|title|message|content|reason|brand|model|plate|color|address|question|answer|body|prompt|summary)'
       and cl.relname not in ('spatial_ref_sys', 'rate_limits', 'audit_log')
  loop
    begin
      execute format('update public.%I set %I = %L where ctid in (select ctid from public.%I order by ctid limit 5)',
                     c.t, c.col, payloads[1 + c.i % array_length(payloads, 1)], c.t);
      n := n + 1;
    exception when others then
      raise notice 'skipped %.% (%)', c.t, c.col, sqlerrm;
    end;
  end loop;
  -- Structured fields shown in the console.
  update providers set vehicle = vehicle || jsonb_build_object('brand', payloads[1], 'model', payloads[2], 'plate', payloads[3])
   where kind = 'rider' and ctid in (select ctid from providers where kind = 'rider' order by ctid limit 5);
  update providers set business = business || jsonb_build_object('name', payloads[2]), bio = payloads[4]
   where kind = 'business' and ctid in (select ctid from providers where kind = 'business' order by ctid limit 5);
  update providers set display_name = payloads[1], verification_status = 'pending'
   where id in (select id from providers where kind = 'rider' order by display_name limit 3);
  update parcels set pickup = pickup || jsonb_build_object('label', payloads[2]), dropoff = dropoff || jsonb_build_object('label', payloads[3])
   where ctid in (select ctid from parcels order by created_at desc limit 5);
  -- The newest accounts too: the users page lists them first.
  update profiles set full_name = payloads[1 + (ascii(right(user_id::text, 1)) % 5)], created_at = now() + interval '1 hour'
   where user_id in (select user_id from profiles where role = 'passenger' order by created_at desc limit 5);
  raise notice 'payloads planted in % text columns', n;
end $$;

