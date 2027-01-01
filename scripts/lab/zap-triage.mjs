// Test Lab, Phase 6 item 10: reads the OWASP ZAP JSON reports in a folder, prints every alert with its
// risk, and fails on any High alert that is not accepted below with a written reason.
//
//   node scripts/lab/zap-triage.mjs zap-out
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "zap-out";
// High alerts judged not to be real problems: plugin, where (every instance must match), and a reason
// a reviewer can check.
const ACCEPTED_HIGH = [
  { plugin: "43", where: /^http:\/\/localhost:3000\/_next\/image\?/, reason: "Source Code Disclosure - File Inclusion on /_next/image: ZAP only compares the optimiser's error answers for url=/image and a random value. The optimiser serves images from the app's own public folder (no outside host in production builds) and never returns source files." },
  { plugin: "40018", where: /\/rest\/v1\/rpc\/search_providers$/, params: ["p_offset", "p_limit", "p_city", "p_service", "p_kind", "p_query"],
    reason: "Boolean SQL injection guess on search_providers(): the function builds no SQL text; integer parameters are cast by the API before it runs (quoted strings fail with 400) and text parameters are compared as values. ZAP compared error or rate-limit answers. Proven each run by the attack job checks \"injection: ZAP's ... payloads on search_providers ...\"." },
];
const accepted = (r) => ACCEPTED_HIGH.find((a) => a.plugin === String(r.id) && r.uris.length > 0 && r.uris.every((u) => a.where.test(u))
  && (!a.params || r.params.every((p) => a.params.includes(p))));

const RISK = ["Informational", "Low", "Medium", "High"];
const rows = [];
let reports = 0;
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("openapi"))) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  reports++;
  for (const site of j.site ?? []) {
    for (const a of site.alerts ?? []) {
      rows.push({ scan: f.replace(/\.json$/, ""), risk: Number(a.riskcode), name: a.name ?? a.alert, id: a.pluginid, n: a.instances?.length ?? Number(a.count ?? 0),
                  example: a.instances?.[0]?.uri ?? "", uris: (a.instances ?? []).map((i) => i.uri ?? ""), params: (a.instances ?? []).map((i) => i.param ?? "") });
    }
  }
}
if (!reports) {
  console.log("::error::no ZAP report found");
  process.exit(1);
}
rows.sort((a, b) => b.risk - a.risk || a.scan.localeCompare(b.scan));
const lines = ["| Scan | Risk | Alert | Plugin | Instances | Example |", "|---|---|---|---|---|---|"];
for (const r of rows) lines.push(`| ${r.scan} | ${RISK[r.risk]} | ${r.name} | ${r.id} | ${r.n} | ${r.example.replace(/\|/g, "%7C").slice(0, 90)} |`);
const table = lines.join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## OWASP ZAP alerts\n\n${table}\n`);
fs.writeFileSync(path.join(dir, "triage.md"), table + "\n");

const high = rows.filter((r) => r.risk >= 3 && !accepted(r));
for (const r of rows.filter((r) => r.risk >= 3 && accepted(r))) console.log(`accepted High: ${r.scan} ${r.name} (plugin ${r.id}): ${accepted(r).reason}`);
for (const r of high) console.log(`::error title=ZAP High::${r.scan}: ${r.name} (plugin ${r.id}) at ${r.example}`);
console.log(`\n${rows.length} alert types across ${reports} scans; ${rows.filter((r) => r.risk === 3).length} High, ${rows.filter((r) => r.risk === 2).length} Medium; ${high.length} High not accepted`);
process.exit(high.length ? 1 : 0);
