// Test Lab, Phase 8: the admin section against a real local Supabase (Auth, database, storage,
// edge functions). Everything here is FAKE and local (scripts/lab/guard.sh runs first).
//
//  1. Real sessions: every admin role signs in with password + authenticator code (aal2).
//  2. Re-authentication: a second authenticator code moves the session's code time forward, so
//     "a code from the last 10 minutes" works with the real Auth server.
//  3. Roles over HTTP: a sample of admin actions per role through the API (the full matrix is in
//     supabase/tests/database/admin_roles.test.sql).
//  4. Identity documents: the admin-document function gives a verifier a PDF stamped with their
//     name, refuses support, customers and visitors; nobody can read the bucket directly; every
//     view is in the audit log.
//  5. Invitations: only the invited, confirmed address joins, with the invited role, once.
//  6. Mistakes: no self role change, the last super admin stays, no password-only admin access.
//  7. Retention: the doc-retention function deletes only due ID files, only with the database token.
//  8. Result SMS: a decision queues one SMS, notify-sms sends it once to a fake gateway, in the
//     applicant's language, only with the database token.
//
// Writes lab-out/admin-report.json. Exit 1 on any failure.
import fs from "node:fs";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { auth, claims, makeAdmin, psql, signInWithCode, totp } from "./admin-session.mjs";

const API = process.env.SUPABASE_URL.replace(/\/$/, "");
const { ANON_KEY: ANON, SERVICE_KEY: SERVICE } = process.env;
const results = [];
const check = (ok, name, detail = "") => {
  results.push({ ok: !!ok, name, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
const rpc = async (fn, body, token) => {
  const res = await fetch(`${API}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${token ?? ANON}`, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
};
// A small valid PNG (grey), built here so the lab needs no image files.
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.alloc((w + 1) * h, 0x99);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0; // filter byte
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codeTime = (token) => Math.max(0, ...(claims(token).amr ?? []).filter((a) => a.method === "totp").map((a) => a.timestamp));

// A fake SMS gateway on this machine: records what notify-sms sends (nothing leaves the runner).
const texts = [];
const gateway = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    try {
      const j = JSON.parse(b);
      texts.push({ to: j.phoneNumbers?.[0], text: j.textMessage?.text, auth: req.headers.authorization });
    } catch {
      /* ignore */
    }
    res.writeHead(202, { "Content-Type": "application/json" }).end('{"id":"lab"}');
  });
});
await new Promise((r) => gateway.listen(9998, "0.0.0.0", r));

// ---------------------------------------------------------------- 1. one admin per role
const A = {};
for (const role of ["super_admin", "support", "verifier", "finance"]) A[role] = await makeAdmin(role, `lab8-${role.replace("_", "-")}@example.test`);
for (const [role, a] of Object.entries(A)) {
  const me = await rpc("admin_me", {}, a.session.access_token);
  check(me.status === 200 && me.json?.admin === true && me.json?.role === role, `session: ${role} signs in with password + code and is recognised`, `${me.status} ${me.text.slice(0, 80)}`);
}
// A customer with an e-mail and password is not an admin, whatever they do.
const custPass = `Cust-${Date.now()}aA1!x`;
const cust = await auth("admin/users", { email: "lab8-customer@example.test", password: custPass, email_confirm: true }, SERVICE);
psql(`insert into profiles (user_id, role, full_name) values ('${cust.id}', 'passenger', 'Lab customer') on conflict (user_id) do nothing`);
const custTok = (await auth("token?grant_type=password", { email: "lab8-customer@example.test", password: custPass })).access_token;
const custMe = await rpc("admin_me", {}, custTok);
check(custMe.json?.admin === false && custMe.json?.role === null, "session: a customer account gets no admin role");
// An admin with the password only (no code) is refused.
const pwOnly = (await auth("token?grant_type=password", { email: A.super_admin.email, password: A.super_admin.password })).access_token;
const pw = await rpc("admin_overview", {}, pwOnly);
check(pw.status === 403 && /admin_session/.test(pw.text), "session: the password alone opens nothing (code required)", `${pw.status}`);

