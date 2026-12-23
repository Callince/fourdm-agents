import "server-only";
import { tx } from "../db";
import { displayOf, type Cell } from "../cells";
import { INDEX_CATALOGUE, PILLAR_LABEL, type Pillar } from "@/lib/audit";

/** One stored index value with its catalogue label. */
export type IndexRow = {
  index_key: string; label: string; pillar: string | null; tells: string; level: string; entity_key: string; platform: string;
  value: number | null; unit: string; benchmark_own: number | null; benchmark_category: number | null; benchmark_note: string;
  score: number | null; status: "good" | "watch" | "poor" | "na"; ci_low: number | null; ci_high: number | null; significant: boolean | null;
  basis: string; reason_na: string | null; detail: Record<string, unknown> | null; cell_id: string | null; display: string | null;
};
const CAT = new Map<string, (typeof INDEX_CATALOGUE)[number]>(INDEX_CATALOGUE.map((c) => [c.key, c]));
export const indexLabel = (key: string) => CAT.get(key)?.label ?? key;

/** Rows of `index_values` for an audit, with labels and the display string of each value (from the numbers register). `level` narrows to one level. */
export async function indexTable(tenantId: string, campaignId: string, level?: "account" | "platform" | "campaign" | "adset" | "creative", opts: { entityKey?: string; like?: string } = {}): Promise<IndexRow[]> {
  const where = [`v.campaign_id = $1`], params: unknown[] = [campaignId];
  if (level) { params.push(level); where.push(`v.level = $${params.length}`); }
  if (opts.entityKey != null) { params.push(opts.entityKey); where.push(`v.entity_key = $${params.length}`); }
  if (opts.like) { params.push(opts.like); where.push(`v.entity_key like $${params.length}`); }
  const rows = await tx([tenantId], (q) => q.q<Omit<IndexRow, "label" | "pillar" | "tells">>(
    `select v.index_key, v.level, v.entity_key, v.platform, v.value::float8 value, v.unit, v.benchmark_own::float8 benchmark_own, v.benchmark_category::float8 benchmark_category, v.benchmark_note,
            v.score::float8 score, v.status, v.ci_low::float8 ci_low, v.ci_high::float8 ci_high, v.significant, v.basis, v.reason_na, v.detail, v.cell_id, c.display
       from index_values v left join cells c on c.campaign_id = v.campaign_id and c.cell_id = v.cell_id
      where ${where.join(" and ")} order by v.level, v.entity_key, v.index_key`, params));
  const order = new Map<string, number>(INDEX_CATALOGUE.map((c, i) => [c.key, i]));
  return rows
    .map((r) => ({ ...r, label: CAT.get(r.index_key)?.label ?? (r.detail as { label?: string } | null)?.label ?? r.index_key, pillar: CAT.get(r.index_key)?.pillar ?? null, tells: CAT.get(r.index_key)?.tells ?? "" }))
    .sort((a, b) => a.level.localeCompare(b.level) || a.entity_key.localeCompare(b.entity_key) || (order.get(a.index_key) ?? 99) - (order.get(b.index_key) ?? 99));
}

export type AuditScore = { value: number | null; objective_type: string; cell_id: string; dropped: string[]; pillars: { pillar: Pillar; label: string; score: number; weight: number; indices: string[] }[] };
/** The headline Performance Audit Score of the audit's latest S5 run, or null when S5 has not run. */
export async function auditScore(tenantId: string, campaignId: string): Promise<AuditScore | null> {
  const r = await tx([tenantId], (q) => q.one<{ score: AuditScore | null }>(`select output->'score' score from agent_runs where campaign_id = $1 and agent = 'indices' and status in ('done','gate_failed')`, [campaignId]));
  const s = r?.score;
  if (!s || typeof s !== "object" || !Array.isArray(s.pillars)) return null;
  return { ...s, pillars: s.pillars.map((p) => ({ ...p, label: p.label ?? PILLAR_LABEL[p.pillar] ?? p.pillar })) };
}

const CELL_UNIT: Record<string, Cell["unit"]> = { mei: "x", freq_sat: "x", hhi: "ratio", fragmentation: "ratio" };
/** The unit an index value is PRINTED in (the stored unit, except the multiples). */
export const cellUnit = (r: { index_key: string; unit: string }): Cell["unit"] => CELL_UNIT[r.index_key] ?? (r.unit as Cell["unit"]);
type Benched = { index_key: string; unit: string; benchmark_own: number | null; benchmark_category: number | null; detail?: Record<string, unknown> | null };
/** How one of an index's two benchmarks is printed. Indices that are themselves a comparison say so instead of repeating a number. */
export function benchmarkDisplay(r: Benched, which: "own" | "category", currency: string): string {
  const v = which === "own" ? r.benchmark_own : r.benchmark_category;
  if (r.index_key === "mei") { const x = (which === "own" ? r.detail?.vs_own : r.detail?.vs_category) as number | null | undefined; return x == null ? "—" : `${displayOf({ value: x, unit: "x" })} against it`; }
  if (v == null) return "—";
  if (which === "own" && ["cpa_decomp", "funnel_leak", "pacing"].includes(r.index_key)) return "the baseline";
  return displayOf({ value: v, unit: cellUnit(r) }, currency);
}
/** The printed value of a stored index row (its registered cell when it has one). */
export function valueDisplay(r: { index_key: string; unit: string; value: number | null; display?: string | null; reason_na: string | null; detail?: Record<string, unknown> | null }, currency: string): string {
  if (r.display) return r.display;
  if (r.value == null) return r.reason_na ? "data needed" : r.detail?.computed ? "not reached" : "—";
  return displayOf({ value: r.value, unit: cellUnit(r) }, currency);
}
