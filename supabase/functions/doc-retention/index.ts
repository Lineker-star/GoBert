// Phase 8 (item 4): the retention rule for identity documents. The database decides which files
// are due (migration 0026: applications rejected more than 180 days ago, accounts deleted more
// than 30 days ago) but cannot delete storage files itself, so pg_cron calls this function every
// night with the retention token. It deletes the due files through the Storage API, then tells
// the database, which marks them and writes one audit line per file.
//
// POST {} with header x-retention-token (the database's own token; nobody else has it).
// Answers: 200 { deleted, failed } · 403 wrong token · 405 other method · 503 unavailable.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!URL_ || !SERVICE) return json({ error: "unavailable" }, 503);
  const token = req.headers.get("x-retention-token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ error: "forbidden" }, 403);
  const db = createClient(URL_, SERVICE, { auth: { persistSession: false } });

  let deleted = 0;
  let failed = 0;
  // A few rounds of at most 200 files, so one night handles a backlog without a long request.
  for (let round = 0; round < 5; round++) {
    const { data, error } = await db.rpc("doc_retention_due", { p_token: token, p_limit: 200 });
    if (error) return json({ error: error.code === "42501" ? "forbidden" : "unavailable" }, error.code === "42501" ? 403 : 503);
    const due = (data ?? []) as { doc_id: string; path: string }[];
    if (due.length === 0) break;
    // A file already missing from storage is not an error: the rule only needs it gone.
    const { error: rmError } = await db.storage.from("provider-docs").remove(due.map((d) => d.path));
    if (rmError) return json({ error: "storage", deleted, failed: failed + due.length }, 503);
    const { data: n, error: doneError } = await db.rpc("doc_retention_done", { p_token: token, p_ids: due.map((d) => d.doc_id) });
    if (doneError) return json({ error: "unavailable", deleted, failed: failed + due.length }, 503);
    const marked = typeof n === "number" ? n : 0;
    deleted += marked;
    failed += due.length - marked;
    if (marked === 0) break; // nothing moved: stop rather than loop
  }
  return json({ deleted, failed }, 200);
});
