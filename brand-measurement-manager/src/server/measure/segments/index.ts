import "server-only";
import { tx } from "@/server/db";
import { delta, ratio } from "@/lib/measure";
import type { Board, FitResult, Segment, Summary } from "@/components/measure/segments/types";
import type { Scope } from "../period";
import { applyNames, dataDepth, fitJob } from "./fit";

type FitRow = { id: string; created_at: string; ms: number | null; level: string; method: string; chosen: string; compare_mode: string; result: FitResult };
type SegRow = { id: string; idx: number; key: string; draft_name: string; name: string; name_edited: boolean };

/** The stored fit for this brief and period: the one for the selected comparison, else the newest for the period. */
export async function storedFit(s: Scope): Promise<{ fit: FitRow; result: FitResult } | null> {
  const got = await tx([s.tenantId], async (q) => {
    const fit = await q.one<FitRow>(
      `select id, created_at, ms, level, method, chosen, compare_mode, result from seg_fits
       where campaign_id = $1 and from_date = $2 and to_date = $3 order by (compare_mode = $4) desc, created_at desc limit 1`, [s.campaignId, s.period.from, s.period.to, s.compareMode]);
    if (!fit) return null;
    const segs = await q.q<SegRow>(`select id, idx, key, draft_name, name, name_edited from seg_segments where fit_id = $1 order by idx`, [fit.id]);
    return { fit, segs };
  });
  if (!got) return null;
  const { fit, segs } = got;
  const by = new Map(segs.map((g) => [g.idx, g]));
  const names = segs.map((g) => ({ draft: g.draft_name, name: g.name }));
  // text blocks first (they print the draft names), then the segment rows themselves
  const result: FitResult = { ...fit.result, learnings: applyNames(fit.result.learnings, names), nurture: applyNames(fit.result.nurture, names) };
  result.segments = (fit.result.segments ?? []).map((g: Segment) => { const row = by.get(g.idx); return { ...g, id: row?.id, name: row?.name ?? g.draft_name, name_edited: row?.name_edited ?? false }; });
  return { fit, result };
}

/** Everything the Segments & nurture page shows. Never fits by itself: a fit is a job the user starts. */
export async function segmentBoard(s: Scope, canEdit = false): Promise<Board> {
  const [depth, stored, job] = await Promise.all([dataDepth(s), storedFit(s), fitJob(s)]);
  const gaps: string[] = [];
  if (!depth.sessions && depth.level === "cell")
    gaps.push(depth.first ? `There is no GA4 data between ${s.period.from} and ${s.period.to}. Data is available from ${depth.first} to ${depth.last}: pick dates inside that range.` : "No GA4 data has been pulled for this brand yet. Connect GA4 and refresh the data.");
  if (!stored && depth.sessions) gaps.push("Segments have not been fitted for this period yet. Use Fit segments: it takes under a minute.");
  if (stored && stored.fit.compare_mode !== s.compareMode) gaps.push("These segments were fitted with a different comparison period. Refit to see movement against the comparison now selected.");
  return {
    campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo }, period: s.period, compare: s.compare,
    fitted: !!stored?.result.fitted, depth,
    fit: stored ? { id: stored.fit.id, created_at: String(stored.fit.created_at), ms: stored.fit.ms, level: stored.fit.level, method: stored.fit.method, chosen: stored.fit.chosen, compare_mode: stored.fit.compare_mode } : null,
    result: stored?.result ?? null, gaps: [...gaps, ...(stored?.result.gaps ?? [])],
    job: job ? { id: job.id, status: job.status, log: job.log ?? [], error: job.error, started_at: String(job.started_at), finished_at: job.finished_at ? String(job.finished_at) : null } : null,
    can_edit: canEdit,
  };
}

/** Rename a segment (an analyst's final name replaces the rule-written draft). */
export async function renameSegment(tenantId: string, id: string, name: string): Promise<{ id: string; name: string; draft_name: string } | null> {
  return tx([tenantId], (q) => q.one<{ id: string; name: string; draft_name: string }>(
    `update seg_segments set name = case when $2 = '' then draft_name else $2 end, name_edited = ($2 <> '' and $2 <> draft_name) where id = $1 returning id, name, draft_name`, [id, name.trim().slice(0, 80)]));
}

/** Headline numbers for the overview: read from the stored fit only (no model is run here). */
export async function summary(s: Scope): Promise<Summary> {
  const stored = await storedFit(s);
  const r = stored?.result;
  if (!r?.fitted || !r.overall) return { items: [], note: "Segments have not been fitted for this period yet." };
  const tr = r.trend;
  const sum = (tier: string, side: "now" | "before") => {
    const segs = r.segments.filter((g) => g.tier === tier);
    if (!segs.length) return side === "now" ? 0 : tr ? 0 : null;
    if (side === "now") return segs.reduce((t, g) => t + (g.share ?? 0), 0);
    return tr ? segs.reduce((t, g) => t + (g.trend?.share_before ?? 0), 0) : null;
  };
  const before = tr ? tr.segments.reduce((a, t) => ({ k: a.k + (t.rate_before ?? 0) * t.size_before, n: a.n + t.size_before }), { k: 0, n: 0 }) : null;
  const top = [...r.segments].sort((a, b) => (b.key_event_rate ?? 0) - (a.key_event_rate ?? 0))[0];
  const chosen = r.compared?.chosen === "autoencoder" ? r.compared.autoencoder : r.compared?.baseline;
  return {
    note: r.method,
    items: [
      { key: "segments", label: "Segments", unit: "count", delta: delta(r.segments.length, null), good: "none" },
      { key: "high_intent_share", label: "High-intent share of " + r.overall.size_unit, unit: "pct", delta: delta(sum("high_intent", "now"), sum("high_intent", "before")), good: "up" },
      { key: "cold_share", label: "Cold share of " + r.overall.size_unit, unit: "pct", delta: delta(sum("cold", "now"), sum("cold", "before")), good: "down" },
      { key: "key_event_rate", label: "Key-event rate", unit: "pct", delta: delta(r.overall.key_event_rate, before ? ratio(before.k, before.n) : null), good: "up" },
      { key: "best_segment_rate", label: `Key-event rate, ${top?.name ?? "best segment"}`, unit: "pct", delta: delta(top?.key_event_rate ?? null, top?.trend?.rate_before ?? null), good: "up" },
      { key: "stability", label: "Segment stability (bootstrap Jaccard)", unit: "num", delta: delta(chosen?.stability ?? null, null), good: "none" },
    ],
  };
}