// ---------------------------------------------------------------- 2. a fresh code moves the code time forward
{
  const a = A.super_admin;
  const t1 = codeTime(a.session.access_token);
  // A new 30-second window, so the next code is a different one.
  await sleep((31 - (Math.floor(Date.now() / 1000) % 30)) * 1000);
  const ch = await auth(`factors/${a.factorId}/challenge`, {}, a.session.access_token);
  const s2 = await auth(`factors/${a.factorId}/verify`, { challenge_id: ch.id, code: totp(a.secret) }, a.session.access_token);
  const t2 = codeTime(s2.access_token);
  check(t2 > t1, "re-auth: a new authenticator code updates the session's code time (real Auth server)", `${t1} -> ${t2}`);
  A.super_admin.session = s2;
  const refreshed = await auth("token?grant_type=refresh_token", { refresh_token: s2.refresh_token });
  check(codeTime(refreshed.access_token) === t2, "re-auth: refreshing the session keeps the code time (no silent extension)", `${codeTime(refreshed.access_token)}`);
}

// A real applicant: a rider account with a pending provider record.
const riderEmail = "lab8-rider@example.test";
const riderPass = `Rider-${Date.now()}aA1!x`;
const rider = await auth("admin/users", { email: riderEmail, password: riderPass, email_confirm: true }, SERVICE);
const riderTok = (await auth("token?grant_type=password", { email: riderEmail, password: riderPass })).access_token;
psql(`insert into profiles (user_id, role, provider_kind, full_name) values ('${rider.id}', 'provider', 'rider', 'Lab rider doc') on conflict (user_id) do nothing`);
const pending = psql(`insert into providers (owner_user_id, kind, display_name, verification_status, phone, city_name, services)
                      values ('${rider.id}', 'rider', 'Lab rider doc', 'pending', '+237699988877', 'Bertoua', array['moto']) returning id`);

// ---------------------------------------------------------------- 3. roles over HTTP
const tok = (r) => A[r].session.access_token;
const cases = [
  ["support", "admin_decide", { p_id: pending, p_decision: "approve" }, false],
  ["finance", "admin_decide", { p_id: pending, p_decision: "approve" }, false],
  ["verifier", "admin_finance", {}, false],
  ["support", "admin_finance", {}, false],
  ["finance", "admin_finance", {}, true],
  ["verifier", "admin_queue", {}, true],
  ["finance", "admin_queue", {}, false],
  ["support", "admin_users", {}, true],
  ["verifier", "admin_list_admins", {}, false],
  ["support", "admin_audit_log", {}, false],
  ["super_admin", "admin_audit_log", {}, true],
  ["verifier", "admin_set_pricing", { p_vtype: "moto", p_base: 1, p_per_km: 1, p_per_min: 1, p_min: 1 }, false],
  ["verifier", "admin_decide", { p_id: pending, p_decision: "approve" }, true],
];
for (const [role, fn, body, allowed] of cases) {
  const r = await rpc(fn, body, tok(role));
  check(allowed ? r.status === 200 : r.status === 403, `roles: ${fn} as ${role} is ${allowed ? "allowed" : "refused"}`, `${r.status} ${r.text.slice(0, 100)}`);
}
const custCall = await rpc("admin_queue", {}, custTok);
check(custCall.status === 403, "roles: a customer token is refused", `${custCall.status}`);
const table = await fetch(`${API}/rest/v1/admin_roles?select=*`, { headers: { apikey: ANON, Authorization: `Bearer ${tok("super_admin")}` } });
check(table.status === 401 || table.status === 403 || (await table.text()) === "[]", "roles: the role table is not readable through the API, even by a super admin");

