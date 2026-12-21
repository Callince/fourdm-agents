import "server-only";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import type { LensKey, LensRow, Period } from "@/lib/measure";
import { TIME_LENSES, type Concentration, type DayPoint, type Significance, type Trend } from "@/components/measure/perf/shared";
import type { Scope } from "../period";
import { lensDailySql, lensRows } from "./lens";

export type SigMetric = "ctr" | "cvr" | "cpa";
export const isSigMetric = (m: unknown): m is SigMetric => m === "ctr" || m === "cvr" || m === "cpa";
type SigInput = Pick<LensRow, "key" | "label" | "impressions" | "clicks" | "conversions" | "spend">;
const slim = (rows: SigInput[]) => rows.slice(0, 2000).map((r) => ({ key: r.key, label: r.label, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, spend: r.spend }));

/** Each row against the rest (Python: bmm.perf). Rows only — CPA then uses the Poisson interval. */
export const significanceOf = (rows: SigInput[], metric: SigMetric) => runPy<Significance>("perf_significance", { rows: slim(rows), metric }, { timeoutMs: 60_000 });

/** Significance for a lens view. For CPA the days of each row are handed over so the interval is a bootstrap over days. */
export async function lensSignificance(s: Scope, opts: { lens: LensKey; filters?: Partial<Record<LensKey, string[]>>; period?: Period; metric: SigMetric }): Promise<Significance> {
  const res = await lensRows(s, { lens: opts.lens, filters: opts.filters, period: opts.period, limit: 2000 });
  if (res.rows.length < 2) return { metric: opts.metric, rows: res.rows.map((r) => ({ key: r.key, label: r.label, value: null, rest_value: null, diff: null, rel_diff: null, low: null, high: null, significant: null, sample_ok: false, verdict: "thin" as const, sample: "" })), method: "A comparison needs at least two rows.", minimums: {} };
  if (opts.metric !== "cpa" || TIME_LENSES.includes(opts.lens)) return significanceOf(res.rows, opts.metric);
  const { sql, params } = await lensDailySql(s, opts);
  const csv = await exportCsv(s.tenantId, sql, params);
  return withCleanup([csv.path], () => runPy<Significance>("perf_significance", { rows: slim(res.rows), metric: "cpa", daily_csv: csv.rows ? csv.path : null }, { timeoutMs: 120_000 }));
}

export const trendOf = (daily: DayPoint[]) => runPy<Trend>("perf_trend", { rows: daily.filter((d) => d.spend != null) }, { timeoutMs: 60_000 });
export const concentrationOf = (rows: Pick<LensRow, "key" | "label" | "spend">[]) => runPy<Concentration>("perf_concentration", { rows: rows.slice(0, 5000).map((r) => ({ key: r.key, label: r.label, spend: r.spend })), top_n: 5 }, { timeoutMs: 30_000 });
