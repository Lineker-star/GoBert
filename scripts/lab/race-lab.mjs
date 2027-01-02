// Test Lab, Phase 7: race conditions over the real API (PostgREST) of a local Supabase.
//
//   node scripts/lab/race-lab.mjs            (env from `supabase status -o env`: SUPABASE_URL, ANON_KEY, JWT_SECRET, DB_URL)
//
// Every check fires 50 requests at the same moment and is repeated ROUNDS times (default 20):
//   A. 50 riders accept the same trip             -> exactly 1 wins, the trip has that rider
//   B. a double tap (x50) on "complete"            -> completed once, one commission, earnings counted once
//   C. one rider accepts 50 different trips         -> exactly 1
//   D. 50 identical requests (same key) for a trip, a parcel and a rental -> one of each
//   E. 50 different requests from one customer      -> at most 2 open requests (the limit), never more
//   F. a business confirms 50 requests for the same car and day -> exactly 1 confirmed
//   G. 50 wrong delivery codes at once              -> 5 attempts counted, never delivered;
//      then 50 right codes at once                  -> delivered once, one commission
//   H. 50 reviews of the same trip at once          -> one review
// After every round the database must hold: 0 rider or customer with two active trips, 0 overlapping
// rentals, fares equal to the quoted price, every commission exactly 10 % (the lab rate), and a
// ledger that sums to zero with every transaction balanced. No answer may be a server error.
// Writes lab-out/race-report.json. Exit code 1 on any failed check.
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const API = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.ANON_KEY;
const JWT_SECRET = process.env.JWT_SECRET;
const DB = process.env.DB_URL;
const ROUNDS = Number(process.env.ROUNDS ?? 20);
const N = 50;
if (!API || !ANON || !JWT_SECRET || !DB) throw new Error("SUPABASE_URL, ANON_KEY, JWT_SECRET and DB_URL are required");
for (const u of [API, DB]) {
  const host = u.replace(/^[a-z]+:\/\//i, "").replace(/^[^@/]*@/, "").replace(/[:/?].*$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`not a local target: ${host}`);
}

let failed = 0;
let passed = 0;
const report = { rounds: ROUNDS, parallel: N, checks: [], statuses: {} };
function check(ok, name, detail = "") {
  report.checks.push({ name, ok, detail });
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}${detail ? `  (${detail})` : ""}`);
  }
  return ok;
}

const sql = (q) => execFileSync("psql", [DB, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8" }).trim();
const one = (q) => sql(q).split("\n")[0];

const b64u = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
function token(sub) {
  const head = b64u({ alg: "HS256", typ: "JWT" });
  const body = b64u({ aud: "authenticated", role: "authenticated", sub, iat: now() - 10, exp: now() + 7200, is_anonymous: false, aal: "aal1", session_id: crypto.randomUUID() });
  return `${head}.${body}.${crypto.createHmac("sha256", JWT_SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
async function rpc(name, args, tok = ANON) {
  try {
    const res = await fetch(`${API}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: ANON, Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    report.statuses[res.status] = (report.statuses[res.status] ?? 0) + 1;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, json, text };
  } catch (e) {
    report.statuses[0] = (report.statuses[0] ?? 0) + 1;
    return { status: 0, json: null, text: String(e) };
  }
}
/** Fires all the calls at the same moment. */
const burst = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));
const no5xx = (rs, name) => check(rs.every((r) => r.status > 0 && r.status < 500), `${name}: no server error`, [...new Set(rs.map((r) => r.status))].join(","));

// ---------------------------------------------------------------- the cast (created here, all fake)
const PICK = { lat: 4.5776, lng: 13.6848, label: "Race pickup" };
const DROP = { lat: 4.5895, lng: 13.6963, label: "Race drop-off" };
sql(`do $$ begin
  if exists (select 1 from auth.users where email is not null and email not like '%@example.test' and email not like '%@gobert.test') then
    raise exception 'real-looking accounts present: refusing';
  end if;
end $$;
insert into auth.users (instance_id, id, aud, role, email, phone, is_anonymous, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', k || i || '@example.test',
       '2376200' || case k when 'race-c' then '1' when 'race-r' then '2' else '3' end || lpad(i::text, 4, '0'), false, now(), now()
  from (select 'race-c' k, generate_series(1, ${N + 10}) i union all select 'race-r', generate_series(1, ${N + 10}) union all select 'race-b', 1) x
on conflict do nothing;
insert into profiles (user_id, role, provider_kind, full_name, phone, email)
select id, case when email like 'race-c%' then 'passenger' else 'provider' end::user_role,
       case when email like 'race-r%' then 'rider' when email like 'race-b%' then 'business' end::provider_kind,
       'Race ' || split_part(email, '@', 1), '+' || phone, email
  from auth.users where email like 'race-%@example.test'
on conflict (user_id) do nothing;
insert into providers (owner_user_id, profile_id, kind, display_name, verification_status, phone, city_name, lat, lng, is_online, last_seen_at,
                       vehicle, services, service, business)
select u.id, p.id, case when u.email like 'race-b%' then 'business' else 'rider' end::provider_kind, 'Race ' || split_part(u.email, '@', 1), 'approved',
       '+' || u.phone, 'Bertoua', ${PICK.lat}, ${PICK.lng}, u.email like 'race-r%', now(),
       case when u.email like 'race-r%' then '{"type":"moto","brand":"Race","model":"R","plate":"RC 000 AA","color":"Noir"}'::jsonb end,
       case when u.email like 'race-b%' then array['rent'] else array['moto', 'express'] end,
       case when u.email like 'race-b%' then 'rent' else 'moto' end,
       case when u.email like 'race-b%' then '{"name":"Race Rentals","type":"car_rental"}'::jsonb end
  from auth.users u join profiles p on p.user_id = u.id
 where (u.email like 'race-r%@example.test' or u.email like 'race-b%@example.test')
   and not exists (select 1 from providers x where x.owner_user_id = u.id);
insert into rental_vehicles (provider_id, type, brand, model, plate, seats, price_per_hour_xaf, price_per_day_xaf, with_driver, deposit_xaf)
select id, 'car', 'Race', 'Car', 'RC 999 ZZ', 5, 3000, 20000, false, 50000 from providers
 where display_name = 'Race race-b1' and not exists (select 1 from rental_vehicles v where v.provider_id = providers.id);
-- The lab commission rate (production starts at 0 %): 10 %, no debt limit in the way.
update finance_settings set commission_pct = 10, debt_limit_xaf = 10000000;`);

const ids = (prefix) => sql(`select u.id from auth.users u where u.email like '${prefix}%@example.test' order by length(u.email), u.email`).split("\n");
const CUST = ids("race-c");
const RIDERS = ids("race-r");
const BIZ = ids("race-b")[0];
const VEHICLE = one(`select v.id from rental_vehicles v join providers p on p.id = v.provider_id where p.owner_user_id = '${BIZ}'`);
const providerOf = (uid) => one(`select id from providers where owner_user_id = '${uid}'`);
const T = Object.fromEntries([...CUST, ...RIDERS, BIZ].map((u) => [u, token(u)]));
check(CUST.length >= N + 10 && RIDERS.length >= N + 10 && !!VEHICLE, "setup: 60 customers, 60 riders, 1 business with a car");

// Between rounds: everyone free, online, at the pickup; limits reset (lab only).
function resetRound() {
  sql(`update bookings set status = 'cancelled' where status in ('requested', 'accepted', 'arriving', 'in_progress');
       update parcels set status = 'cancelled' where status in ('requested', 'accepted', 'in_transit');
       update providers set is_online = kind = 'rider', last_seen_at = now(), lat = ${PICK.lat}, lng = ${PICK.lng}, verification_status = 'approved'
        where display_name like 'Race race-%';
       delete from rate_limits;`);
}
async function quote() {
  const r = await rpc("quote_trip", { p_plat: PICK.lat, p_plng: PICK.lng, p_dlat: DROP.lat, p_dlng: DROP.lng, p_vtype: "moto", p_distance_m: 2300 });
  if (r.status !== 200) throw new Error(`quote_trip ${r.status} ${r.text}`);
  return r.json;
}
const trip = (cust, q, key = null) =>
  rpc("create_trip_quoted", { p_quote: q.quote_id, p_pickup: PICK, p_dropoff: DROP, p_vtype: "moto", p_client_key: key }, T[cust]);

// ---------------------------------------------------------------- rounds
for (let round = 1; round <= ROUNDS; round++) {
  resetRound();
  const q = await quote();
  const tag = `round ${round}`;

  // A. 50 riders, one trip.
  const cA = CUST[0];
  const tA = await trip(cA, q);
  check(tA.status === 200 && tA.json?.fare_estimate_xaf === q.total_xaf, `${tag} A: the trip costs exactly the quoted price`, `${tA.status} ${tA.json?.fare_estimate_xaf} vs ${q.total_xaf}`);
  const idA = tA.json?.id;
  const rA = await burst(N, (i) => rpc("accept_trip", { p_id: idA }, T[RIDERS[i]]));
  no5xx(rA, `${tag} A`);
  const winners = rA.map((r, i) => (r.json === true ? i : -1)).filter((i) => i >= 0);
  check(winners.length === 1, `${tag} A: exactly 1 of 50 riders wins`, `${winners.length} winners`);
  const winner = RIDERS[winners[0]];
  check(one(`select provider_id from bookings where id = '${idA}'`) === providerOf(winner), `${tag} A: the trip belongs to the winner`);

  // B. double tap on complete.
  const before = one(`select trips_completed || ':' || earnings_xaf from providers where owner_user_id = '${winner}'`).split(":").map(Number);
  await rpc("start_trip", { p_id: idA, p_pin: one(`select pin from private.trip_pins where booking_id = '${idA}'`) }, T[winner]);
  const rB = await burst(N, () => rpc("set_trip_status", { p_id: idA, p_status: "completed" }, T[winner]));
  no5xx(rB, `${tag} B`);
  check(rB.filter((r) => r.json === true).length === 1, `${tag} B: 50 taps on "complete", completed once`);
  const after = one(`select trips_completed || ':' || earnings_xaf from providers where owner_user_id = '${winner}'`).split(":").map(Number);
  check(after[0] === before[0] + 1 && after[1] === before[1] + q.total_xaf, `${tag} B: trip and earnings counted once`, `${before} -> ${after}`);
  check(one(`select count(*) from ledger_entries where ref_id = '${idA}'`) === "2", `${tag} B: one commission (2 entries)`);

  // H. 50 reviews of that trip.
  const rH = await burst(N, (i) => rpc("rate_trip", { p_id: idA, p_stars: 1 + (i % 5) }, T[cA]));
  no5xx(rH, `${tag} H`);
  check(one(`select count(*) from reviews where ref_id = '${idA}'`) === "1", `${tag} H: 50 reviews at once, one review stored`);

  // C. one rider, 50 trips.
  resetRound();
  const tC = await burst(N, (i) => trip(CUST[1 + i], q));
  check(tC.every((r) => r.status === 200), `${tag} C: 50 customers book`, [...new Set(tC.map((r) => r.status))].join(","));
  const rider = RIDERS[N];
  const rC = await burst(N, (i) => rpc("accept_trip", { p_id: tC[i].json?.id }, T[rider]));
  no5xx(rC, `${tag} C`);
  check(rC.filter((r) => r.json === true).length === 1, `${tag} C: one rider accepting 50 trips gets exactly 1`);

  // D. 50 identical requests (same key).
  resetRound();
  const cD = CUST[N + 1];
  const key = crypto.randomUUID();
  const rD = await burst(N, () => trip(cD, q, key));
  no5xx(rD, `${tag} D trip`);
  check(new Set(rD.map((r) => r.json?.id)).size === 1 && rD.every((r) => r.status === 200), `${tag} D: 50 identical bookings -> same answer`);
  check(one(`select count(*) from bookings where client_key = '${key}'`) === "1", `${tag} D: one trip stored`);
  const pkey = crypto.randomUUID();
  const parcel = { sender_name: "Race S", sender_phone: "+237620000001", receiver_name: "Race R", receiver_phone: "+237620000002", pickup: PICK, dropoff: DROP, size: "small", client_key: pkey };
  const rDp = await burst(N, () => rpc("create_parcel", { x: parcel }, T[cD]));
  no5xx(rDp, `${tag} D parcel`);
  check(one(`select count(*) from parcels where client_key = '${pkey}'`) === "1" && new Set(rDp.map((r) => r.json?.id)).size === 1, `${tag} D: one parcel stored`);
  const day = new Date(Date.now() + (60 + round) * 86_400_000).toISOString().slice(0, 10);
  const rkey = crypto.randomUUID();
  const rDr = await burst(N, () => rpc("create_rental_request", { p_vehicle: VEHICLE, p_name: "Race", p_phone: "+237620000003", p_start: day, p_end: day, p_with_driver: false, p_client_key: rkey }, T[cD]));
  no5xx(rDr, `${tag} D rental`);
  check(one(`select count(*) from rental_requests where client_key = '${rkey}'`) === "1" && new Set(rDr.map((r) => r.json?.id)).size === 1, `${tag} D: one rental request stored`);

  // E. 50 different requests from one customer.
  resetRound();
  const cE = CUST[N + 2];
  const rE = await burst(N, () => trip(cE, q, crypto.randomUUID()));
  no5xx(rE, `${tag} E`);
  const open = Number(one(`select count(*) from bookings b join auth.users u on u.id = b.passenger_user where u.id = '${cE}' and b.status = 'requested'`));
  check(open <= 2 && rE.filter((r) => r.status === 200).length === open, `${tag} E: 50 different requests, at most 2 open`, `${open} open`);

  // F. 50 requests for the same car and day, all confirmed at once.
  resetRound();
  const fday = new Date(Date.now() + (200 + round) * 86_400_000).toISOString().slice(0, 10);
  const rFr = await burst(N, (i) => rpc("create_rental_request", { p_vehicle: VEHICLE, p_name: "Race", p_phone: "+237620000004", p_start: fday, p_end: fday, p_with_driver: false }, T[CUST[i]]));
  check(rFr.every((r) => r.status === 200), `${tag} F: 50 customers ask for the car`, [...new Set(rFr.map((r) => r.status))].join(","));
  const rF = await burst(N, (i) => rpc("respond_rental", { p_id: rFr[i].json?.id, p_confirm: true }, T[BIZ]));
  no5xx(rF, `${tag} F`);
  check(rF.filter((r) => r.json === true).length === 1, `${tag} F: exactly 1 of 50 confirmed`);

  // G. delivery codes.
  resetRound();
  const cG = CUST[N + 3];
  const courier = RIDERS[N + 1];
  const pG = await rpc("create_parcel", { x: { ...parcel, client_key: crypto.randomUUID() } }, T[cG]);
  const idG = pG.json?.id;
  await rpc("accept_parcel", { p_id: idG }, T[courier]);
  await rpc("pickup_parcel", { p_id: idG }, T[courier]);
  const rGw = await burst(N, () => rpc("deliver_parcel", { p_id: idG, p_otp: "0000" }, T[courier]));
  no5xx(rGw, `${tag} G wrong`);
  check(one(`select otp_attempts || ':' || status from parcels where id = '${idG}'`) === "5:in_transit", `${tag} G: 50 wrong codes -> 5 attempts, not delivered`);
  const renewed = await rpc("renew_parcel_code", { p_id: idG }, T[cG]);
  const code = renewed.json?.otp;
  const before2 = Number(one(`select earnings_xaf from providers where owner_user_id = '${courier}'`));
  const rGr = await burst(N, () => rpc("deliver_parcel", { p_id: idG, p_otp: code }, T[courier]));
  no5xx(rGr, `${tag} G right`);
  check(rGr.filter((r) => r.json === true).length === 1, `${tag} G: 50 right codes -> delivered once`);
  const fare = Number(one(`select fare_xaf from parcels where id = '${idG}'`));
  check(Number(one(`select earnings_xaf from providers where owner_user_id = '${courier}'`)) === before2 + fare, `${tag} G: earnings counted once`);
  check(one(`select count(*) from ledger_entries where ref_id = '${idG}'`) === "2", `${tag} G: one commission`);

  // Invariants.
  check(one(`select count(*) from (select provider_id from bookings where status in ('accepted','arriving','in_progress') group by 1 having count(*) > 1) x`) === "0",
    `${tag}: 0 riders with two active trips`);
  check(one(`select count(*) from (select passenger_user from bookings where status in ('accepted','arriving','in_progress') group by 1 having count(*) > 1) x`) === "0",
    `${tag}: 0 customers with two active trips`);
  check(one(`select count(*) from rental_requests a join rental_requests b on a.vehicle_id = b.vehicle_id and a.id < b.id
               where a.status in ('confirmed','active') and b.status in ('confirmed','active') and a.start_date <= b.end_date and a.end_date >= b.start_date`) === "0",
    `${tag}: 0 overlapping rentals`);
  check(one(`select count(*) from bookings where status = 'completed' and fare_final_xaf is distinct from fare_estimate_xaf and created_at > now() - interval '1 day'`) === "0",
    `${tag}: every completed fare equals its quote`);
  check(one(`select count(*) from ledger_entries e where e.kind = 'commission' and e.account = 'rider' and e.amount_xaf <> round(
               coalesce((select fare_final_xaf from bookings where id = e.ref_id), (select fare_xaf from parcels where id = e.ref_id),
                        (select total_xaf from rental_requests where id = e.ref_id)) * 0.10)`) === "0",
    `${tag}: every commission is exactly 10 %`);
  check(one(`select coalesce(sum(amount_xaf), 0) from ledger_entries`) === "0", `${tag}: the ledger sums to zero`);
  check(one(`select count(*) from (select tx_id from ledger_entries group by tx_id having sum(amount_xaf) <> 0) x`) === "0", `${tag}: every ledger transaction balances`);
  console.log(`${tag}: ${failed === 0 ? "ok" : `${failed} failures so far`}`);
}

report.summary = { passed, failed, ledger: one(`select count(*) || ' entries, sum ' || coalesce(sum(amount_xaf), 0) from ledger_entries`) };
fs.mkdirSync("lab-out", { recursive: true });
fs.writeFileSync("lab-out/race-report.json", JSON.stringify(report, null, 2));
console.log(`\n${passed} passed, ${failed} failed over ${ROUNDS} rounds of ${N} parallel requests; HTTP statuses ${JSON.stringify(report.statuses)}; ledger ${report.summary.ledger}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Race lab\n\n${passed} checks passed, ${failed} failed, ${ROUNDS} rounds of ${N} parallel requests.\n\nHTTP statuses: \`${JSON.stringify(report.statuses)}\` · ledger: ${report.summary.ledger}\n`);
}
process.exit(failed ? 1 : 0);
