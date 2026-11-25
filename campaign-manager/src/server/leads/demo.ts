import "server-only";
import path from "node:path";
import fs from "node:fs";
import { DATA_DIR, tx } from "../db";
import { runPy } from "../py";
import { createTraining, ingestLeadFile, runTraining, scoreLeads } from "./index";
import type { ValueRole } from "./types";

type DemoOut = { xlsx: string; rows: number; new_batches: { name: string; csv: string; rows: number; week_start: string }[] };

/**
 * Demo brand only: a synthetic lead register goes through the REAL pipeline — the same ingest, the same
 * scikit-learn training, the same held-out evaluation. Whatever accuracy that produces is what the demo shows;
 * the generator adds realistic noise and is not tuned towards the 98% target (see python/pcm/leads/demo.py).
 */
export async function seedDemo(tenantId: string, campaignId: string): Promise<void> {
  const [camp, have] = await tx([tenantId], async (q) => [
    await q.one<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1`, [campaignId]),
    await q.one<{ id: string }>(`select id from lead_datasets where (profile->>'synthetic')::boolean is true limit 1`),
  ] as const);
  if (!camp?.is_demo) return;           // synthetic rows never appear for a real brand
  if (have) return;                     // already seeded

  const dir = path.join(DATA_DIR, "uploads", tenantId);
  fs.mkdirSync(dir, { recursive: true });
  const xlsx = path.join(dir, "voltra-lead-register-demo.xlsx");
  const demo = await runPy<DemoOut>("leads_demo", { out_xlsx: xlsx, new_dir: path.join(dir, "demo-new-leads"), rows: 6000, seed: 42 }, { timeoutMs: 120_000 });

  const doc = await tx([tenantId], (q) => q.one<{ id: string }>(
    `insert into documents (tenant_id, campaign_id, kind, filename, mime, size, path, status, text_excerpt)
     values ($1,$2,'leads',$3,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',$4,$5,'analysed',$6) returning id`,
    [tenantId, campaignId, "Voltra lead register (synthetic demo).xlsx", fs.statSync(xlsx).size, xlsx, "Synthetic demo lead register generated for the demo brand."]));
  const { datasetId, profile } = await ingestLeadFile(tenantId, { path: xlsx, name: "Voltra lead register (synthetic demo).xlsx", campaignId, documentId: doc!.id, synthetic: true });

  const t = profile.targets.find((x) => x.candidate);
  if (!t) return;
  const roles: Record<string, ValueRole> = {};
  for (const v of t.values) roles[v.value] = v.suggest;
  const modelId = await createTraining(tenantId, datasetId, { target: t.column, roles, targetAccuracy: 0.98, forceKeep: [], exclude: [] });
  await runTraining(tenantId, modelId);
  const m = await tx([tenantId], (q) => q.one<{ status: string; active: boolean }>(`select status, active from lead_models where id = $1`, [modelId]));
  if (!m || m.status === "error" || m.status === "training") return;

  // "Present" leads: four weekly batches of new, outcome-less leads scored with the trained model.
  for (const b of demo.new_batches) {
    await scoreLeads(tenantId, { modelId, path: b.csv, name: `${b.name} (synthetic demo)`, source: "demo", at: `${b.week_start}T18:00:00+05:30` });
  }
}
