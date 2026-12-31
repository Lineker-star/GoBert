// Shared by send-sms-hook and phone-verify (Phase 5).
//
// Keys come from SEND_SMS_HOOK_SECRET, which both functions already have: one key to fingerprint
// the 6-digit code people receive (HMAC, so the database never holds the code itself) and one to
// encrypt Supabase's own sign-in code while it waits in the database (AES-GCM).
const enc = new TextEncoder();

async function baseKey(): Promise<CryptoKey> {
  const secret = Deno.env.get("SEND_SMS_HOOK_SECRET");
  if (!secret) throw new Error("SEND_SMS_HOOK_SECRET missing");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function derive(label: string): Promise<ArrayBuffer> {
  return crypto.subtle.sign("HMAC", await baseKey(), enc.encode(`gobert-sms-v1:${label}`));
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const digitsOnly = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "");

/** A uniformly random 6-digit code (rejection sampling, no modulo bias). */
export function newCode(): string {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4_294_000_000) return String(buf[0] % 1_000_000).padStart(6, "0");
  }
}

export async function codeHmac(phoneDigits: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", await derive("hmac"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${phoneDigits}:${code}`)));
}

async function aesKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", await derive("aes"), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function sealOtp(otp: string, phoneDigits: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(phoneDigits) }, await aesKey(), enc.encode(otp));
  const out = new Uint8Array(iv.length + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), iv.length);
  return b64(out);
}

export async function openOtp(sealed: string, phoneDigits: string): Promise<string> {
  const raw = unb64(sealed);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(phoneDigits) }, await aesKey(), raw.slice(12));
  return new TextDecoder().decode(pt);
}

/** Calls a service-role-only database function through PostgREST. */
export async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("database is not configured");
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`${name} failed (${res.status})`);
  return (await res.json()) as T;
}
