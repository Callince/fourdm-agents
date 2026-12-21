import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { withCleanup } from "@/server/features/fx";
import { bandOf, delta, BRAND_PILLARS } from "@/lib/measure";
import type { BrandCore, BrandScore, Side } from "@/components/measure/brand/types";
import type { Summary } from "@/components/measure/segments/types";
import type { Scope } from "../period";
import { cached } from "../cache";
import { dailyCsv, externals } from "./data";

/** One side of the score → brand_scores rows (pillar '' = the composite). */
async function persist(s: Scope, side: Side | null) {
  if (!side) return;
  const rows = [
    { pillar: "", score: side.score, value: null as number | null, unit: "score", coverage: side.coverage, status: side.band ?? "not_available", detail: { low: side.low, high: side.high, days: side.days } },
    ...side.pillars.map((p) => ({ pillar: p.key, score: p.score, value: p.signals.find((x) => x.value != null)?.value ?? null, unit: p.signals.find((x) => x.value != null)?.format ?? "", coverage: p.coverage,
      status: p.available ? "ok" : "not_available", detail: { reason: p.reason, basis: p.basis, signals: p.signals.map((x) => ({ key: x.key, value: x.value, display: x.display, score: x.score, blend: x.blend })) } })),
  ];
  await tx([s.tenantId], (q) => q.q(
    `insert into brand_scores (tenant_id, campaign_id, from_date, to_date, pillar, score, value, unit, coverage, status, detail)
     select $1::uuid, $2::uuid, $3::date, $4::date, pillar, score, value, unit, coverage, status, detail
     from jsonb_to_recordset($5::jsonb) as x(pillar text, score float8, value float8, unit text, coverage float8, status text, detail jsonb)
     on conflict (campaign_id, from_date, to_date, pillar) do update set score = excluded.score, value = excluded.value, unit = excluded.unit, coverage = excluded.coverage, status = excluded.status, detail = excluded.detail, computed_at = now()`,
    [s.tenantId, s.campaignId, side.from, side.to, JSON.stringify(rows)]));
}

async function compute(s: Scope): Promise<BrandScore> {
  const [csv, ext] = await Promise.all([dailyCsv(s), externals(s)]);
  const core = await withCleanup([csv.path], () => runPy<BrandCore>("brandscore_compute", {
    daily: csv.path, period: s.period, compare: s.compare, external: { now: ext.now, before: ext.before }, gaps: [...csv.gaps, ...ext.gaps], seed: 7, n_boot: 300,
  }, { timeoutMs: 120_000 }));
  if (!s.compare) core.gaps.push("No comparison period is selected, so the change and what moved the score are not shown.");
  else if (core.compare && core.compare.score == null) core.gaps.push(`There is no data for the comparison period (${s.compare.from} to ${s.compare.to})${core.data.from ? `; data starts on ${core.data.from}` : ""}, so the change is not shown.`);
  if (core.period.score == null) {
    const have = await tx([s.tenantId], (q) => q.one<{ first: string | null; last: string | null }>(
      `select to_char(min(date),'YYYY-MM-DD') first, to_char(max(date),'YYYY-MM-DD') last from ga4_rows where tenant_id = $1`, [s.tenantId]));
    core.gaps.unshift(have?.first
      ? `There is no data between ${s.period.from} and ${s.period.to}. Data is available from ${have.first} to ${have.last}: pick dates inside that range.`
      : `There is no data between ${s.period.from} and ${s.period.to}: no GA4 data has been pulled for this brand yet. Connect GA4 and refresh the data.`);
  }
  await persist(s, core.period);
  await persist(s, core.compare);
  return {
    ...core, campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo }, scope: { period: s.period, compare: s.compare },
    sources: { ...csv.sources, ...ext.sources },
  };
}

/** The brand connect score for a brief and a period, with the comparison side, what moved it and how to read it. */
export const brandScore = (s: Scope, opts: { fresh?: boolean } = {}): Promise<BrandScore> => cached(s, "brand", `score|${s.compareMode}`, () => compute(s), opts);

/** Headline numbers for the overview: the composite and its pillars against the comparison period, with the band. */
export async function summary(s: Scope): Promise<Summary> {
  const b = await brandScore(s);
  const band = bandOf(b.period.score);
  const before = new Map((b.compare?.pillars ?? []).map((p) => [p.key, p.score]));
  const pillars = b.period.pillars.filter((p) => p.score != null).sort((a, c) => c.weight - a.weight).slice(0, 5);
  return {
    note: b.period.score == null ? "The brand connect score could not be computed for this period." : `${band?.label}: ${band?.read} Coverage ${(b.period.coverage * 100).toFixed(0)}% of the score's weight.`,
    band: band ? { label: band.label, tone: band.tone, read: band.read } : null,
    items: [
      { key: "brand_connect", label: "Brand connect score", unit: "score", delta: delta(b.period.score, b.compare?.score ?? null), good: "up", note: b.change?.note },
      ...pillars.map((p) => ({ key: p.key, label: BRAND_PILLARS.find((x) => x.key === p.key)?.label ?? p.label, unit: "score" as const, delta: delta(p.score, before.get(p.key) ?? null), good: "up" as const })),
    ],
  };
}
