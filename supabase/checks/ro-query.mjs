// Read-only query against the HOSTED GoBert database, through Supabase's read-only endpoint
// (the database itself refuses any write). For schema and counts only: never select personal data.
//   SUPABASE_ACCESS_TOKEN=... node supabase/checks/ro-query.mjs file.sql
import { readFileSync } from "node:fs";

const REF = "dpziqhptuvjqbikrvcju";
const token = process.env.SUPABASE_ACCESS_TOKEN;
const file = process.argv[2];
if (!token || !file) {
  console.error("usage: SUPABASE_ACCESS_TOKEN=... node supabase/checks/ro-query.mjs <file.sql>");
  process.exit(2);
}
const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query/read-only`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ query: readFileSync(file, "utf8") }),
  signal: AbortSignal.timeout(120_000),
});
const text = await res.text();
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  process.exit(1);
}
process.stdout.write(text);
