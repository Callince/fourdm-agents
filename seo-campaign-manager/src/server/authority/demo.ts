import "server-only";
import { tx } from "../db";
import { runPy } from "../py";
import { BACKLINK_COLS, LOCAL_COLS, PROBE_COLS, bulkInsert, type Rec } from "./common";

/**
 * Demo rows for the Authority + AI slice: backlinks, ai_probes (5 runs per prompt per engine, so the rates are
 * real rates) and local_rows. Everything derives from scm.demoworld — synthetic, only ever written for the
 * demo brand, and marked source = 'demo'. Safe to call again: it replaces this campaign's demo rows.
 */
export async function seedDemo(tenantId: string, campaignId: string): Promise<void> {
  const demo = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1`, [campaignId]));
  if (!demo?.is_demo) return; // never a synthetic row for a real brand
  const [bl, ai, lo] = await Promise.all([
    runPy<{ rows: Rec[] }>("backlinks_demo", {}),
    runPy<{ rows: Rec[] }>("aivis_demo", {}),
    runPy<{ rows: Rec[] }>("local_demo", {}),
  ]);
  await tx([tenantId], async (q) => {
    for (const t of ["backlinks", "ai_probes", "local_rows"]) await q.q(`delete from ${t} where campaign_id = $1 and source like 'demo%'`, [campaignId]);
  });
  await bulkInsert(tenantId, "backlinks", BACKLINK_COLS, bl.rows, { campaign_id: campaignId });
  await bulkInsert(tenantId, "ai_probes", PROBE_COLS, ai.rows, { campaign_id: campaignId });
  await bulkInsert(tenantId, "local_rows", LOCAL_COLS, lo.rows, { campaign_id: campaignId });
}
