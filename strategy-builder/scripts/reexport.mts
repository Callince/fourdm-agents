// Re-make the downloads from a finished run already stored in SB_DATA_DIR (no model, no tool), and print what the
// run really cost from the usage ledger (every attempt, including replies that were cut off).
import fs from "node:fs";
import path from "node:path";
import { sys } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { exportReport, REPORTS, type ReportKey } from "@/server/reports";

const out = process.env.SB_OUT_DIR!;
const c0 = (await sys<{ id: string; tenant_id: string }>(`select id, tenant_id from campaigns order by created_at desc limit 1`))[0];
const c = await getCampaign(c0.tenant_id, c0.id);
const u = await sys<{ model: string; calls: number; tin: number; tout: number; usd: number }>(`select model, count(*)::int calls, sum(tokens_in)::int tin, sum(tokens_out)::int tout, sum(cost_usd)::float8 usd from llm_usage where campaign_id = $1 group by 1 order by 5 desc`, [c.id]);
console.log("usage ledger (every attempt):", u, "total $" + u.reduce((s, x) => s + (x.usd ?? 0), 0).toFixed(2));
for (const k of Object.keys(REPORTS) as ReportKey[]) {
  try {
    const f = await exportReport(c.tenant_id, c, k);
    fs.writeFileSync(path.join(out, f.filename), f.bytes);
    console.log(`export ${k.padEnd(18)} ok ${f.filename} ${Math.round(f.bytes.length / 1024)}KB`);
  } catch (e) {
    console.log(`export ${k.padEnd(18)} FAILED: ${(e as Error).message}`);
  }
}
process.exit(0);