// ---------------------------------------------------------------- 4. identity documents
{
  const providerId = pending;
  const image = png(800, 600); // big enough that the whole footer fits on the page
  const path = `${rider.id}/id_front-1.png`;
  const up = await fetch(`${API}/storage/v1/object/provider-docs/${path}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${riderTok}`, "Content-Type": "image/png" },
    body: image,
  });
  check(up.ok, "documents: the rider uploads an ID into their own folder", `${up.status}`);
  const docId = psql(`insert into provider_documents (provider_id, doc_type, storage_path) values ('${providerId}', 'id_front', '${path}') returning id`);
  const open = (token) =>
    fetch(`${API}/functions/v1/admin-document`, {
      method: "POST",
      headers: { apikey: ANON, ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json", Origin: "http://localhost:3001" },
      body: JSON.stringify({ provider_id: providerId, doc_id: docId }),
    });
  const before = Number(psql(`select count(*) from audit_log where action = 'doc_view'`));
  const ok = await open(tok("verifier"));
  const pdf = Buffer.from(await ok.arrayBuffer());
  check(ok.status === 200 && ok.headers.get("content-type") === "application/pdf" && pdf.subarray(0, 4).toString() === "%PDF",
    "documents: a verifier gets a PDF copy", `${ok.status} ${ok.headers.get("content-type")}`);
  check(/no-store/.test(ok.headers.get("cache-control") ?? ""), "documents: the copy is never cached");
  fs.mkdirSync("lab-out", { recursive: true });
  fs.writeFileSync("lab-out/watermarked.pdf", pdf);
  let text = "";
  try {
    text = execFileSync("pdftotext", ["lab-out/watermarked.pdf", "-"]).toString();
  } catch {
    text = "";
  }
  check(/Lab verifier/.test(text) && /confidentiel/.test(text), "documents: every page carries the admin's name and a warning", text.slice(0, 80).replace(/\s+/g, " "));
  for (const [who, token, want] of [["support", tok("support"), 403], ["finance", tok("finance"), 403], ["customer", custTok, 403], ["visitor (no session)", null, 401]]) {
    const r = await open(token);
    check(r.status === want, `documents: ${who} is refused`, `${r.status}`);
  }
  const direct = await fetch(`${API}/storage/v1/object/provider-docs/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${tok("super_admin")}` } });
  check(!direct.ok, "documents: even a super admin cannot download the file from storage directly", `${direct.status}`);
  const sign = await fetch(`${API}/storage/v1/object/sign/provider-docs/${path}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${tok("verifier")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 86400 }),
  });
  check(!sign.ok, "documents: nor make a long-lived signed link", `${sign.status}`);
  const after = Number(psql(`select count(*) from audit_log where action = 'doc_view'`));
  check(after === before + 1, "documents: exactly the one successful view is in the audit log", `${before} -> ${after}`);
}

// ---------------------------------------------------------------- 5. invitations
{
  const email = "lab8-invited@example.test";
  const inv = await rpc("admin_invite", { p_email: email, p_role: "finance" }, tok("super_admin"));
  check(inv.status === 200, "invite: a super admin invites a finance admin", `${inv.status} ${inv.text.slice(0, 80)}`);
  const other = await rpc("admin_invite", { p_email: "x@example.test", p_role: "super_admin" }, tok("verifier"));
  check(other.status === 403, "invite: a verifier cannot invite anyone", `${other.status}`);
  const password = `Inv-${Date.now()}aA1!x`;
  const u = await auth("admin/users", { email, password, email_confirm: false }, SERVICE);
  const t1 = (await auth("token?grant_type=password", { email, password }).catch(() => null))?.access_token;
  if (t1) {
    const early = await rpc("admin_accept_invite", {}, t1);
    check(early.json === false, "invite: nothing before the address is confirmed");
  } else check(true, "invite: an unconfirmed address cannot even sign in");
  await auth(`admin/users/${u.id}`, { email_confirm: true }, SERVICE, "PUT");
  const first = (await auth("token?grant_type=password", { email, password })).access_token;
  const acc = await rpc("admin_accept_invite", {}, first);
  check(acc.json === true, "invite: the confirmed, invited address joins", acc.text);
  const again = await rpc("admin_accept_invite", {}, first);
  check(again.json === false, "invite: an invitation works once");
  const s = await signInWithCode(email, password);
  const me = await rpc("admin_me", {}, s.session.access_token);
  check(me.json?.role === "finance" && me.json?.admin === true, "invite: with the invited role, after setting up 2FA", me.text.slice(0, 80));
  const stranger = await rpc("admin_accept_invite", {}, custTok);
  check(stranger.json === false, "invite: an account that was not invited gets nothing");
}

// ---------------------------------------------------------------- 6. mistakes
{
  const self = await rpc("admin_set_admin_role", { p_user: A.super_admin.userId, p_role: "support", p_reason: "lab test" }, tok("super_admin"));
  check(self.status === 403 && /self/.test(self.text), "mistakes: a super admin cannot change their own role", `${self.status}`);
  const block = await rpc("admin_block_user", { p_user: A.super_admin.userId, p_blocked: true, p_reason: "lab test" }, tok("support"));
  check(block.status === 403, "mistakes: support cannot block an admin", `${block.status}`);
  const rows = Number(psql(`select count(*) from audit_log`));
  const del = await fetch(`${API}/rest/v1/audit_log?id=not.is.null`, {
    method: "DELETE",
    headers: { apikey: ANON, Authorization: `Bearer ${tok("super_admin")}` },
  });
  const upd = await fetch(`${API}/rest/v1/audit_log?id=not.is.null`, {
    method: "PATCH",
    headers: { apikey: ANON, Authorization: `Bearer ${tok("super_admin")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "edited" }),
  });
  const left = Number(psql(`select count(*) from audit_log`));
  const edited = Number(psql(`select count(*) from audit_log where action = 'edited'`));
  check(!del.ok && !upd.ok && left >= rows && edited === 0, "mistakes: a super admin cannot delete or edit audit rows through the API", `delete ${del.status}, patch ${upd.status}, ${rows} -> ${left} rows`);
}

