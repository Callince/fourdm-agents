// Audience-flow report: .xlsx and .pdf from the stored design and audit. Scratch DB, demo brand, no model.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off OUT=<dir> node --conditions=react-server --import tsx scripts/flow-report-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { runAgent } from "@/server/agents/pipeline";
import { runFlow } from "@/server/flow";
import { exportFlow } from "@/server/flow/report";
import { getCampaign } from "@/server/campaigns";
import { runPy } from "@/server/py";
import { seedDemo as seedAds } from "@/server/pastdata/demo";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const f = await fixture();
await seedAds(f.tenantId, f.campaignId);
for (const a of ["past", "objective", "budget", "algorithms", "benchmarks", "architect"] as const) await runAgent(f.tenantId, f.campaignId, a);
const c = await getCampaign(f.tenantId, f.campaignId);
assert.equal(await exportFlow(f.tenantId, c, "pdf"), null, "nothing to export before the design");
ok("no report before the flow is designed");

await runFlow(f.tenantId, f.campaignId, "design");
const d1 = (await exportFlow(f.tenantId, c, "pdf"))!;
assert.equal(d1.bytes.subarray(0, 5).toString(), "%PDF-");
assert.match(d1.narrative.headline, /has not been audited/);
ok(`design-only report: a valid PDF (${Math.round(d1.bytes.length / 1024)} KB) that says the audit has not been run`);

await runFlow(f.tenantId, f.campaignId, "audit");
const out = process.env.OUT ?? fs.mkdtempSync("/tmp/flow-report-");
fs.mkdirSync(out, { recursive: true });
const x = (await exportFlow(f.tenantId, c, "xlsx"))!, p = (await exportFlow(f.tenantId, c, "pdf"))!;
fs.writeFileSync(path.join(out, x.filename), x.bytes);
fs.writeFileSync(path.join(out, p.filename), p.bytes);
assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
assert.equal(p.bytes.subarray(0, 5).toString(), "%PDF-");
const nar = p.narrative;
assert.equal(nar.mode, "rules");
assert.ok(nar.action_plan.length >= 3 && nar.action_plan.every((a) => a.finding_ids.length && a.action && a.owner && a.when));
assert.ok(nar.segments.length >= 4 && nar.segments.every((s) => s.plain && s.readiness));
assert.match(nar.executive_summary, /out of 100/);
ok(`report with the audit: ${x.filename} (${Math.round(x.bytes.length / 1024)} KB) and ${p.filename} (${Math.round(p.bytes.length / 1024)} KB); ${nar.action_plan.length} actions, each tied to a finding`);

// The workbook: read it back.
const probe = path.join(out, "_probe.py");
fs.writeFileSync(probe, `import json,sys,openpyxl\nwb=openpyxl.load_workbook(sys.argv[1])\nprint(json.dumps({n:[wb[n].max_row,wb[n].max_column] for n in wb.sheetnames}))\n`);
const { execFileSync } = await import("node:child_process");
const { pythonBin } = await import("@/server/py");
const sheets = JSON.parse(execFileSync(pythonBin(), [probe, path.join(out, x.filename)]).toString());
fs.rmSync(probe);
for (const s of ["Summary", "Architecture", "Desired flow", "Website audit", "Action plan", "Journeys walked", "Site map", "Campaign tagging"]) assert.ok(sheets[s], `sheet ${s}`);
assert.equal(sheets["Action plan"][0] - 1, nar.action_plan.length);
assert.ok(sheets["Desired flow"][0] > 10 && sheets["Website audit"][0] > 3);
ok(`workbook sheets: ${Object.entries(sheets).map(([k, v]) => `${k} (${(v as number[])[0] - 1})`).join(", ")}`);

// The narrative is cached: a second export does not rewrite it.
const t0 = Date.now();
const again = (await exportFlow(f.tenantId, c, "pdf"))!;
assert.deepEqual(again.narrative, nar);
ok(`second download reuses the written summary (${Date.now() - t0} ms)`);
void runPy;
console.log(`\nFLOW REPORT OK — ${n} checks\nFiles: ${out}`);
process.exit(0);
