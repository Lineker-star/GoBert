// Test Lab, Phase 5: sign-in by SMS against a real local Supabase Auth, the send-sms-hook and
// phone-verify functions, and a fake SMS gateway on this machine that records every text.
//
//   node scripts/lab/auth-lab.mjs captcha-fail   Turnstile secret that always fails: no text may leave.
//   node scripts/lab/auth-lab.mjs flows          Turnstile secret that always passes: the full flows.
//
// Env: SUPABASE_URL (local), ANON_KEY, SEND_SMS_HOOK_SECRET, FN_LOG (functions log file).
// Exit code 1 on any failed check. Every target is localhost (checked below).
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";

const mode = process.argv[2];
const API = process.env.SUPABASE_URL;
const ANON = process.env.ANON_KEY;
const HOOK_SECRET = process.env.SEND_SMS_HOOK_SECRET;
if (!API || !ANON || !HOOK_SECRET) throw new Error("SUPABASE_URL, ANON_KEY and SEND_SMS_HOOK_SECRET are required");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API.replace(/\/$/, ""))) throw new Error(`not a local target: ${API}`);

let failed = 0;
let passed = 0;
const check = (ok, name, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
};

// ---------------------------------------------------------------- fake SMS gateway on :9999
const texts = [];
let gatewayUp = true;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (!gatewayUp) {
      res.writeHead(503).end();
      return;
    }
    if (req.method === "GET" && req.url.endsWith("/devices")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify([{ id: "lab", lastSeen: new Date().toISOString() }]));
      return;
    }
    try {
      const j = JSON.parse(body);
      texts.push({ to: j.phoneNumbers?.[0], text: j.textMessage?.text ?? "" });
    } catch {
      /* ignore */
    }
    res.writeHead(202, { "Content-Type": "application/json" }).end(JSON.stringify({ id: "lab", state: "Pending" }));
  });
});
await new Promise((r) => server.listen(9999, "0.0.0.0", r));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = (path, body, extra = {}) =>
  fetch(`${API}/auth/v1/${path}`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
const fn = (name, body, headers = {}) =>
  fetch(`${API}/functions/v1/${name}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX"; // Cloudflare's test token
const sendOtp = (phone, captcha = TOKEN) => auth("otp", { phone, ...(captcha ? { gotrue_meta_security: { captcha_token: captcha } } : {}) });

async function waitText(to, n, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = texts.filter((t) => t.to === to);
    if (got.length >= n) return got[n - 1];
    await sleep(250);
  }
  return null;
}
const codeOf = (t) => t?.text.match(/\b(\d{6})\b/)?.[1] ?? null;

function signedHook(id, body, ts = Math.floor(Date.now() / 1000)) {
  const key = Buffer.from(HOOK_SECRET.replace(/^v1,whsec_/, ""), "base64");
  const sig = crypto.createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": `v1,${sig}` };
}

try {
  if (mode === "captcha-fail") {
    // ---------------------------------------------------------- Gate: 0 SMS without a valid Turnstile token
    // Each refusal must be the Turnstile one, not some other error.
    const byCaptcha = async (res, name) => {
      const body = await res.text();
      check(res.status >= 400 && /captcha/i.test(body), name, `${res.status} ${body.slice(0, 120)}`);
    };
    await byCaptcha(await sendOtp("+237690009001", null), "SMS code without a Turnstile token is refused by Turnstile");
    await byCaptcha(await sendOtp("+237690009002", "forged-token"), "SMS code with a forged Turnstile token is refused by Turnstile");
    await byCaptcha(await auth("signup", { phone: "+237690009003", password: "abcd1234" }), "phone sign-up without a token is refused by Turnstile");
    await byCaptcha(await auth("signup", { phone: "+237690009004", password: "abcd1234", gotrue_meta_security: { captcha_token: "forged" } }),
      "phone sign-up with a forged token is refused by Turnstile");
    await byCaptcha(await auth("signup", {}), "guest sign-in without a token is refused by Turnstile");
    await byCaptcha(await auth("token?grant_type=password", { phone: "+237690009001", password: "abcd1234" }), "password sign-in without a token is refused by Turnstile");
    await sleep(3000);
    check(texts.length === 0, "no text left the gateway", `${texts.length} sent`);
  } else if (mode === "flows") {
    // ---------------------------------------------------------- a code arrives, and it is not Supabase's own
    const P1 = "+237690009101";
    const s1 = await sendOtp(P1);
    check(s1.ok, "a valid token gets a code sent", `${s1.status} ${await s1.clone().text()}`);
    const t1 = await waitText(P1, 1);
    const c1 = codeOf(t1);
    check(!!c1, "the text carries a 6-digit code");
    if (!c1) throw new Error("no code arrived: the checks below would prove nothing");
    const direct = await auth("verify", { type: "sms", phone: P1, token: c1 });
    check(!direct.ok, "the texted code does not work directly with Supabase Auth", String(direct.status));

    // ---------------------------------------------------------- 5 tries, then the code is dead
    const wrong = c1 === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const r = await fn("phone-verify", { phone: P1, code: wrong });
      check(r.status === 400 && (await r.json()).error === "invalid_otp", `wrong try ${i} is refused`);
    }
    const r5 = await fn("phone-verify", { phone: P1, code: wrong });
    check(r5.status === 429 && (await r5.json()).error === "too_many_attempts", "the 5th wrong try kills the code");
    const late = await fn("phone-verify", { phone: P1, code: c1 });
    check(late.status === 400, "after that the right code is refused too", String(late.status));

    // ---------------------------------------------------------- the right code signs in
    const P2 = "+237690009102";
    await sendOtp(P2);
    const c2 = codeOf(await waitText(P2, 1));
    if (!c2) throw new Error("no code arrived for the second number");
    const ok = await fn("phone-verify", { phone: P2, code: c2 });
    const session = ok.ok ? await ok.json() : null;
    check(!!session?.access_token && !!session?.refresh_token, "the right code returns a session", String(ok.status));
    if (session?.access_token) {
      const me = await fetch(`${API}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${session.access_token}` } });
      check(me.ok && (await me.json()).phone === P2.slice(1), "the session belongs to that phone number");
    }
    const again = await fn("phone-verify", { phone: P2, code: c2 });
    check(again.status === 400, "a code signs in only once", String(again.status));

    // ---------------------------------------------------------- sessions (item 6)
    const refresh = (rt) => auth("token?grant_type=refresh_token", { refresh_token: rt });
    const signIn = async (phone, n) => {
      await sendOtp(phone);
      const c = codeOf(await waitText(phone, n));
      const r = c ? await fn("phone-verify", { phone, code: c }) : null;
      return r?.ok ? await r.json() : null;
    };
    // Rotation, on its own number (reusing a token may end that whole session).
    const R = await signIn("+237690009110", 1);
    const R1 = R ? await refresh(R.refresh_token).then((x) => (x.ok ? x.json() : null)) : null;
    check(!!R1?.refresh_token && R1.refresh_token !== R?.refresh_token, "refreshing gives a new refresh token (rotation)");
    const R2 = R1 ? await refresh(R1.refresh_token).then((x) => (x.ok ? x.json() : null)) : null;
    check(!!R2?.refresh_token, "a second refresh works");
    await sleep(11_000); // past the 10 s reuse window
    const grand = R ? await refresh(R.refresh_token) : null;
    check(!!grand && !grand.ok, "a refresh token two rotations old is refused", String(grand?.status));
    // Measured, not asserted: Supabase Auth's handling of the token one rotation old after 10 s.
    const parent = R1 ? await refresh(R1.refresh_token) : null;
    const pBody = parent ? await parent.json().catch(() => ({})) : {};
    console.log(`     measured: parent refresh token after 11 s -> HTTP ${parent?.status} ${pBody?.refresh_token ? (pBody.refresh_token === R2?.refresh_token ? "(returns the current token)" : "(issues a new token)") : JSON.stringify(pBody).slice(0, 120)}`);
    const after = R2 ? await refresh(R2.refresh_token) : null;
    console.log(`     measured: current token after that -> HTTP ${after?.status}`);
    // Sign out everywhere: two devices on P2, the second signs out (the website's default scope is global).
    await sleep(Math.max(0, 61_000 - 11_000)); // one SMS per number per minute
    const B = await signIn(P2, 2);
    check(!!B?.access_token && !!session?.refresh_token, "a second device signs in");
    if (B?.access_token && session?.refresh_token) {
      const out = await fetch(`${API}/auth/v1/logout?scope=global`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${B.access_token}` } });
      check(out.status === 204, "signing out on one device", String(out.status));
      const first = await refresh(session.refresh_token);
      check(!first.ok, "ends the session on the other device", String(first.status));
      const own = await refresh(B.refresh_token);
      check(!own.ok, "and on this one", String(own.status));
    }

    // ---------------------------------------------------------- countries
    const before = texts.length;
    const fr = await sendOtp("+33612345678");
    const frBody = await fr.text();
    check(!fr.ok && /country/i.test(frBody), "a French number gets no code (refused by the hook)", `${fr.status} ${frBody.slice(0, 120)}`);
    await sleep(1500);
    check(texts.length === before, "and nothing was texted");

    // ---------------------------------------------------------- the hook itself: signature, replay, age
    const hookBody = JSON.stringify({ user: { phone: "237690009103" }, sms: { otp: "1234567890" } });
    const unsigned = await fn("send-sms-hook", hookBody);
    check(unsigned.status === 401, "an unsigned hook call is refused", String(unsigned.status));
    const h1 = await fn("send-sms-hook", hookBody, signedHook("lab-replay-1", hookBody));
    check(h1.ok && (await waitText("+237690009103", 1, 5000)) !== null, "a signed hook call is accepted and texted", String(h1.status));
    const h2 = await fn("send-sms-hook", hookBody, signedHook("lab-replay-1", hookBody));
    const h2Body = await h2.json().catch(() => ({}));
    check(h2Body?.error?.http_code === 409, "replaying the same hook call is refused", `${h2.status} ${JSON.stringify(h2Body)}`);
    const old = await fn("send-sms-hook", hookBody, signedHook("lab-old-1", hookBody, Math.floor(Date.now() / 1000) - 600));
    check(old.status === 401, "a 10-minute-old hook call is refused", String(old.status));
    const forged = JSON.stringify({ user: { phone: "237690009104" }, sms: { otp: "1234567890" } });
    const f = await fn("send-sms-hook", forged, signedHook("lab-forged-1", hookBody));
    check(f.status === 401, "a changed body with an old signature is refused", String(f.status));

    // ---------------------------------------------------------- no account enumeration
    const P3 = "+237690009105"; // never asked for a code
    const timed = async (phone) => {
      const t = Date.now();
      const r = await fn("phone-verify", { phone, code: "123456" });
      return { status: r.status, body: await r.text(), ms: Date.now() - t };
    };
    const a = [], b = [];
    for (let i = 0; i < 3; i++) {
      a.push(await timed(P3));
      b.push(await timed(P2)); // existing account, used code
    }
    check(a[0].status === b[0].status && a[0].body === b[0].body, "unknown and existing numbers get the same answer");
    const avg = (xs) => xs.reduce((s, x) => s + x.ms, 0) / xs.length;
    check(Math.abs(avg(a) - avg(b)) < 250, "with similar timing", `${Math.round(avg(a))} ms vs ${Math.round(avg(b))} ms`);
    const pw1 = await auth("token?grant_type=password", { phone: P3, password: "wrong-pass-1", gotrue_meta_security: { captcha_token: TOKEN } });
    const pw2 = await auth("token?grant_type=password", { phone: P2, password: "wrong-pass-1", gotrue_meta_security: { captcha_token: TOKEN } });
    const [e1, e2] = [await pw1.text(), await pw2.text()];
    check(pw1.status === pw2.status && e1 === e2, "password sign-in: same answer for unknown and existing numbers", `${pw1.status} ${e1} | ${pw2.status} ${e2}`);
    const s3 = await sendOtp(P3);
    const s4 = await sendOtp("+237690009106");
    check(s3.status === s4.status, "asking for a code: same answer for any number");

    // ---------------------------------------------------------- the gateway phone is off
    gatewayUp = false;
    const down = await sendOtp("+237690009107");
    const downBody = await down.text();
    check(!down.ok && /sms/i.test(downBody) && !/provider_disabled/.test(downBody), "when the gateway is down the person is told (no silent success)", `${down.status} ${downBody}`);
    console.log(`     measured: gateway down -> HTTP ${down.status} ${downBody.slice(0, 160)}`);
    gatewayUp = true;

    // ---------------------------------------------------------- codes never in the logs
    await sleep(1500);
    const log = process.env.FN_LOG && fs.existsSync(process.env.FN_LOG) ? fs.readFileSync(process.env.FN_LOG, "utf8") : null;
    check(log !== null && log.length > 0, "the functions log was captured");
    const codes = texts.map(codeOf).filter(Boolean);
    check(log !== null && codes.every((c) => !log.includes(c)) && !log.includes("1234567890"), "no code appears in the functions log");
  } else {
    throw new Error("mode must be captcha-fail or flows");
  }
} catch (e) {
  check(false, "the run reached its end", e instanceof Error ? e.message : String(e));
} finally {
  server.close();
}
console.log(`\nAUTH LAB (${mode}): ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