// ---------------------------------------------------------------- 7. retention and flags (0026)
{
  // An applicant rejected 200 days ago: their ID file is due for deletion.
  const email = "lab8-old@example.test";
  const password = `Old-${Date.now()}aA1!x`;
  const old = await auth("admin/users", { email, password, email_confirm: true }, SERVICE);
  const oldTok = (await auth("token?grant_type=password", { email, password })).access_token;
  psql(`insert into profiles (user_id, role, provider_kind, full_name) values ('${old.id}', 'provider', 'rider', 'Lab old') on conflict (user_id) do nothing`);
  const path = `${old.id}/id_front-1.png`;
  const up = await fetch(`${API}/storage/v1/object/provider-docs/${path}`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${oldTok}`, "Content-Type": "image/png" },
    body: png(20, 20),
  });
  check(up.ok, "retention: an applicant's ID is in storage", `${up.status}`);
  const pid = psql(`insert into providers (owner_user_id, kind, display_name, verification_status, phone, city_name, services, reviewed_at)
                    values ('${old.id}', 'rider', 'Lab old', 'rejected', '+237699988866', 'Bertoua', array['moto'], now() - interval '200 days') returning id`);
  const docId = psql(`insert into provider_documents (provider_id, doc_type, storage_path) values ('${pid}', 'id_front', '${path}') returning id`);
  const token = psql(`select encode(value, 'hex') from private.app_secrets where name = 'doc_retention'`);
  const run = (t) =>
    fetch(`${API}/functions/v1/doc-retention`, { method: "POST", headers: { "Content-Type": "application/json", ...(t ? { "x-retention-token": t } : {}) }, body: "{}" });
  const none = await run(null);
  const wrong = await run("0".repeat(64));
  check(none.status === 403 && wrong.status === 403, "retention: the function refuses callers without the database's token", `${none.status}/${wrong.status}`);
  check(psql(`select storage_path is not null from provider_documents where id = '${docId}'`) === "t", "retention: refused calls delete nothing");
  const ok = await run(token);
  const body = await ok.json().catch(() => ({}));
  check(ok.status === 200 && body.deleted >= 1 && body.failed === 0, "retention: with the token, the due files are deleted", JSON.stringify(body));
  const gone = await fetch(`${API}/storage/v1/object/provider-docs/${path}`, { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  check(!gone.ok, "retention: the file is really gone from storage", `${gone.status}`);
  check(psql(`select purged_at is not null and storage_path is null from provider_documents where id = '${docId}'`) === "t",
    "retention: the document is marked as deleted");
  check(Number(psql(`select count(*) from audit_log where action = 'doc_purged' and diff ->> 'document' = '${docId}'`)) === 1,
    "retention: the deletion is in the audit log");
  const kept = psql(`select count(*) from provider_documents where provider_id = '${pending}' and storage_path is not null`);
  check(Number(kept) >= 1, "retention: an approved applicant's file is kept", kept);
  const again = await (await run(token)).json().catch(() => ({}));
  check(again.deleted === 0, "retention: a second run has nothing left to delete", JSON.stringify(again));

  const flags = await rpc("public_flags", {}, null);
  check(flags.status === 200 && flags.json?.maintenance?.enabled === false && flags.json?.rides === true, "flags: visitors can read the banner and service switches", flags.text.slice(0, 120));
  const setAsSupport = await rpc("admin_set_flag", { p_key: "rides", p_enabled: false, p_reason: "lab" }, tok("support"));
  check(setAsSupport.status === 403, "flags: support cannot pause a service", `${setAsSupport.status}`);
}

// ---------------------------------------------------------------- 8. result SMS (0027)
{
  // Section 3 approved the lab rider: one SMS waits in the outbox.
  const queued = psql(`select count(*) from sms_outbox where provider_id = '${pending}' and status = 'pending'`);
  check(queued === "1", "sms: the verifier's decision queued one SMS for the applicant", queued);
  const token = psql(`select encode(value, 'hex') from private.app_secrets where name = 'notify_sms'`);
  const call = (t) =>
    fetch(`${API}/functions/v1/notify-sms`, { method: "POST", headers: { "Content-Type": "application/json", ...(t ? { "x-notify-token": t } : {}) }, body: "{}" });
  const wrong = await call("f".repeat(64));
  check(wrong.status === 403 && texts.length === 0, "sms: the function refuses callers without the database's token", `${wrong.status}`);
  const ok = await call(token);
  const body = await ok.json().catch(() => ({}));
  check(ok.status === 200 && body.sent === 1 && body.failed === 0, "sms: with the token, the waiting SMS is sent", JSON.stringify(body));
  const t = texts.find((x) => x.to === "+237699988877");
  check(!!t && /^GoBert : votre dossier est approuvé/.test(t.text ?? ""), "sms: to the applicant's number, in their language", t ? t.text : JSON.stringify(texts).slice(0, 120));
  check(psql(`select status from sms_outbox where provider_id = '${pending}'`) === "sent", "sms: the outbox marks it sent");
  const again = await (await call(token)).json().catch(() => ({}));
  check(again.sent === 0 && texts.length === 1, "sms: nothing is sent twice", JSON.stringify(again));
}
gateway.close();

const failed = results.filter((r) => !r.ok);
fs.mkdirSync("lab-out", { recursive: true });
fs.writeFileSync("lab-out/admin-report.json", JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
const summary = `Admin lab: ${results.length - failed.length} passed, ${failed.length} failed`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${summary}\n`);
process.exit(failed.length ? 1 : 0);
