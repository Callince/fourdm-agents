// S5 end to end on a scratch database: demo workbook → register → train → score → export.
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s5-test.mts
// Set PCM_LEADS_FAST=1 for a quicker (smaller forests, lighter search) run; the default is the full pipeline.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { DATA_DIR, tx } from "@/server/db";
import { runPy } from "@/server/py";
import { registerLeadDocument, getDataset, startTraining, getModel, scoreLeads, getBatch, batchCsv, overview, activateModel, explainModel, createTraining } from "@/server/leads";
import { seedDemo } from "@/server/leads/demo";
import type { ValueRole } from "@/server/leads/types";

const pc = (n: number | null | undefined) => (n == null ? "—" : (n * 100).toFixed(2) + "%");
const t0 = Date.now();
const f = await fixture();
console.log("scratch DB:", DATA_DIR);

// 1 — demo workbook, stored the way a brief upload stores it
const dir = path.join(DATA_DIR, "uploads", f.tenantId);
fs.mkdirSync(dir, { recursive: true });
const xlsx = path.join(dir, "lead-register.xlsx");
const demo = await runPy<{ rows: number; new_batches: { name: string; csv: string; rows: number }[] }>("leads_demo", { out_xlsx: xlsx, new_dir: path.join(dir, "new"), rows: 6000, seed: 42 });
const doc = await tx([f.tenantId], (q) => q.one<{ id: string }>(
  `insert into documents (tenant_id, campaign_id, kind, filename, size, path) values ($1,$2,'leads','lead-register.xlsx',$3,$4) returning id`, [f.tenantId, f.campaignId, fs.statSync(xlsx).size, xlsx]));

// 2 — register (the cross-slice interface)
const reg = await registerLeadDocument(f.tenantId, doc!.id);
console.log("\nregisterLeadDocument →", reg.message);
assert.ok(reg.datasetId, "dataset created");
const again = await registerLeadDocument(f.tenantId, doc!.id);
assert.equal(again.datasetId, reg.datasetId, "registering the same document twice is idempotent");
const ds = await getDataset(f.tenantId, reg.datasetId!);
assert.equal(ds.rows, demo.rows);
assert.equal(ds.target_col, "status");
const pii = ds.profile.columns.filter((c) => c.type === "pii").map((c) => `${c.name}:${c.pii}`);
console.log("profile:", ds.rows, "rows ×", ds.profile.n_columns, "cols · types", JSON.stringify(ds.profile.type_counts), "· pii", pii.join(","), "· dates", ds.profile.date_range?.from, "→", ds.profile.date_range?.to);
assert.ok(!JSON.stringify(ds.profile.columns).match(/[a-z0-9.]{3,}@(gmail|yahoo|outlook)\.com/), "emails are masked in the profile");

// a document that is not a leads table says so, and does not throw
const bogus = path.join(dir, "notes.csv");
fs.writeFileSync(bogus, "just one line of prose\n");
const bdoc = await tx([f.tenantId], (q) => q.one<{ id: string }>(`insert into documents (tenant_id, campaign_id, kind, filename, size, path) values ($1,$2,'leads','notes.csv',1,$3) returning id`, [f.tenantId, f.campaignId, bogus]));
const breg = await registerLeadDocument(f.tenantId, bdoc!.id);
assert.equal(breg.datasetId, null);
console.log("bad file →", breg.message);

// 3 — train in the background, poll like the page does
const roles = ds.value_roles as Record<string, ValueRole>;
const { modelId } = await startTraining(f.tenantId, ds.id, { target: "status", roles, targetAccuracy: 0.98, forceKeep: [], exclude: [] });
await assert.rejects(() => createTraining(f.tenantId, ds.id, { target: "status", roles, targetAccuracy: 0.98, forceKeep: [], exclude: [] }), /already training/);
let m = await getModel(f.tenantId, modelId);
let last = -1;
while (m.status === "training") {
  if ((m.progress.step ?? 0) !== last) { last = m.progress.step ?? 0; console.log(`  [${last}/${m.progress.total}] ${m.progress.label}`); }
  await new Promise((r) => setTimeout(r, 1500));
  m = await getModel(f.tenantId, modelId);
}
assert.notEqual(m.status, "error", m.error ?? "");
const mt = m.metrics!, r = m.result!;
console.log(`\nMODEL  ${r.algo_label} · status=${m.status} · active=${m.active} · ${r.seconds}s`);
console.log(`  split            ${r.split.method} — ${r.split.train_rows} train / ${r.split.test_rows} held out`);
console.log(`  HELD-OUT ACCURACY ${pc(mt.accuracy)}  (95% CI ${pc(mt.ci.low)}–${pc(mt.ci.high)})  target ${pc(m.target_accuracy)}`);
console.log(`  majority baseline ${pc(mt.baseline.accuracy)} (always “${mt.baseline.majority_class}”) · lift ${(mt.lift_over_baseline * 100).toFixed(2)} pts`);
console.log(`  balanced acc ${pc(mt.balanced_accuracy)} · precision ${pc(mt.precision)} · recall ${pc(mt.recall)} · F1 ${pc(mt.f1)} · ROC-AUC ${mt.roc_auc?.toFixed(4)} · PR-AUC ${mt.pr_auc?.toFixed(4)}`);
console.log(`  confusion         TP ${mt.confusion.tp} · FP ${mt.confusion.fp} · FN ${mt.confusion.fn} · TN ${mt.confusion.tn} (threshold ${mt.threshold})`);
console.log(`  verdict           ${r.verdict.headline}`);
console.log(`  candidates        ${m.candidates!.map((c) => `${c.label} ${pc(c.cv_accuracy)}${c.selected ? "*" : ""}`).join(" | ")}`);
console.log(`  dropped           ${m.features!.dropped.map((d) => `${d.column}(${d.rule})`).join(", ")}`);
console.log(`  learning curve    ${r.learning_curve.points.map((p) => `${p.n}:${pc(p.cv_accuracy)}`).join(" ")} → ${r.learning_curve.verdict}`);
for (const d of r.diagnosis) console.log(`  diagnosis[${d.severity}] ${d.title}: ${d.finding.slice(0, 150)}`);

