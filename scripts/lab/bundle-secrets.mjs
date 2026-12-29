#!/usr/bin/env node
// Fails if a browser bundle (.next/static) holds a secret. Usage:
//   node scripts/lab/bundle-secrets.mjs apps/web/.next/static [ENV_NAME_OF_A_SECRET ...]
// Checks:
//   * every JWT found must be a Supabase "anon" key (a service_role key would give full database access)
//   * no secret-shaped string: Supabase secret keys, OpenAI/Anthropic/Stripe/AWS/GitHub keys, private keys
//   * no server-only variable name (a sign that server code or config was bundled)
//   * the values of the named environment variables (e.g. the lab's service_role key) never appear
// Prints only file names and rule names, never the matched value.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [dir, ...secretEnvNames] = process.argv.slice(2);
if (!dir) {
  console.error("usage: bundle-secrets.mjs <dir> [SECRET_ENV_NAME ...]");
  process.exit(2);
}

const RULES = [
  ["supabase-secret-key", /\bsb_secret_[A-Za-z0-9_-]{10,}/],
  ["openai-or-anthropic-key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/],
  ["stripe-live-key", /\b(?:sk|rk)_live_[A-Za-z0-9]{10,}/],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["server-only-name", /\b(?:SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|SUPABASE_DB_URL|BACKUP_PASSPHRASE|ADMIN_BASE_PATH|VAPID_PRIVATE_KEY|SMS_[A-Z_]*(?:PASSWORD|SECRET|TOKEN)|FARE_QUOTE_HMAC)\b/],
];
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const secrets = secretEnvNames.map((n) => [n, process.env[n]]).filter(([, v]) => v && v.length >= 12);

const files = [];
(function walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|cjs|json|html|txt|map|css)$/.test(name)) files.push(p);
  }
})(dir);

const problems = [];
let jwts = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  for (const [rule, re] of RULES) if (re.test(text)) problems.push(`${f}: ${rule}`);
  for (const [name, value] of secrets) if (text.includes(value)) problems.push(`${f}: value of ${name}`);
  for (const m of text.matchAll(JWT)) {
    jwts++;
    let role = "unreadable";
    try {
      role = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")).role ?? "none";
    } catch {}
    if (role !== "anon") problems.push(`${f}: JWT with role "${role}"`);
  }
}

console.log(`scanned ${files.length} files in ${dir}; ${jwts} JWT(s) found, checked for role anon; ${secrets.length} secret value(s) checked`);
if (files.length === 0) {
  console.error("no files scanned: wrong directory?");
  process.exit(1);
}
if (problems.length) {
  console.error(`SECRETS IN BUNDLE (${problems.length}):\n  ${[...new Set(problems)].join("\n  ")}`);
  process.exit(1);
}
console.log("OK: no secret in the bundle");
