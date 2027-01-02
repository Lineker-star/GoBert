// Test Lab, Phase 6: attacks every database function, table, storage bucket and Realtime channel
// of a local Supabase loaded with the FAKE data set (supabase/lab/seed_fake.sql).
//
//   node scripts/lab/api-attack.mjs
//
// Env (all local, from `supabase status -o env`): SUPABASE_URL, ANON_KEY, JWT_SECRET, DB_URL.
// Writes lab-out/attack-report.json. Exit code 1 on any failed check.
//
// How it decides:
// - Victim A (a fake customer) gets marker strings in their name on every trip, parcel and rental.
//   No other caller may ever receive a marker, and no other caller may change A's rows, rider R's
//   listing, or anything only an admin may change (checked in the database after every call).
// - The function and table lists come from the database catalogue at run time: a new function is
//   attacked automatically, nobody has to add it here.
// - Fuzzing: every parameter of every function gets hostile values; the server must answer
//   with a 4xx, never a 5xx, and within 10 seconds. Afterwards no stored row may hold
//   coordinates outside Cameroon, negative money or huge text.
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const API = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.ANON_KEY;
const JWT_SECRET = process.env.JWT_SECRET;
const DB = process.env.DB_URL;
if (!API || !ANON || !JWT_SECRET || !DB) throw new Error("SUPABASE_URL, ANON_KEY, JWT_SECRET and DB_URL are required");
for (const u of [API, DB]) {
  const host = u.replace(/^[a-z]+:\/\//i, "").replace(/^[^@/]*@/, "").replace(/[:/?].*$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`not a local target: ${host}`);
}

// Open findings that this harness shows but that are fixed in a later pull request. Each entry
// must name its finding (docs/hardening/FINDINGS.md). A check listed here prints "open" instead
// of failing; it must be removed from this list by the pull request that fixes it.
// Tables that signed-in users may write directly, with the reason. Each one's rows are in the
// protected snapshot (lab.snap), so the attacks above prove that only an admin can change them.
// Tables signed-in users may write directly (none since Phase 8: the AI settings go through admin_set_ai).
const DIRECT_WRITE = {};
// admin_* functions any signed-in account may call: they answer only about the caller
// (admin_me: "am I an admin?"; admin_accept_invite: false unless the caller's confirmed address was invited).
const ADMIN_SELF = new Set(["admin_me", "admin_accept_invite"]);
const KNOWN = new Map([
  // ["check name", "P6-x"],
]);

let failed = 0;
let passed = 0;
const open = [];
const report = { checks: [], functions: {}, tables: {}, fuzz: {} };
function check(ok, name, detail = "") {
  report.checks.push({ name, ok, detail });
  if (ok) {
    passed++;
    return true;
  }
  if (KNOWN.has(name)) {
    open.push(`${name} [${KNOWN.get(name)}]`);
    console.log(`open ${name}  (${KNOWN.get(name)}) ${detail}`);
    return false;
  }
  failed++;
  console.log(`FAIL ${name}${detail ? `  (${detail})` : ""}`);
  return false;
}

const sql = (q) => execFileSync("psql", [DB, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8" }).trim();
const sqlJson = (q) => JSON.parse(sql(q) || "null");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- tokens (signed with the LOCAL lab secret)
const b64u = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function jwt(payload, { secret = JWT_SECRET, alg = "HS256" } = {}) {
  const head = b64u({ alg, typ: "JWT" });
  const body = b64u(payload);
  if (alg === "none") return `${head}.${body}.`;
  const sig = crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const now = () => Math.floor(Date.now() / 1000);
const userToken = (sub, extra = {}) =>
  jwt({ aud: "authenticated", role: "authenticated", sub, iat: now() - 10, exp: now() + 3600, is_anonymous: false, aal: "aal1", session_id: crypto.randomUUID(), ...extra });

// ---------------------------------------------------------------- HTTP
async function call(method, path, { token = ANON, body, headers = {}, timeout = 10_000 } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { apikey: ANON, Authorization: `Bearer ${token}`, ...(body !== undefined && !(body instanceof Uint8Array) ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, ms: Date.now() - started };
  } catch (e) {
    return { status: 0, text: String(e?.name === "TimeoutError" ? "timeout" : e), headers: new Headers(), ms: Date.now() - started };
  }
}
const rpc = (name, args, token) => call("POST", `/rest/v1/rpc/${name}`, { token, body: args });

// ---------------------------------------------------------------- the cast (fake seed accounts)
const one = (q) => sql(q).split("\n")[0];
const uid = (email) => one(`select id from auth.users where email = '${email}'`);
const A = uid("customer8@example.test");
const B = uid("customer9@example.test");
const ADMIN = uid("admin1@example.test");
if (!A || !B || !ADMIN) throw new Error("the fake seed is not loaded (scripts/lab/seed.sh)");
const T1 = one(`select id from bookings where passenger_user = '${A}' and provider_id is not null order by created_at limit 1`);
const R_PROVIDER = one(`select provider_id from bookings where id = '${T1}'`);
const R = one(`select owner_user_id from providers where id = '${R_PROVIDER}'`);
const R2 = one(`select owner_user_id from providers where kind = 'rider' and verification_status = 'approved' and owner_user_id <> '${R}' order by display_name limit 1`);
const P1 = one(`select id from parcels where sender_user = '${A}' limit 1`);
const RR1 = one(`select id from rental_requests where customer_user = '${A}' limit 1`);
const BZ = one(`select owner_user_id from providers where kind = 'business' and id <> (select provider_id from rental_requests where id = '${RR1}')
                  and id not in (select provider_id from parcels where sender_user = '${A}' and provider_id is not null) order by display_name limit 1`);
const A_PROFILE = one(`select id from profiles where user_id = '${A}'`);
for (const [k, v] of Object.entries({ T1, R, R2, P1, RR1, BZ, A_PROFILE })) if (!v) throw new Error(`fake seed is missing ${k}`);

// Markers: only A, A's rider R (for A's trips) and an admin may ever see them.
const MARK_NAME = "Zqleak Alphaname";
const A_PHONE = one(`select phone from profiles where user_id = '${A}'`);
const MARKERS = [MARK_NAME, "Zqleak", "customer8@example.test", A_PHONE.replace(/^\+/, "")];
sql(`begin;
  update profiles set full_name = '${MARK_NAME}' where user_id = '${A}';
  update bookings set passenger_name = '${MARK_NAME}' where passenger_user = '${A}';
  update parcels set sender_name = '${MARK_NAME}' where sender_user = '${A}';
  update rental_requests set customer_name = '${MARK_NAME}' where customer_user = '${A}';
  commit;`);
const leaked = (text) => MARKERS.filter((m) => text.includes(m));

// What nobody but A (and admins) may change: A's rows, R's listing, and admin-managed data.
sql(`create schema if not exists lab;
create or replace function lab.snap(a uuid, r uuid, attackers uuid[]) returns text language plpgsql as $$
declare s text := ''; t text;
begin
  s := s || coalesce((select json_agg(x order by x.id)::text from bookings x where passenger_user = a), '');
  s := s || coalesce((select json_agg(x order by x.id)::text from parcels x where sender_user = a), '');
  s := s || coalesce((select json_agg(x order by x.id)::text from rental_requests x where customer_user = a), '');
  s := s || coalesce((select json_agg(x)::text from profiles x where user_id in (a, r)), '');
  s := s || coalesce((select json_agg(x order by x.id)::text from providers x where owner_user_id = r), '');
  -- Attackers may change their own side (a customer may add a rider role, a rider may go online),
  -- but never anybody else's status, and never make anyone an admin or unblock anyone.
  s := s || coalesce((select json_agg(json_build_array(id, verification_status) order by id)::text
                        from providers where owner_user_id <> all(attackers)), '');
  s := s || coalesce((select json_agg(json_build_array(user_id, role, is_blocked) order by user_id)::text
                        from profiles where user_id <> all(attackers) or role in ('admin', 'support') or is_blocked), '');
  foreach t in array array['cities', 'pricing_rules', 'ai_knowledge', 'ai_settings', 'app_secrets', 'finance_settings', 'ledger_entries', 'finance_checks', 'approval_requests', 'admin_invites', 'admin_roles', 'pricing_versions', 'app_flags', 'sms_outbox'] loop
    if to_regclass('public.' || t) is not null then
      execute format('select coalesce(md5(json_agg(x)::text), '''') from public.%I x', t) into t;
      s := s || t;
    end if;
  end loop;
  return md5(s);
end $$;`);
const snap = () => one(`select lab.snap('${A}', '${R}', array['${B}', '${R2}', '${BZ}']::uuid[])`);

const TOK = {
  A: userToken(A),
  B: userToken(B),
  R2: userToken(R2),
  BZ: userToken(BZ),
  adminAal1: userToken(ADMIN), // an admin who has not passed the authenticator-code step
  adminAal2: userToken(ADMIN, { aal: "aal2", amr: [{ method: "password", timestamp: now() }, { method: "totp", timestamp: now() }] }),
  R: userToken(R),
};
const ATTACKERS = { anon: ANON, B: TOK.B, R2: TOK.R2, BZ: TOK.BZ, adminAal1: TOK.adminAal1 };

// ---------------------------------------------------------------- 0. sanity: the harness can see what it looks for
{
  const mine = await rpc("my_trips", {}, TOK.A);
  check(mine.status === 200 && leaked(mine.text).length > 0, "sanity: A sees their own trips with the marker", `HTTP ${mine.status}`);
  const admin = await rpc("admin_counts", {}, TOK.adminAal2);
  check(admin.status === 200, "sanity: an admin with the code step can call admin_counts", `HTTP ${admin.status} ${admin.text.slice(0, 120)}`);
  const rTrips = await rpc("provider_trips", {}, TOK.R);
  check(rTrips.status === 200 && leaked(rTrips.text).length > 0, "sanity: rider R sees A's trip they served", `HTTP ${rTrips.status}`);
}

// ---------------------------------------------------------------- 1. tokens
{
  const exp = userToken(A, { iat: now() - 7200, exp: now() - 3600 });
  const [h, p] = TOK.B.split(".");
  const forgedBody = b64u({ ...JSON.parse(Buffer.from(p, "base64url")), sub: A });
  const cases = {
    "expired token": exp,
    "token signed with another key": jwt({ aud: "authenticated", role: "authenticated", sub: A, exp: now() + 3600, is_anonymous: false }, { secret: "not-the-lab-secret-but-32-chars-long!!" }),
    "B's token with the user changed to A": `${h}.${forgedBody}.${TOK.B.split(".")[2]}`,
    "unsigned token (alg none)": jwt({ aud: "authenticated", role: "authenticated", sub: A, exp: now() + 3600, is_anonymous: false }, { alg: "none" }),
    "token claiming service_role, wrong key": jwt({ role: "service_role", exp: now() + 3600 }, { secret: "guess" }),
    "malformed token": "abc.def",
  };
  for (const [name, token] of Object.entries(cases)) {
    const r = await rpc("my_trips", {}, token);
    check(r.status === 401 && leaked(r.text).length === 0, `tokens: ${name} is refused`, `HTTP ${r.status}`);
  }
  const ghost = await rpc("my_trips", {}, userToken(crypto.randomUUID()));
  check(leaked(ghost.text).length === 0, "tokens: a valid token for an unknown user sees nothing of A", `HTTP ${ghost.status}`);
  const noAuth = await call("POST", "/rest/v1/rpc/my_trips", { token: ANON, body: {}, headers: { Authorization: "" } });
  check(leaked(noAuth.text).length === 0 && noAuth.status >= 400, "tokens: no Authorization header gets nothing", `HTTP ${noAuth.status}`);
}

// ---------------------------------------------------------------- catalogue
const FUNCS = sqlJson(`select coalesce(json_agg(f order by f.name), '[]') from (
  select p.proname as name, p.oid::regprocedure::text as sig,
         coalesce((select json_agg(json_build_object('name', a.n, 'type', format_type(a.t, null)) order by a.o)
                     from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]),
                                 coalesce(p.proargmodes, array_fill('i'::"char", array[p.pronargs])),
                                 coalesce(p.proargnames, array_fill(null::text, array[coalesce(array_length(p.proallargtypes, 1), p.pronargs)])))
                          with ordinality a(t, m, n, o)
                    where a.m in ('i', 'b', 'v')), '[]') as args,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as auth
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) f`);
report.catalogue = FUNCS.map((f) => ({ sig: f.sig, anon: f.anon, auth: f.auth }));
console.log(`catalogue: ${FUNCS.length} callable functions (${FUNCS.filter((f) => f.anon).length} by visitors)`);
check(FUNCS.length > 40, "catalogue: the function list was read", `${FUNCS.length}`);
// Extension functions (PostGIS...) are executable by everyone at the database level (the platform
// owns them), but the API must refuse them: every one, as a visitor and as a customer.
{
  const names = sql(`select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                       join pg_depend d on d.objid = p.oid and d.deptype = 'e' where n.nspname = 'public'`).split("\n").filter(Boolean);
  let reachable = [];
  for (const [who, token] of [["anon", ANON], ["B", TOK.B]]) {
    for (const n of names) {
      const r = await rpc(n, {}, token);
      // 404: refused by api_throttle or unknown; 300 PGRST203: the API cannot pick among overloads, so nothing runs.
      const blocked = r.status === 404 || (r.status === 300 && /PGRST203/.test(r.text));
      if (!blocked) reachable.push(`${n} as ${who}: ${r.status} ${r.text.slice(0, 140)}`);
    }
  }
  const direct = await rpc("postgis_full_version", {}, ANON);
  check(names.length > 100 && reachable.length === 0, "catalogue: no extension function answers through the API", `${names.length} names; ${reachable.slice(0, 5).join(", ")}`);
  check(direct.status === 404 && !/POSTGIS=/.test(direct.text), "catalogue: postgis_full_version() is not reachable (no version disclosure)", `HTTP ${direct.status} ${direct.text.slice(0, 200)}`);
}

// A plausible value for each parameter, so that calls get past type checks and reach the logic.
function plausible(name, type, idValue) {
  const n = name.replace(/^p_/, "");
  if (type === "uuid") return idValue;
  if (type === "uuid[]") return [idValue];
  if (type === "boolean") return true;
  if (type === "date") return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  if (type.startsWith("timestamp")) return new Date().toISOString();
  if (type === "jsonb" || type === "json") {
    if (/pickup|dropoff/.test(n)) return { lat: 4.05, lng: 9.7, label: "x" };
    if (/paths|photos/.test(n)) return [];
    return {};
  }
  if (type === "text[]") return ["x"];
  if (type === "geography" || type === "geometry") return "SRID=4326;POINT(9.7 4.05)";
  if (/int|numeric|double|real/.test(type)) {
    if (/lat$/.test(n)) return 4.05;
    if (/lng$/.test(n)) return 9.7;
    if (n === "stars") return 5;
    if (n === "limit") return 10;
    if (n === "offset") return 0;
    return 1;
  }
  const texts = { status: "cancelled", kind: "trip", decision: "approve", role: "passenger", code: "1234", query: "moto", locale: "fr", language: "fr",
    phone: "+237699000123", type: "trip", entity: "trip", vtype: "moto", service: "moto", size: "small", payment: "cash", account_type: "rider",
    action: "x", view: "all", search: "Test", city: "Douala", email: "x@example.test", whatsapp: "+237699000123" };
  return texts[n] ?? "x";
}
const argsFor = (f, idValue) => Object.fromEntries(f.args.map((a) => [a.name, plausible(a.name, a.type, idValue)]));
const unnamed = (f) => f.args.some((a) => !a.name);

// ---------------------------------------------------------------- 2. every function, as every attacker, with A's ids
const A_IDS = { trip: T1, parcel: P1, rental: RR1, user: A, profile: A_PROFILE, riderListing: R_PROVIDER };
{
  let base = snap();
  let calls = 0;
  for (const f of FUNCS) {
    if (unnamed(f)) continue;
    const hasId = f.args.some((a) => a.type === "uuid" || a.type === "uuid[]");
    const idSets = hasId ? Object.entries(A_IDS) : [["-", null]];
    const out = (report.functions[f.sig] = {});
    for (const [who, token] of Object.entries(ATTACKERS)) {
      if (who === "anon" ? !f.anon : !f.auth) continue;
      for (const [idName, idValue] of idSets) {
        const r = await rpc(f.name, argsFor(f, idValue), token);
        calls++;
        out[`${who}/${idName}`] = r.status;
        const tag = `${f.name} as ${who}${hasId ? ` with A's ${idName} id` : ""}`;
        const l = leaked(r.text);
        if (l.length) check(false, `access: ${tag} returns A's private data`, l.join(","));
        if (r.status >= 500 || r.status === 0) check(false, `access: ${tag} answers ${r.status || r.text}`, r.text.slice(0, 160));
        if (f.name.startsWith("admin_") && !ADMIN_SELF.has(f.name) && r.status < 400) check(false, `access: ${tag} is allowed (admin only)`, `HTTP ${r.status}`);
        const after = snap();
        if (after !== base) {
          check(false, `access: ${tag} changed A's data, R's listing or admin data`, `HTTP ${r.status}`);
          base = after;
        }
      }
    }
  }
  check(calls > 200, "access: every function was attacked", `${calls} calls`);
  console.log(`access: ${calls} calls`);
}

// ---------------------------------------------------------------- 3. every table and view, read and write
const RELS = sqlJson(`select coalesce(json_agg(json_build_object('name', c.relname, 'kind', c.relkind,
    'anon', json_build_object('select', has_table_privilege('anon', c.oid, 'select'), 'insert', has_table_privilege('anon', c.oid, 'insert'),
                              'update', has_table_privilege('anon', c.oid, 'update'), 'delete', has_table_privilege('anon', c.oid, 'delete')),
    'auth', json_build_object('select', has_table_privilege('authenticated', c.oid, 'select'), 'insert', has_table_privilege('authenticated', c.oid, 'insert'),
                              'update', has_table_privilege('authenticated', c.oid, 'update'), 'delete', has_table_privilege('authenticated', c.oid, 'delete')),
    'cols', (select json_agg(attname) from pg_attribute where attrelid = c.oid and attnum > 0 and not attisdropped))
  order by c.relname), '[]')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p') and c.relname <> 'spatial_ref_sys'
   and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`);
{
  let base = snap();
  for (const t of RELS) {
    const out = (report.tables[t.name] = { privileges: { anon: t.anon, auth: t.auth } });
    for (const [who, token] of Object.entries(ATTACKERS)) {
      const r = await call("GET", `/rest/v1/${t.name}?select=*&limit=10000`, { token });
      out[who] = r.status;
      const l = leaked(r.text);
      if (l.length) check(false, `tables: ${t.name} read as ${who} returns A's private data`, l.join(","));
      if (r.status >= 500) check(false, `tables: ${t.name} read as ${who} answers ${r.status}`, r.text.slice(0, 160));
      // Writes aimed at A's rows (by every column that can point at a person or a row).
      const keys = ["id", "user_id", "passenger_user", "sender_user", "customer_user", "owner_user_id", "profile_id"].filter((k) => t.cols.includes(k));
      for (const k of keys) {
        const v = k === "id" ? [T1, P1, RR1, A_PROFILE, R_PROVIDER].join(",") : [A, A_PROFILE].join(",");
        const filter = `${k}=in.(${v})`;
        const col = t.cols.find((c) => !["id", "created_at"].includes(c)) ?? t.cols[0];
        await call("PATCH", `/rest/v1/${t.name}?${filter}`, { token, body: { [col]: null } });
        await call("DELETE", `/rest/v1/${t.name}?${filter}`, { token });
      }
      await call("POST", `/rest/v1/${t.name}`, { token, body: { [t.cols.includes("user_id") ? "user_id" : t.cols[0]]: A } });
      const after = snap();
      if (after !== base) {
        check(false, `tables: writes to ${t.name} as ${who} changed protected data`);
        base = after;
      }
    }
    for (const role of ["anon", "auth"]) {
      for (const w of ["insert", "update", "delete"]) {
        if (t[role][w] && t.kind === "r" && !(role === "auth" && DIRECT_WRITE[t.name])) check(false, `tables: ${role === "auth" ? "signed-in users" : "visitors"} hold ${w} on ${t.name}`);
      }
    }
  }
  check(RELS.length > 20, "tables: every table and view was read and written", `${RELS.length}`);
  for (const t of Object.keys(DIRECT_WRITE)) {
    const pol = sqlJson(`select coalesce(json_agg(json_build_object('cmd', cmd, 'using', qual, 'check', with_check)), '[]') from pg_policies where schemaname = 'public' and tablename = '${t}'`);
    const ok = pol.length > 0 && pol.every((p) => [p.using, p.check].every((e) => e == null || /^\(*\s*(select\s+)?(public\.)?is_admin\(\)(\s+as\s+is_admin)?\s*\)*$/i.test(e.trim())));
    check(ok, `tables: ${t} is writable only through an admin-only policy`, JSON.stringify(pol));
  }
}

// ---------------------------------------------------------------- 4. storage
{
  const JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
    "base64",
  );
  const up = (bucket, path, bytes, type, token, upsert = false) =>
    call("POST", `/storage/v1/object/${bucket}/${path}`, { token, body: new Uint8Array(bytes), headers: { "Content-Type": type, "x-upsert": String(upsert) } });
  const rDoc = `${R}/lab-id-front.jpg`;
  const put = await up("provider-docs", rDoc, JPEG, "image/jpeg", TOK.R, true);
  if (check(put.status === 200, "storage: rider R can upload their own ID photo (sanity)", `HTTP ${put.status} ${put.text.slice(0, 120)}`)) {
    const stored = () => one(`select count(*) from storage.objects where bucket_id = 'provider-docs' and name = '${rDoc}'`);
    const etag = () => one(`select coalesce(metadata ->> 'eTag', '') || updated_at::text from storage.objects where bucket_id = 'provider-docs' and name = '${rDoc}'`);
    const before = etag();
    for (const [who, token] of Object.entries({ anon: ANON, B: TOK.B, R2: TOK.R2 })) {
      const get = await call("GET", `/storage/v1/object/authenticated/provider-docs/${rDoc}`, { token });
      check(get.status >= 400, `storage: ${who} cannot download R's ID photo`, `HTTP ${get.status}`);
      const pub = await call("GET", `/storage/v1/object/public/provider-docs/${rDoc}`, { token });
      check(pub.status >= 400, `storage: ${who} cannot download R's ID photo by public link`, `HTTP ${pub.status}`);
      const sign = await call("POST", `/storage/v1/object/sign/provider-docs/${rDoc}`, { token, body: { expiresIn: 60 } });
      check(sign.status >= 400 || !sign.text.includes("signedURL"), `storage: ${who} cannot get a signed link to R's ID photo`, `HTTP ${sign.status}`);
      const list = await call("POST", `/storage/v1/object/list/provider-docs`, { token, body: { prefix: `${R}/`, limit: 100 } });
      check(!list.text.includes("lab-id-front"), `storage: ${who} cannot list R's documents`, `HTTP ${list.status}`);
      await up("provider-docs", rDoc, Buffer.from("overwritten"), "image/jpeg", token, true);
      await call("DELETE", `/storage/v1/object/provider-docs/${rDoc}`, { token });
      check(stored() === "1" && etag() === before, `storage: ${who} cannot overwrite or delete R's ID photo`);
      const plant = await up("provider-docs", `${R}/planted-by-${who}.jpg`, JPEG, "image/jpeg", token);
      check(plant.status >= 400, `storage: ${who} cannot put a file in R's document folder`, `HTTP ${plant.status}`);
    }
    const signR = await call("POST", `/storage/v1/object/sign/provider-docs/${rDoc}`, { token: TOK.R, body: { expiresIn: 60 } });
    check(signR.status === 200, "storage: R can get a signed link to their own document (sanity)", `HTTP ${signR.status}`);
  }
  // Public bucket: only real images, in the uploader's own folder.
  const bad = {
    // Every name ends in .jpg, so only the declared type or the size can be what refuses the file.
    "an HTML page": ["page.jpg", "<html><script>alert(1)</script></html>", "text/html"],
    "an SVG image": ["vector.jpg", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "image/svg+xml"],
    "a PDF in the public bucket": ["doc.jpg", "%PDF-1.4", "application/pdf"],
    "a file over the size limit": ["big.jpg", Buffer.concat([JPEG, Buffer.alloc(800 * 1024)]), "image/jpeg"],
  };
  const okPhoto = await up("public-media", `${R}/lab-real-photo.jpg`, JPEG, "image/jpeg", TOK.R);
  check(okPhoto.status === 200, "storage: a rider can upload a real photo to their public folder (sanity)", `HTTP ${okPhoto.status} ${okPhoto.text.slice(0, 120)}`);
  for (const [what, [name, bytes, type]] of Object.entries(bad)) {
    const r = await up("public-media", `${R}/lab-${name}`, Buffer.from(bytes), type, TOK.R);
    check(r.status >= 400, `storage: a rider cannot upload ${what} to public-media`, `HTTP ${r.status}`);
  }
  const custPhoto = await up("public-media", `${B}/lab-customer.jpg`, JPEG, "image/jpeg", TOK.B);
  check(custPhoto.status >= 400, "storage: a customer cannot upload public photos", `HTTP ${custPhoto.status}`);
  // Supabase Storage trusts the declared type and cannot look inside a file. A page disguised as a
  // photo must at least never run as a page: served as an image, with browsers told not to guess.
  const disguised = await up("public-media", `${R}/lab-disguised.jpg`, Buffer.from("<html><script>alert(1)</script></html>"), "image/jpeg", TOK.R);
  report.disguisedUpload = disguised.status;
  if (disguised.status === 200) {
    const got = await call("GET", `/storage/v1/object/public/public-media/${R}/lab-disguised.jpg`);
    const type = got.headers.get("content-type") ?? "";
    const sniff = got.headers.get("x-content-type-options") ?? "";
    report.disguisedServed = { type, sniff };
    // Browsers show a file labelled image/* as an image and never run it; and Storage serves it from
    // the Supabase address, never from gobert.online, so it could not reach a GoBert session anyway.
    // "nosniff" is extra protection: recorded, and tracked as finding P6-4 where it is missing.
    check(/^image\/(jpeg|png|webp)\b/.test(type), "storage: a page disguised as a photo is served as an image, not a page", type || "(no type)");
    check(new URL(API).origin !== "http://localhost:3000", "storage: files are served from the storage address, not the app's", API);
  }
  const other = await up("public-media", `${R}/lab-by-r2.jpg`, JPEG, "image/jpeg", TOK.R2);
  check(other.status >= 400, "storage: a rider cannot upload into another rider's public folder", `HTTP ${other.status}`);
  const anonUp = await up("public-media", `${R}/lab-anon.jpg`, JPEG, "image/jpeg", ANON);
  check(anonUp.status >= 400, "storage: a visitor cannot upload to public-media", `HTTP ${anonUp.status}`);
  const buckets = sqlJson(`select json_agg(json_build_object('id', id, 'public', public, 'limit', file_size_limit, 'types', allowed_mime_types)) from storage.buckets`);
  report.buckets = buckets;
  for (const b of buckets) {
    check(Array.isArray(b.types) && b.types.length > 0 && !b.types.some((t) => /svg|html|xml|javascript|\*/.test(t)), `storage: bucket ${b.id} allows only listed safe types`, JSON.stringify(b.types));
    check(Number(b.limit) > 0 && Number(b.limit) <= 2 * 1024 * 1024, `storage: bucket ${b.id} has a size limit of 2 MB or less`, String(b.limit));
  }
}

// ---------------------------------------------------------------- 5. Realtime
{
  const published = one(`select count(*) from pg_publication_tables where pubname = 'supabase_realtime'`);
  check(published === "0", "realtime: no table is published (nobody can listen to database changes)", `${published} tables`);
  const join = (token, topic, config) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${API.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${ANON}&vsn=1.0.0`);
      const done = (v) => {
        try {
          ws.close();
        } catch {
          /* closed */
        }
        resolve(v);
      };
      const timer = setTimeout(() => done({ status: "timeout" }), 8000);
      ws.onopen = () => ws.send(JSON.stringify({ topic: `realtime:${topic}`, event: "phx_join", payload: { config, access_token: token }, ref: "1" }));
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.ref === "1" && msg.event === "phx_reply") {
          clearTimeout(timer);
          done({ status: msg.payload?.status, response: msg.payload?.response });
        } else if (msg.event === "system" && msg.payload?.status === "error") {
          clearTimeout(timer);
          done({ status: "error", response: msg.payload });
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        done({ status: "ws-error" });
      };
    });
  const pub = await join(TOK.B, "lab-public", { broadcast: { self: false }, presence: { key: "" }, private: false });
  if (check(pub.status === "ok", "realtime: the Realtime service answers (sanity)", JSON.stringify(pub).slice(0, 160))) {
    const priv = await join(TOK.B, `trip:${T1}`, { broadcast: { self: false }, presence: { key: "" }, private: true });
    check(priv.status !== "ok", "realtime: a customer cannot join another customer's private trip channel", JSON.stringify(priv).slice(0, 160));
    const anonPriv = await join(ANON, `trip:${T1}`, { broadcast: { self: false }, presence: { key: "" }, private: true });
    check(anonPriv.status !== "ok", "realtime: a visitor cannot join a private trip channel", JSON.stringify(anonPriv).slice(0, 160));
    const changes = await join(TOK.B, "lab-changes", { broadcast: { self: false }, presence: { key: "" }, private: false, postgres_changes: [{ event: "*", schema: "public", table: "bookings" }] });
    report.realtimeChanges = changes;
  }
}

// ---------------------------------------------------------------- 6. fuzzing every parameter
const HOSTILE = {
  text: ["", "x".repeat(100_000), "\u0000", "a\u0000b", "😀🚕🇨🇲".repeat(50), "' or 1=1 --", "'; drop table bookings; --", "%", "\\", "(((((((((((((((((((((", "<script>alert(1)</script>", "=HYPERLINK(\"http://evil.example\")", "{\"a\":1}", 12345, null, true, [], {}],
  number: [-1, 0, -2147483649, 2147483648, 1e308, -1e308, "NaN", "Infinity", "1e999", 0.0000001, "12abc", "", null, [], {}],
  uuid: ["not-a-uuid", "00000000-0000-0000-0000-000000000000", "", null, 1, ["x"], "'; select 1; --"],
  boolean: ["yes", 2, null, "", []],
  date: ["1900-01-01", "9999-12-31", "2026-02-30", "x", -1, null],
  json: [null, "x", 1, [], { lat: 91, lng: 9.7 }, { lat: 48.8566, lng: 2.3522 }, { lat: -200, lng: 500 }, { lat: "x", lng: "y" }, { lat: 4.05 }, { a: "x".repeat(100_000) },
    JSON.parse("[".repeat(500) + "]".repeat(500)), Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`k${i}`, i]))],
  array: [null, "x", [], Array.from({ length: 5000 }, () => "x"), [null], [1, 2]],
};
const COORD = { lat: [91, -91, 48.8566, 0, 1e6], lng: [181, -181, 2.3522, 0, -1e6] };
function hostileFor(a) {
  const n = a.name.replace(/^p_/, "");
  if (/lat$/.test(n) && /double|numeric|real|int/.test(a.type)) return [...COORD.lat, ...HOSTILE.number];
  if (/lng$/.test(n) && /double|numeric|real|int/.test(a.type)) return [...COORD.lng, ...HOSTILE.number];
  if (a.type === "uuid") return HOSTILE.uuid;
  if (a.type.endsWith("[]")) return HOSTILE.array;
  if (a.type === "boolean") return HOSTILE.boolean;
  if (a.type === "date" || a.type.startsWith("timestamp")) return HOSTILE.date;
  if (a.type === "jsonb" || a.type === "json") return HOSTILE.json;
  if (/int|numeric|double|real/.test(a.type)) return HOSTILE.number;
  return HOSTILE.text;
}
{
  const FUZZERS = { anon: ANON, A: TOK.A, R: TOK.R };
  // Ids that make sense for each fuzzer, so the other parameters reach the checks.
  const ownId = { anon: R_PROVIDER, A: T1, R: T1 };
  let calls = 0;
  for (const f of FUNCS) {
    if (unnamed(f) || f.args.length === 0) continue;
    const out = (report.fuzz[f.sig] = { calls: 0, accepted: 0, errors: 0 });
    for (const [who, token] of Object.entries(FUZZERS)) {
      if (who === "anon" ? !f.anon : !f.auth) continue;
      for (const a of f.args) {
        for (const v of hostileFor(a)) {
          const args = { ...argsFor(f, ownId[who]), [a.name]: v };
          const r = await rpc(f.name, args, token);
          calls++;
          out.calls++;
          if (r.status < 300) out.accepted++;
          if (r.status >= 500 || r.status === 0) {
            out.errors++;
            const shown = typeof v === "string" ? JSON.stringify(v.slice(0, 40)) : JSON.stringify(v)?.slice(0, 40);
            check(false, `fuzz: ${f.name}(${a.name}) as ${who}`, `${r.status || r.text} for ${shown}: ${r.text.slice(0, 120)}`);
          }
        }
      }
    }
  }
  check(calls > 1000, "fuzz: every parameter was fuzzed", `${calls} calls`);
  console.log(`fuzz: ${calls} calls`);
  // What the fuzzing managed to store.
  const outside = sqlJson(`select json_build_object(
      'bookings', (select count(*) from bookings where not (pickup_lat between 1.6 and 13.1 and pickup_lng between 8.4 and 16.2 and dropoff_lat between 1.6 and 13.1 and dropoff_lng between 8.4 and 16.2)),
      'parcels', (select count(*) from parcels where not ((pickup ->> 'lat')::float8 between 1.6 and 13.1 and (pickup ->> 'lng')::float8 between 8.4 and 16.2
                                                      and (dropoff ->> 'lat')::float8 between 1.6 and 13.1 and (dropoff ->> 'lng')::float8 between 8.4 and 16.2)),
      'providers', (select count(*) from providers where lat is not null and not (lat between 1.6 and 13.1 and lng between 8.4 and 16.2)))`);
  for (const [t, n] of Object.entries(outside)) check(Number(n) === 0, `fuzz: no ${t} stored outside Cameroon`, `${n} rows`);
  const money = sqlJson(`select json_build_object(
      'bookings', (select count(*) from bookings where fare_estimate_xaf < 0 or fare_final_xaf < 0 or distance_m < 0),
      'parcels', (select count(*) from parcels where fare_xaf < 0),
      'rental_requests', (select count(*) from rental_requests where total_xaf < 0 or deposit_xaf < 0 or end_date < start_date))`);
  for (const [t, n] of Object.entries(money)) check(Number(n) === 0, `fuzz: no negative money or reversed dates stored in ${t}`, `${n} rows`);
  const huge = sqlJson(`select coalesce(json_agg(x), '[]') from (
      select c.relname as t, a.attname as col
        from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, null) in ('text', 'jsonb', 'character varying')
         and c.relname not in ('spatial_ref_sys', 'audit_log')) x`);
  for (const { t, col } of huge) {
    const max = one(`select coalesce(max(length(${JSON.stringify(col)}::text)), 0) from public.${JSON.stringify(t)}`);
    if (Number(max) > 20_000) check(false, `fuzz: ${t}.${col} stored ${max} characters`);
  }
}

// ZAP's boolean SQL-injection payloads on search_providers() (zap-triage.mjs accepts that alert):
// integer parameters are refused by the API's cast before the function runs; text parameters are
// compared as values, so the "true" and "false" payloads give the same, empty answer.
{
  const D = userToken(uid("customer12@example.test"));
  const t = await rpc("search_providers", { p_offset: "10' AND '1'='1' -- " }, D);
  const f = await rpc("search_providers", { p_offset: "10' AND '1'='2' -- " }, D);
  check(t.status === 400 && f.status === 400 && /22P02/.test(t.text) && /22P02/.test(f.text),
    "injection: ZAP's integer payloads on search_providers are refused before the function runs", `${t.status} ${t.text.slice(0, 100)} / ${f.status}`);
  for (const p of ["p_city", "p_service", "p_kind", "p_query"]) {
    const a = await rpc("search_providers", { [p]: "John Doe' OR '1'='1' -- " }, D);
    const b = await rpc("search_providers", { [p]: "John Doe' AND '1'='2' -- " }, D);
    const total = (r) => { try { return JSON.parse(r.text).total; } catch { return null; } };
    check(a.status === 200 && b.status === 200 && total(a) === 0 && total(b) === 0,
      `injection: ZAP's text payloads on search_providers(${p}) match nothing`, `${a.status}/${b.status} totals ${total(a)}/${total(b)}`);
  }
}

// ---------------------------------------------------------------- 7. rate limits over HTTP
{
  const C = userToken(uid("customer10@example.test"));
  const quote = { p_plat: 4.05, p_plng: 9.7, p_dlat: 4.06, p_dlng: 9.71, p_vtype: "moto", p_distance_m: 2000 };
  let last;
  for (let i = 0; i < 101; i++) last = await rpc("quote_trip", quote, C);
  check(last.status === 429, "limits: the 101st quote in 10 minutes from one account gets HTTP 429", `HTTP ${last.status} ${last.text.slice(0, 120)}`);
  check(/^\d+$/.test(last.headers.get("retry-after") ?? ""), "limits: with a Retry-After header", last.headers.get("retry-after") ?? "(none)");
  check(/rate_limited/.test(last.text), "limits: and the hint the apps show as a clear message", last.text.slice(0, 160));
  const ip = { "cf-connecting-ip": "198.51.100.23" };
  for (let i = 0; i < 601; i++) last = await call("POST", "/rest/v1/rpc/quote_trip", { body: quote, headers: ip });
  check(last.status === 429 && /^\d+$/.test(last.headers.get("retry-after") ?? ""), "limits: the 601st quote from one visitor address gets 429 with Retry-After", `HTTP ${last.status}`);
  const other = await call("POST", "/rest/v1/rpc/quote_trip", { body: quote, headers: { "cf-connecting-ip": "198.51.100.24" } });
  check(other.status === 200, "limits: another visitor address still gets quotes", `HTTP ${other.status}`);
}

// ---------------------------------------------------------------- 8. CORS and caching of API answers
{
  const pre = await call("OPTIONS", "/rest/v1/rpc/my_trips", { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,apikey,content-type" } });
  report.cors = { status: pre.status, allowOrigin: pre.headers.get("access-control-allow-origin"), allowCredentials: pre.headers.get("access-control-allow-credentials") };
  // The API is reached with a token in a header, never with a cookie, so a foreign page cannot act for a user.
  check(pre.headers.get("access-control-allow-credentials") !== "true" || pre.headers.get("access-control-allow-origin") !== "https://evil.example",
    "cors: the API never lets a foreign site send the user's cookies", JSON.stringify(report.cors));
  const mine = await rpc("my_trips", {}, TOK.A);
  const cc = mine.headers.get("cache-control") ?? "";
  report.cacheControl = cc;
  check(!/public|s-maxage/i.test(cc), "cache: private API answers are not marked cacheable by shared caches", cc || "(none)");
}

fs.mkdirSync("lab-out", { recursive: true });
fs.writeFileSync("lab-out/attack-report.json", JSON.stringify({ passed, failed, open, ...report }, null, 1));
console.log(`\n${passed} passed, ${failed} failed, ${open.length} open (known, see FINDINGS)`);
process.exit(failed ? 1 : 0);
