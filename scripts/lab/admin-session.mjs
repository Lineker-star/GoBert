// Test Lab: signs in a FAKE admin on the local Supabase the real way (password, then an
// authenticator code, so the session is aal2) and writes the session to a file for Playwright.
//
//   node scripts/lab/admin-session.mjs <out.json>
//
// Env (local only): SUPABASE_URL, ANON_KEY, SERVICE_KEY, DB_URL.
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const API = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const { ANON_KEY: ANON, SERVICE_KEY: SERVICE, DB_URL: DB } = process.env;
const out = process.argv[2];
if (!API || !ANON || !SERVICE || !DB || !out) throw new Error("SUPABASE_URL, ANON_KEY, SERVICE_KEY, DB_URL and an output file are required");
for (const u of [API, DB]) {
  const host = u.replace(/^[a-z]+:\/\//i, "").replace(/^[^@/]*@/, "").replace(/[:/?].*$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`not a local target: ${host}`);
}

const email = "lab-admin@example.test";
// Random, plus one character of each kind the password policy asks for.
const password = `${crypto.randomBytes(18).toString("base64url")}aA1`;
async function auth(path, body, token = ANON, method = "POST") {
  const res = await fetch(`${API}/auth/v1/${path}`, {
    method,
    headers: { apikey: method === "POST" && token === SERVICE ? SERVICE : ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}

function totp(secretBase32, t = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secretBase32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / 30)));
  const h = crypto.createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const user = await auth("admin/users", { email, password, email_confirm: true }, SERVICE);
execFileSync("psql", [DB, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-c",
  `insert into profiles (user_id, role, full_name, phone, email, language) values ('${user.id}', 'admin', 'Lab Admin', '+237699990001', '${email}', 'fr')
   on conflict (user_id) do update set role = 'admin';
   insert into admin_roles (user_id, role) values ('${user.id}', 'super_admin') on conflict (user_id) do update set role = 'super_admin'`]);
const first = await auth("token?grant_type=password", { email, password });
const factor = await auth("factors", { factor_type: "totp", friendly_name: "lab" }, first.access_token);
const challenge = await auth(`factors/${factor.id}/challenge`, {}, first.access_token);
const session = await auth(`factors/${factor.id}/verify`, { challenge_id: challenge.id, code: totp(factor.totp.secret) }, first.access_token);
const aal = JSON.parse(Buffer.from(session.access_token.split(".")[1], "base64url")).aal;
if (aal !== "aal2") throw new Error(`expected an aal2 session, got ${aal}`);
session.expires_at ??= Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600);
fs.writeFileSync(out, JSON.stringify(session));
console.log(`admin session ready (aal2) for ${email}`);
