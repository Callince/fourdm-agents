import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { withCleanup } from "@/server/features/fx";
import type { BrandCore, BrandHistory } from "@/components/measure/brand/types";
import type { Scope } from "../period";
import { cached } from "../cache";
import { dailyCsv } from "./data";

/**
 * The score over time, up to the end of the period. weekly: the 28 days ending each week; monthly: each calendar month.
 * Reach is left out of the series (it is measured for the selected period only), so coverage is below 100% by design.
 */
export function brandHistory(s: Scope, grain: "weekly" | "monthly" = "weekly", opts: { fresh?: boolean } = {}): Promise<BrandHistory> {
  return cached(s, "brand", `history|${grain}`, async () => {
    const csv = await dailyCsv(s);
    const core = await withCleanup([csv.path], () => runPy<BrandCore>("brandscore_compute", { daily: csv.path, period: s.period, compare: null, history: grain, n_boot: 20, seed: 7 }, { timeoutMs: 120_000 }));
    const points = core.history ?? [];
    const rows = points.filter((p) => p.score != null).map((p) => ({ from_date: p.from, to_date: p.to, score: p.score, coverage: p.coverage, status: p.band ?? "", detail: { pillars: p.pillars, series: grain } }));
    if (rows.length)
      await tx([s.tenantId], (q) => q.q(
        `insert into brand_scores (tenant_id, campaign_id, from_date, to_date, pillar, score, unit, coverage, status, detail)
         select $1::uuid, $2::uuid, from_date, to_date, '', score, 'score', coverage, status, detail
         from jsonb_to_recordset($3::jsonb) as x(from_date date, to_date date, score float8, coverage float8, status text, detail jsonb)
         on conflict (campaign_id, from_date, to_date, pillar) do nothing`, [s.tenantId, s.campaignId, JSON.stringify(rows)])).catch(() => {});
    return {
      grain, window: grain === "weekly" ? "the 28 days ending each week" : "each calendar month", points,
      note: "Each point scores its own window against the brand's history of equal-length windows. Reach is left out of the series: it is measured for the selected period only.",
      gaps: points.length ? [] : ["There is not enough history to draw the score over time: it needs at least one full window of data."],
    };
  }, opts);
}
