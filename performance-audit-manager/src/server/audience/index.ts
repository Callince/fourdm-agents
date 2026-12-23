import "server-only";
import { tx } from "../db";
import { pathsFor, type Paths } from "./paths";

/**
 * Audience & funnel — what other parts of the app read (slice E's dashboard, the /audience page).
 * Everything here comes from the S7 stage's stored result and the `segments` table: nothing is recomputed, so a figure
 * on a page is always the figure the stage registered.
 */
export type FunnelStageRow = {
  stage: string; label: string; value: number | null; history_value: number | null; from: string | null; rate_from_prev: number | null;
  benchmark_own: number | null; benchmark_category: number | null; category_brands: number | null; gap_pts: number | null;
  ci_low: number | null; ci_high: number | null; significant: boolean | null; missing: string | null;
};
export type FunnelCore = { stages: FunnelStageRow[]; worst_stage: string | null; worst_basis: string | null; leak_index: number | null };
export type Funnel = FunnelCore & {
  available: boolean; scope: "overall" | "platform" | "campaign" | "audience"; depth: "aggregate" | "user_level" | null;
  platform: string | null; campaign: string | null; entity_key: string | null; audience_type: string | null; note: string;
};
export type SegmentRow = {
  key: string; name: string; definition: string; ga4_definition: Record<string, unknown> | null; size: number | null; size_basis: string;
  recency_days: number | null; destination: string; use_next: string; overlap: { with: string; pct: number | null; rule: string | null }[];
};
type Stored = { output: Record<string, unknown>; markdown: string; mode: string | null; gate: Record<string, unknown> | null; finished_at: string | null; status: string };

/** The S7 stage's stored result for an audit, or null when it has not finished a run. */
export async function audienceRun(tenantId: string, campaignId: string): Promise<Stored | null> {
  const r = await tx([tenantId], (q) => q.one<Stored>(
    `select output, markdown, mode, gate, to_char(finished_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') finished_at, status from agent_runs where campaign_id = $1 and agent = 'audience'`, [campaignId]));
  return r && r.output && (r.status === "done" || r.status === "gate_failed") && !(r.output as { stub?: boolean }).stub ? r : null;
}

const rate = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || b === 0 ? null : a / b);

