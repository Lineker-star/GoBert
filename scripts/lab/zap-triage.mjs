// Test Lab, Phase 6 item 10: reads the OWASP ZAP JSON reports in a folder, prints every alert with its
// risk, and fails on any High alert that is not accepted below with a written reason.
//
//   node scripts/lab/zap-triage.mjs zap-out
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "zap-out";
// pluginid -> why it is not a real problem here. Each entry needs a reason a reviewer can check.
const ACCEPTED_HIGH = {};

const RISK = ["Informational", "Low", "Medium", "High"];
const rows = [];
let reports = 0;
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  reports++;
  for (const site of j.site ?? []) {
    for (const a of site.alerts ?? []) {
      rows.push({ scan: f.replace(/\.json$/, ""), risk: Number(a.riskcode), name: a.name ?? a.alert, id: a.pluginid, n: a.instances?.length ?? Number(a.count ?? 0),
                  example: a.instances?.[0]?.uri ?? "" });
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

const high = rows.filter((r) => r.risk >= 3 && !ACCEPTED_HIGH[r.id]);
for (const r of high) console.log(`::error title=ZAP High::${r.scan}: ${r.name} (plugin ${r.id}) at ${r.example}`);
console.log(`\n${rows.length} alert types across ${reports} scans; ${rows.filter((r) => r.risk === 3).length} High, ${rows.filter((r) => r.risk === 2).length} Medium; ${high.length} High not accepted`);
process.exit(high.length ? 1 : 0);
