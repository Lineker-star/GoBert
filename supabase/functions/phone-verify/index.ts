// Phase 5: checks the 6-digit SMS code (at most 5 tries per code, 30 tries per address every
// 10 minutes), then hands Supabase's own sign-in code to Supabase Auth and returns the session.
// Called by the website with { phone, code }. No sign-in needed (people are signing in).
//
// Answers: 200 = the Supabase Auth session (same body as /auth/v1/verify);
//          400 {error:"invalid_otp"} wrong, expired or unknown (same answer whether or not the number exists);
//          429 {error:"too_many_attempts"} 5 wrong tries: ask for a new code;
//          429 {error:"rate_limited"} too many tries from this address.
import { codeHmac, digitsOnly, openOtp, rpc } from "../_shared/sms-code.ts";

const ALLOWED = (Deno.env.get("ALLOWED_ORIGINS") ??
  "https://gobert.online,https://www.gobert.online,http://localhost:3000").split(",").map((s) => s.trim());

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    ...(ALLOWED.includes(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Keep the timing of every refusal alike, so a wrong code and an unknown number look the same. */
const pad = (since: number) => new Promise((r) => setTimeout(r, Math.max(0, 400 - (Date.now() - since))));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return reply(req, { error: "method_not_allowed" }, 405);
  const started = Date.now();

  let body: { phone?: string; code?: string };
  try {
    body = await req.json();
  } catch {
    return reply(req, { error: "invalid_otp" }, 400);
  }
  const phone = digitsOnly(body.phone);
  const code = String(body.code ?? "");
  if (!/^\d{8,15}$/.test(phone) || !/^\d{6}$/.test(code)) return reply(req, { error: "invalid_otp" }, 400);

  // Prefer headers set by the platform's proxy; the first x-forwarded-for entry can be sent by the
  // caller. This per-address limit is only a second line: the 5 tries per code are the real limit.
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ??
    ((req.headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() || "unknown");

  let r: { ok: boolean; reason?: string; otp_enc?: string };
  try {
    r = await rpc("sms_attempt", { p_phone: phone, p_code_hmac: await codeHmac(phone, code), p_ip: ip });
  } catch {
    return reply(req, { error: "unavailable" }, 503);
  }
  if (!r.ok) {
    await pad(started);
    if (r.reason === "locked") return reply(req, { error: "too_many_attempts" }, 429);
    if (r.reason === "rate") return reply(req, { error: "rate_limited" }, 429);
    return reply(req, { error: "invalid_otp" }, 400);
  }

  let token: string;
  try {
    token = await openOtp(r.otp_enc!, phone);
  } catch {
    return reply(req, { error: "invalid_otp" }, 400);
  }
  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const res = await fetch(`${url}/auth/v1/verify`, {
    method: "POST",
    headers: { apikey: anon, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "sms", phone, token }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await pad(started);
    return reply(req, { error: res.status === 429 ? "rate_limited" : "invalid_otp" }, res.status === 429 ? 429 : 400);
  }
  return reply(req, await res.json());
});
