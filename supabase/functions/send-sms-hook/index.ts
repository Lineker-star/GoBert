// Supabase Auth "Send SMS" hook → SMS Gateway for Android (sms-gate.app), Orange SMS API as backup.
//
// Supabase calls this function every time it needs to text a sign-in code. The request is signed
// (Standard Webhooks, refused after 5 minutes) and its id may be used only once.
//
// Phase 5: Supabase's own code is NOT texted. It is stored encrypted (database function sms_issue,
// which also applies the country list, the per-number limits and the daily budget) and the person
// receives a separate 6-digit code that only the phone-verify function accepts, 5 tries at most.
// The code never appears in a log.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   SEND_SMS_HOOK_SECRET   the "v1,whsec_…" secret shown when you create the hook
//   SMSGATE_USERNAME       from the SMS Gateway app (Settings → Cloud server)
//   SMSGATE_PASSWORD       from the SMS Gateway app
//   SMSGATE_URL            optional, defaults to https://api.sms-gate.app/3rdparty/v1/message
// Backup provider, used when the gateway phone has not been seen for SMS_GATE_STALE_MINUTES
// (default 15) or refuses the message. Off until all four are set:
//   ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET   Orange Developer application (SMS Cameroon)
//   ORANGE_SENDER                            the sender number of the contract, e.g. +2376XXXXXXXX
//   ORANGE_SMS_ENABLED=true
import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import { codeHmac, digitsOnly, newCode, rpc, sealOtp } from "../_shared/sms-code.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
// Supabase Auth passes a hook's own message to the person only when the hook answers HTTP 200
// with an "error" object; any other status becomes a generic 500. Requests that are not from
// Supabase Auth (bad signature, wrong method) get a real error status.
const fail = (status: number, message: string) => json({ error: { http_code: status, message } }, 200);
const reject = (status: number, message: string) => json({ error: { http_code: status, message } }, status);

// What Supabase Auth shows the person for each refusal (the web app maps "rate"/"too many").
const REFUSALS: Record<string, [number, string]> = {
  country: [400, "This phone number's country is not served"],
  bad_phone: [400, "Invalid phone number"],
  phone_limit: [429, "Too many codes for this number, try again later"],
  budget: [429, "Too many SMS today, try again later or sign in with email"],
  replay: [409, "Duplicate request"],
  bad_request: [400, "Missing phone or code"],
};

type Sender = (to: string, text: string) => Promise<void>;

const smsGate: Sender = async (to, text) => {
  const user = Deno.env.get("SMSGATE_USERNAME");
  const pass = Deno.env.get("SMSGATE_PASSWORD");
  if (!user || !pass) throw new Error("gateway not configured");
  const url = Deno.env.get("SMSGATE_URL") ?? "https://api.sms-gate.app/3rdparty/v1/message";
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${user}:${pass}`)}`, "Content-Type": "application/json" },
    // Codes expire in 5 minutes: don't let the phone send a stale one later.
    body: JSON.stringify({ textMessage: { text }, phoneNumbers: [`+${to}`], ttl: 300 }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`gateway refused (${res.status})`);
};

/** True when the gateway phone checked in recently (or we cannot tell). */
async function gatewayAlive(): Promise<boolean> {
  const user = Deno.env.get("SMSGATE_USERNAME");
  const pass = Deno.env.get("SMSGATE_PASSWORD");
  const base = (Deno.env.get("SMSGATE_URL") ?? "https://api.sms-gate.app/3rdparty/v1/message").replace(/\/messages?$/, "");
  try {
    const res = await fetch(`${base}/devices`, { headers: { Authorization: `Basic ${btoa(`${user}:${pass}`)}` }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return true;
    const devices = (await res.json()) as { lastSeen?: string }[];
    const stale = Number(Deno.env.get("SMS_GATE_STALE_MINUTES") ?? 15) * 60_000;
    return devices.some((d) => d.lastSeen && Date.now() - Date.parse(d.lastSeen) < stale);
  } catch {
    return true;
  }
}

const orange: Sender = async (to, text) => {
  const id = Deno.env.get("ORANGE_CLIENT_ID");
  const secret = Deno.env.get("ORANGE_CLIENT_SECRET");
  const sender = Deno.env.get("ORANGE_SENDER");
  if (!id || !secret || !sender) throw new Error("orange not configured");
  const tok = await fetch("https://api.orange.com/oauth/v3/token", {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(8_000),
  });
  if (!tok.ok) throw new Error(`orange token refused (${tok.status})`);
  const { access_token } = (await tok.json()) as { access_token: string };
  const from = `tel:+${digitsOnly(sender)}`;
  const res = await fetch(`https://api.orange.com/smsmessaging/v1/outbound/${encodeURIComponent(from)}/requests`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ outboundSMSMessageRequest: { address: `tel:+${to}`, senderAddress: from, outboundSMSTextMessage: { message: text } } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`orange refused (${res.status})`);
};

const orangeOn = () => Deno.env.get("ORANGE_SMS_ENABLED") === "true";

Deno.serve(async (req) => {
  if (req.method !== "POST") return reject(405, "method not allowed");
  const hookSecret = Deno.env.get("SEND_SMS_HOOK_SECRET");
  if (!hookSecret) return fail(500, "SMS gateway is not configured");

  const payload = await req.text();
  let data: { user: { phone?: string }; sms: { otp: string } };
  try {
    const wh = new Webhook(hookSecret.replace(/^v1,whsec_/, ""));
    data = wh.verify(payload, Object.fromEntries(req.headers)) as typeof data;
  } catch {
    return reject(401, "invalid signature");
  }

  const phone = digitsOnly(data.user?.phone);
  const otp = String(data.sms?.otp ?? "");
  if (!phone || !/^\d{4,10}$/.test(otp)) return fail(400, "missing phone or code");

  const code = newCode();
  let verdict: string;
  try {
    verdict = await rpc<string>("sms_issue", {
      p_hook_id: req.headers.get("webhook-id") ?? "",
      p_phone: phone,
      p_code_hmac: await codeHmac(phone, code),
      p_otp_enc: await sealOtp(otp, phone),
    });
  } catch {
    return fail(503, "SMS service unavailable, try again shortly");
  }
  if (verdict !== "ok") {
    const [status, message] = REFUSALS[verdict] ?? [400, "SMS refused"];
    console.log(JSON.stringify({ event: "sms_refused", reason: verdict }));
    return fail(status, message);
  }

  const text = `GoBert : votre code est ${code}. Ne le partagez avec personne. / Your code is ${code}.`;
  const order: [string, Sender][] = orangeOn() && !(await gatewayAlive()) ? [["orange", orange]] : [["gateway", smsGate]];
  if (orangeOn() && order[0][0] === "gateway") order.push(["orange", orange]);
  for (const [name, send] of order) {
    try {
      await send(phone, text);
      console.log(JSON.stringify({ event: "sms_sent", via: name }));
      return json({});
    } catch (e) {
      console.log(JSON.stringify({ event: "sms_send_failed", via: name, error: e instanceof Error ? e.message : "error" }));
    }
  }
  return fail(502, "SMS could not be sent, try again shortly");
});