// honesty invariants
const c = mt.confusion, n = c.tp + c.fp + c.fn + c.tn;
assert.equal(n, r.split.test_rows);
assert.ok(Math.abs(mt.accuracy - (c.tp + c.tn) / n) < 1e-9, "accuracy is the confusion matrix's accuracy");
assert.equal(m.status, mt.accuracy >= m.target_accuracy && mt.accuracy > mt.baseline.accuracy ? "ready" : "below_target", "status follows held-out accuracy vs target");
assert.equal(r.verdict.met, m.status === "ready");
for (const leak of ["lead_id", "name", "closed_date", "deal_value", "disqualification_reason", "sales_notes", "status"]) assert.ok(!m.features!.used.includes(leak), `${leak} must not be a feature`);
assert.ok(m.active, "first finished model becomes active");
if (m.status === "below_target") assert.ok(r.diagnosis.some((d) => d.severity === "high" || d.severity === "medium"), "a missed target comes with a diagnosis");

// 4 — score new leads (file), then pasted rows with an unseen category and a missing column
const nb = demo.new_batches[0];
const batch = await scoreLeads(f.tenantId, { path: nb.csv, name: nb.name });
const page = await getBatch(f.tenantId, batch.id, { limit: 5 });
console.log(`\nSCORED “${batch.name}”: ${batch.qualified}/${batch.rows} qualified · bands ${JSON.stringify(batch.summary.bands)}`);
for (const row of page.rows.slice(0, 3)) console.log(`  ${(row.probability * 100).toFixed(1)}% ${row.label} [${row.band}] ${row.row.email ?? ""} ${row.row.phone ?? ""} ← ${row.reasons.map((x) => `${x.feature}=${x.value} ${(x.effect * 100).toFixed(0)}pts`).join(", ")}`);
assert.equal(page.total, nb.rows);
assert.equal(batch.rows, nb.rows);
assert.ok(page.rows.every((x) => !String(x.row.email ?? "").match(/^[a-z0-9.]{3,}@/)), "emails masked in the table");
const onlyHot = await getBatch(f.tenantId, batch.id, { band: "Hot", limit: 500 });
assert.equal(onlyHot.total, batch.summary.bands!.Hot);
assert.ok(onlyHot.rows.every((x) => x.band === "Hot"));
const csv = await batchCsv(f.tenantId, batch.id);
assert.equal(csv.csv.trim().split("\r\n").length, nb.rows + 1);
assert.ok(csv.csv.includes("@"), "export keeps full values");
const pasted = await scoreLeads(f.tenantId, { rows: [{ Source: "Podcast Ad", "Purchase Timeline": "Immediately", "Calls Connected": 2, "Calls Attempted": 2, Phone: "+91 9812345670" }, { Source: "Affiliate", "Purchase Timeline": "Just exploring", "Calls Connected": 0, "Calls Attempted": 5 }], name: "pasted", source: "paste" });
console.log(`pasted rows → ${pasted.qualified}/${pasted.rows} qualified · warnings: ${(pasted.summary.warnings ?? []).map((w) => w.slice(0, 90)).join(" | ")}`);
assert.ok(pasted.summary.unseen?.source, "unseen category reported");
assert.ok((pasted.summary.missing_columns ?? []).includes("city"));

// 5 — explanation is optional and absent without a model key; activation; overview
assert.equal(await explainModel(f.tenantId, modelId), null, "PCM_LLM=off → no explanation, no error");
await activateModel(f.tenantId, modelId);
const ov = await overview(f.tenantId);
assert.equal(ov.activeModelId, modelId);
assert.equal(ov.batches.length, 2);
assert.equal(ov.models[0].accuracy, mt.accuracy);

// 6 — seedDemo is idempotent-safe on a brand that already has data only when flagged synthetic; run it on a fresh state check
await seedDemo(f.tenantId, "00000000-0000-0000-0000-000000000000");   // not a demo campaign → must do nothing
assert.equal((await overview(f.tenantId)).datasets.length, 1, "seedDemo does nothing for a non-demo campaign");

console.log(`\nS5 OK in ${((Date.now() - t0) / 1000).toFixed(0)}s — held-out accuracy ${pc(mt.accuracy)} (CI ${pc(mt.ci.low)}–${pc(mt.ci.high)}), baseline ${pc(mt.baseline.accuracy)}, status ${m.status}`);
process.exit(0);