/** Sum several campaign funnels into one (rates and the own-history benchmark recomputed from the sums; intervals are not carried). */
export function combineFunnels(parts: FunnelCore[]): FunnelCore {
  if (!parts.length) return { stages: [], worst_stage: null, worst_basis: null, leak_index: null };
  const order = parts[0].stages.map((s) => s.stage);
  const sum = (k: "value" | "history_value", st: string) => {
    const vals = parts.map((p) => p.stages.find((s) => s.stage === st)?.[k]).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  let prev: string | null = null;
  const stages: FunnelStageRow[] = order.map((st) => {
    const first = parts.map((p) => p.stages.find((s) => s.stage === st)).find(Boolean)!;
    const value = sum("value", st), hist = sum("history_value", st);
    const allMissing = parts.every((p) => p.stages.find((s) => s.stage === st)?.missing);
    const r = prev && value != null ? rate(value, sum("value", prev)) : null;
    const own = prev && value != null ? rate(hist, sum("history_value", prev)) : null;
    const row: FunnelStageRow = {
      stage: st, label: first.label, value: allMissing ? null : value, history_value: hist, from: prev, rate_from_prev: allMissing ? null : r, benchmark_own: allMissing ? null : own,
      benchmark_category: null, category_brands: null, gap_pts: r != null && own != null && !allMissing ? (r - own) * 100 : null, ci_low: null, ci_high: null, significant: null, missing: allMissing ? first.missing : null,
    };
    if (row.value != null) prev = st;
    return row;
  });
  const short = stages.filter((s) => s.rate_from_prev != null && s.benchmark_own).map((s) => ({ s, sf: 1 - s.rate_from_prev! / s.benchmark_own! }));
  if (!short.length) {
    const post = stages.filter((s) => s.rate_from_prev != null && s.stage !== "impressions" && s.stage !== "link_clicks");
    const w = post.sort((a, b) => a.rate_from_prev! - b.rate_from_prev!)[0];
    return { stages, worst_stage: w?.stage ?? null, worst_basis: w ? "lowest post-click rate — no history to compare with" : null, leak_index: null };
  }
  const worst = short.reduce((a, b) => (b.sf > a.sf ? b : a));
  return {
    stages, leak_index: 100 * (1 - short.reduce((k, x) => k * Math.min(1, 1 - x.sf), 1)),
    worst_stage: worst.sf > 0 ? worst.s.stage : null, worst_basis: worst.sf > 0 ? "furthest below the brand's own history" : "no stage is below the brand's own history",
  };
}

/**
 * The funnel for an audit: overall, for one platform, for one campaign (`entity_key`), or for every campaign aimed at one
 * audience type (`audience_type`: broad | interest | lookalike | retargeting | …). `available: false` with the reason when
 * the stage has not run or the selection has no funnel.
 */
export async function funnelFor(tenantId: string, campaignId: string, f: { platform?: string; entity_key?: string; audience_type?: string } = {}): Promise<Funnel> {
  const base = { platform: f.platform ?? null, campaign: null, entity_key: f.entity_key ?? null, audience_type: f.audience_type ?? null };
  const empty = (note: string, scope: Funnel["scope"] = "overall", depth: Funnel["depth"] = null): Funnel =>
    ({ available: false, scope, depth, ...base, stages: [], worst_stage: null, worst_basis: null, leak_index: null, note });
  const run = await audienceRun(tenantId, campaignId);
  if (!run) return empty("The audience and funnel stage has not finished a run for this audit yet.");
  const o = run.output as { depth?: Funnel["depth"]; funnel?: FunnelCore & { by_platform?: (FunnelCore & { platform: string })[]; by_campaign?: (FunnelCore & { platform: string; campaign: string; entity_key: string })[] }; tiers?: { by_campaign?: { entity_key: string; audience_type?: string }[] } };
  const depth = o.depth ?? null, fn = o.funnel;
  if (!fn || !Array.isArray(fn.stages)) return empty("The stage ran but produced no funnel (no ad or GA4 rows for this audit).", "overall", depth);
  const core = (x: FunnelCore): FunnelCore => ({ stages: x.stages, worst_stage: x.worst_stage ?? null, worst_basis: x.worst_basis ?? null, leak_index: x.leak_index ?? null });
  if (f.entity_key) {
    const c = (fn.by_campaign ?? []).find((x) => x.entity_key === f.entity_key);
    if (!c) return empty("No funnel is stored for this campaign — it has neither ad delivery nor matched GA4 sessions in the audit.", "campaign", depth);
    return { available: true, scope: "campaign", depth, ...base, platform: c.platform, campaign: c.campaign, ...core(c), note: "" };
  }
  if (f.audience_type) {
    const keys = new Set((o.tiers?.by_campaign ?? []).filter((t) => (t.audience_type ?? "") === f.audience_type).map((t) => t.entity_key));
    const parts = (fn.by_campaign ?? []).filter((x) => keys.has(x.entity_key) && (!f.platform || x.platform === f.platform));
    if (!parts.length) return empty("No campaign with matched GA4 sessions is aimed at this audience type.", "audience", depth);
    return { available: true, scope: "audience", depth, ...base, ...combineFunnels(parts), note: `Sum of ${parts.length === 1 ? "one campaign" : "the campaigns"} aimed at this audience type; intervals are not shown for a combined selection.` };
  }
  if (f.platform) {
    const p = (fn.by_platform ?? []).find((x) => x.platform === f.platform);
    if (!p) return empty("No funnel is stored for this platform.", "platform", depth);
    return { available: true, scope: "platform", depth, ...base, ...core(p), note: "" };
  }
  return { available: true, scope: "overall", depth, ...base, ...core(fn), note: "" };
}

/** The segments to build next, as the stage wrote them (empty until S7 has run). The app recommends only — nothing is pushed. */
export const segmentsFor = (tenantId: string, campaignId: string): Promise<SegmentRow[]> =>
  tx([tenantId], (q) => q.q<SegmentRow>(
    `select key, name, definition, ga4_definition, size::float8 size, size_basis, recency_days, destination, use_next, coalesce(overlap, '[]'::jsonb) overlap from segments where campaign_id = $1 order by id`, [campaignId]));

export { pathsFor, type Paths };
