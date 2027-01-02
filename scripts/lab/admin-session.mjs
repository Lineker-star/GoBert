// Test Lab: signs in a FAKE admin on the local Supabase the real way (password, then an
// authenticator code, so the session is aal2) and writes the session to a file for Playwright.
//
//   node scripts/lab/admin-session.mjs <out.json> [role] [email]
//
// role: super_admin (default), support, verifier or finance (migration 0025). The authenticator
// secret goes to <out.json>.totp so a test can type a fresh code when the console asks for one.
// Env (local only): SUPABASE_URL, ANON_KEY, SERVICE_KEY, DB_URL.
import crypto from "node:crypto";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const API = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const { ANON_KEY: ANON, SERVICE_KEY: SERVICE, DB_URL: DB } = process.env;
if (!API || !ANON || !SERVICE || !DB) throw new Error("SUPABASE_URL, ANON_KEY, SERVICE_KEY and DB_URL are required");
for (const u of [API, DB]) {
  const host = u.replace(/^[a-z]+:\/\//i, "").replace(/^[^@/]*@/, "").replace(/[:/?].*$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`not a local target: ${host}`);
}

export async function auth(path, body, token = ANON, method = "POST") {
  const res = await fetch(`${API}/auth/v1/${path}`, {
    method,
    headers: { apikey: token === SERVICE ? SERVICE : ANON, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}

export function totp(secretBase32, t = Date.now()) {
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

export const claims = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
export const psql = (sql) => execFileSync("psql", [DB, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql]).toString().trim();

/** Password sign-in, then enrol and verify an authenticator: an aal2 session like a real admin's. */
export async function signInWithCode(email, password) {
  const first = await auth("token?grant_type=password", { email, password });
  const factor = await auth("factors", { factor_type: "totp", friendly_name: "lab" }, first.access_token);
  const challenge = await auth(`factors/${factor.id}/challenge`, {}, first.access_token);
  const session = await auth(`factors/${factor.id}/verify`, { challenge_id: challenge.id, code: totp(factor.totp.secret) }, first.access_token);
  if (claims(session.access_token).aal !== "aal2") throw new Error(`expected an aal2 session for ${email}`);
  session.expires_at ??= Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600);
  return { session, factorId: factor.id, secret: factor.totp.secret };
}

/** A fake admin of the given role, signed in with password + authenticator code. */
export async function makeAdmin(role = "super_admin", email = `lab-${role.replace("_", "-")}@example.test`) {
  if (!["super_admin", "support", "verifier", "finance"].includes(role)) throw new Error(`unknown role ${role}`);
  // Random, plus one character of each kind the password policy asks for.
  const password = `${crypto.randomBytes(18).toString("base64url")}aA1`;
  const user = await auth("admin/users", { email, password, email_confirm: true }, SERVICE);
  const phone = `+2376999${String(crypto.randomInt(1e5)).padStart(5, "0")}`;
  psql(`insert into profiles (user_id, role, full_name, phone, email, language)
        values ('${user.id}', 'admin', 'Lab ${role}', '${phone}', '${email}', 'fr')
        on conflict (user_id) do update set role = 'admin';
        insert into admin_roles (user_id, role) values ('${user.id}', '${role}') on conflict (user_id) do update set role = excluded.role`);
  return { userId: user.id, email, password, ...(await signInWithCode(email, password)) };
}

// CLI
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, role = "super_admin", email] = process.argv.slice(2);
  if (!out) throw new Error("usage: admin-session.mjs <out.json> [role] [email]");
  const a = await makeAdmin(role, email ?? (role === "super_admin" ? "lab-admin@example.test" : undefined));
  fs.writeFileSync(out, JSON.stringify(a.session));
  fs.writeFileSync(`${out}.totp`, a.secret);
  console.log(`admin session ready (aal2, ${role}) for ${a.email}`);
}
