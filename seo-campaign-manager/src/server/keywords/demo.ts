import "server-only";
import { tx } from "../db";
import { runPy } from "../py";
import { insertDomainKeywords, insertRankHistory, insertSerpRows, upsertKwMetrics, type DomainKwRow, type MetricRow, type SerpRow } from "./store";

type DemoRows = { kw_metrics: MetricRow[]; domain_keywords: DomainKwRow[]; serp_rows: SerpRow[]; rank_history: [string, string, number, string][]; today: string };

/**
 * Demo brand only: keyword metrics, what each domain ranks for (12 monthly snapshots), today's results pages and
 * 16 months of the brand's daily positions — all derived from scm.demoworld, so they agree with the demo
 * Search Console rows. Idempotent: the campaign's demo rows are replaced.
 */
export async function seedDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1`, [campaignId]));
  if (!c?.is_demo) throw new Error("Demo keyword data can only be loaded into the demo campaign");
  const d = await runPy<DemoRows>("kwselect_demo", {}, { timeoutMs: 120_000 });
  await tx([tenantId], async (q) => {
    await q.q(`delete from domain_keywords where campaign_id = $1 and source = 'demo'`, [campaignId]);
    await q.q(`delete from serp_rows where campaign_id = $1 and source = 'demo'`, [campaignId]);
    await q.q(`delete from rank_history where campaign_id = $1 and source = 'demo'`, [campaignId]);
  });
  await upsertKwMetrics(tenantId, d.kw_metrics);
  await insertDomainKeywords(tenantId, campaignId, d.domain_keywords);
  await insertSerpRows(tenantId, campaignId, d.serp_rows);
  await insertRankHistory(tenantId, campaignId, d.rank_history.map(([keyword, date, position, url]) => ({ keyword, date, position, url, source: "demo" })));
  await tx([tenantId], async (q) => {
    for (const t of ["kw_metrics", "domain_keywords", "serp_rows", "rank_history"]) await q.q(`analyze ${t}`).catch(() => {});
  });
}
