// Phase 8 (verification queue): texts applicants the result of their verification. Decisions
// queue a message in the database (sms_outbox, migration 0027); pg_cron calls this function with
// the database's notify token when messages wait. The database hands out at most 20 at a time,
// counts each one in the day's SMS budget (decision messages stop at 80 %, so sign-in codes always
// have room) and records the result of each send.
//
// POST {} with header x-notify-token. Answers: 200 { sent, failed } · 403 wrong token ·
// 405 other method · 503 not configured or database unavailable.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Same gateway as the sign-in codes (SMS Gateway for Android). */
async function send(to: string, text: string): Promise<void> {
  const user = Deno.env.get("SMSGATE_USERNAME");
  const pass = Deno.env.get("SMSGATE_PASSWORD");
  if (!user || !pass) throw new Error("gateway not configured");
  const url = Deno.env.get("SMSGATE_URL") ?? "https://api.sms-gate.app/3rdparty/v1/message";
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${user}:${pass}`)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ textMessage: { text }, phoneNumbers: [`+${to}`], ttl: 86400 }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`gateway refused (${res.status})`);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!URL_ || !SERVICE) return json({ error: "unavailable" }, 503);
  const token = req.headers.get("x-notify-token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ error: "forbidden" }, 403);
  const db = createClient(URL_, SERVICE, { auth: { persistSession: false } });

  const { data, error } = await db.rpc("sms_outbox_claim", { p_token: token, p_limit: 20 });
  if (error) return json({ error: error.code === "42501" ? "forbidden" : "unavailable" }, error.code === "42501" ? 403 : 503);
  let sent = 0;
  let failed = 0;
  for (const m of (data ?? []) as { id: string; phone: string; body: string }[]) {
    let ok = true;
    let reason: string | null = null;
    try {
      await send(m.phone, m.body);
    } catch (e) {
      ok = false;
      reason = String((e as Error).message ?? e).slice(0, 200);
    }
    await db.rpc("sms_outbox_result", { p_token: token, p_id: m.id, p_ok: ok, p_error: reason });
    if (ok) sent++;
    else failed++;
  }
  // Numbers and texts are never logged.
  console.log(JSON.stringify({ event: "notify_sms", sent, failed }));
  return json({ sent, failed }, 200);
});
