import "server-only";
import { tx } from "../db";
import { currencyOf, type Campaign } from "../campaigns";
import { displayOf, fillCells, getCells } from "../cells";
import { auditScore, benchmarkDisplay, cellUnit, indexTable, valueDisplay, type IndexRow } from "../indices";
import { INDEX_CATALOGUE, PILLAR_LABEL, type Pillar } from "@/lib/audit";

/** What the /campaigns page shows: the headline score, the index table, the ranked campaigns with verdicts. Read-only. */
type Run = { status: string; output: Record<string, unknown> | null; finished_at: string | null; mode: string | null; gate: { passed?: boolean; reason?: string } | null };
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

async function runs(tenantId: string, cid: string) {
  const rows = await tx([tenantId], (q) => q.q<Run & { agent: string }>(`select agent, status, output, finished_at, mode, gate from agent_runs where campaign_id = $1 and agent in ('features','indices','forensics')`, [cid]));
  return Object.fromEntries(rows.map((r) => [r.agent, r])) as Partial<Record<"features" | "indices" | "forensics", Run>>;
}
const done = (r?: Run) => !!r && (r.status === "done" || r.status === "gate_failed") && !!r.output && !r.output.stub;

function indexView(r: IndexRow, currency: string) {
  const d = (v: number | null) => (v == null ? null : displayOf({ value: v, unit: cellUnit(r) }, currency));
  return {
    index_key: r.index_key, label: r.label, pillar: r.pillar, pillar_label: r.pillar ? PILLAR_LABEL[r.pillar as Pillar] ?? r.pillar : null, tells: r.tells, level: r.level, entity_key: r.entity_key, platform: r.platform,
    value: r.value, unit: r.unit, display: valueDisplay(r, currency), own: benchmarkDisplay(r, "own", currency), category: benchmarkDisplay(r, "category", currency), benchmark_note: r.benchmark_note,
    score: r.score, status: r.status, ci: r.ci_low != null && r.ci_high != null ? `${d(r.ci_low)} to ${d(r.ci_high)}` : null, significant: r.significant, basis: r.basis, reason_na: r.reason_na,
  };
}
export type IndexView = ReturnType<typeof indexView>;

export async function forensicsFor(tenantId: string, campaign: Campaign) {
  const currency = currencyOf(campaign);
  const [r, cells, score, acct, plat] = await Promise.all([runs(tenantId, campaign.id), getCells(tenantId, campaign.id), auditScore(tenantId, campaign.id), indexTable(tenantId, campaign.id, "account"), indexTable(tenantId, campaign.id, "platform")]);
  const map = new Map(cells.map((c) => [c.cell_id, { display: c.display }]));
  const fill = (s: unknown) => (typeof s === "string" ? fillCells(s, map).text : "");
  const order = new Map<string, number>(INDEX_CATALOGUE.map((c, i) => [c.key, i]));
  const s5 = done(r.indices) ? rec(r.indices!.output) : null, s6 = done(r.forensics) ? rec(r.forensics!.output) : null, s4 = done(r.features) ? rec(r.features!.output) : null;
  const s5camp = new Map(arr(s5?.campaigns).map((k) => [String(k.entity_key), k]));
  const judged = arr(s6?.campaigns);
  // Before S6 has run the page still ranks the campaigns by their S5 score, with no verdict.
  const base: Record<string, unknown>[] = judged.length ? judged : arr(s5?.campaigns).map((k, i) => ({ ...k, rank: i + 1, verdict: null, confidence: null, why: "", better: "", drivers: [], flags: [], decomposition: null, lever: null, could_save: null }));
  const campaigns = base.map((k) => {
    const s = s5camp.get(String(k.entity_key));
    const dec = k.decomposition ? rec(k.decomposition) : null;
    return {
      entity_key: String(k.entity_key), platform: String(k.platform ?? ""), campaign: String(k.campaign ?? ""), funnel_stage: String(k.funnel_stage ?? ""), rank: Number(k.rank) || 0,
      verdict: (k.verdict as string | null) ?? null, verdict_rule: String(k.verdict_rule ?? ""), confidence: (k.confidence as string | null) ?? null, headroom: (k.headroom as string | null) ?? null,
      score: (k.score as number | null) ?? null, spend: Number(k.spend) || 0, results: Number(k.results) || 0, cpa: (k.cpa as number | null) ?? null,
      cpa_change_pct: (k.cpa_change_pct as number | null) ?? null, significant: dec ? (dec.significant as boolean | null) : null, metric: dec ? String(dec.metric) : null,
      lever: (k.lever as string | null) ?? null, could_save: (k.could_save as number | null) ?? null, flags: (k.flags as string[] | undefined) ?? [], written: !!k.written,
      why: fill(k.why), better: fill(k.better),
      indices: rec(s?.indices) as Record<string, { value: number | null; display: string; status: string; score: number | null }>,
      show: { spend: displayOf({ value: Number(k.spend) || 0, unit: "currency" }, currency), results: displayOf({ value: Number(k.results) || 0, unit: "count" }, currency), cpa: displayOf({ value: (k.cpa as number | null) ?? null, unit: "currency" }, currency),
        score: displayOf({ value: (k.score as number | null) ?? null, unit: "score" }, currency), change: k.cpa_change_pct == null ? "—" : displayOf({ value: k.cpa_change_pct as number, unit: "pct" }, currency),
        could_save: k.could_save ? displayOf({ value: k.could_save as number, unit: "currency" }, currency) : "—" },
    };
  });
  const totalSave = campaigns.reduce((s, k) => s + (k.could_save ?? 0), 0);
  return {
    audit: { id: campaign.id, brand: campaign.brand, currency, objective_type: campaign.objective_type, window: { from: campaign.start_date, to: campaign.end_date }, is_demo: campaign.is_demo },
    stages: Object.fromEntries((["features", "indices", "forensics"] as const).map((k) => [k, { status: r[k]?.status ?? "not_run", finished_at: r[k]?.finished_at ?? null, mode: r[k]?.mode ?? null, gate_passed: r[k]?.gate?.passed ?? null, gate_reason: r[k]?.gate?.reason ?? "" }])),
    score: score ? { ...score, display: score.value == null ? "—" : displayOf({ value: score.value, unit: "score" }, currency), dropped: (score.dropped ?? []).map((p) => PILLAR_LABEL[p as Pillar] ?? p) } : null,
    indices: acct.filter((x) => order.has(x.index_key)).sort((a, b) => order.get(a.index_key)! - order.get(b.index_key)!).map((x) => indexView(x, currency)),
    recipes: acct.filter((x) => x.index_key.startsWith("recipe:")).map((x) => indexView(x, currency)),
    by_platform: plat.map((x) => indexView(x, currency)),
    benchmarks: s5 ? rec(s5.benchmarks) : null,
    campaigns,
    counts: Object.fromEntries(["scale", "fix", "stop", "insufficient"].map((v) => [v, campaigns.filter((k) => k.verdict === v).length])),
    could_save: { total: totalSave, display: totalSave ? displayOf({ value: totalSave, unit: "currency" }, currency) : "—" },
    platforms: [...new Set(campaigns.map((k) => k.platform))].filter(Boolean), stages_present: [...new Set(campaigns.map((k) => k.funnel_stage))].filter(Boolean),
    strengths: arr(s6?.strengths).map((f) => ({ area: String(f.area ?? ""), label: String(f.label ?? ""), text: fill(f.text) })), weaknesses: arr(s6?.weaknesses).map((f) => ({ area: String(f.area ?? ""), label: String(f.label ?? ""), text: fill(f.text) })),
    side_by_side: s6 ? { ...rec(s6.side_by_side), note: fill(rec(s6.side_by_side).note) } : null,
    anomalies: arr(s6?.anomalies).slice(0, 20),
    writeups: s6 ? rec(s6.writeups) : null,
    parse: s4 ? { classified_spend_share: rec(s4.parse).classified_spend_share ?? null, ga4_matched: rec(s4.ga4_match).matched_spend_share ?? null } : null,
    gaps: [...new Set([...(rec(s5?.coverage).gaps as string[] | undefined ?? []), ...(rec(s6?.coverage).gaps as string[] | undefined ?? [])])],
  };
}

/** The drawer: one campaign's waterfall, its index values with both benchmarks, its ad sets and its creatives' fatigue curves. */
export async function campaignDetail(tenantId: string, campaign: Campaign, key: string) {
  const currency = currencyOf(campaign);
  const [r, cells, own, deeper] = await Promise.all([runs(tenantId, campaign.id), getCells(tenantId, campaign.id, "S6"), indexTable(tenantId, campaign.id, "campaign", { entityKey: key }), indexTable(tenantId, campaign.id, undefined, { like: `${key.replace(/[\\%_]/g, "\\$&")}|%` })]);
  const map = new Map(cells.map((c) => [c.cell_id, { display: c.display }]));
  const fill = (s: unknown) => (typeof s === "string" ? fillCells(s, map).text : "");
  const k = arr(rec(r.forensics?.output).campaigns).find((x) => x.entity_key === key);
  const s = arr(rec(r.indices?.output).campaigns).find((x) => x.entity_key === key);
  if (!k && !s) return null;
  const order = new Map<string, number>(INDEX_CATALOGUE.map((c, i) => [c.key, i]));
  const dec = k?.decomposition ? rec(k.decomposition) : null;
  const d = (v: unknown, unit: "currency" | "pct" | "count" | "score") => displayOf({ value: typeof v === "number" ? v : null, unit }, currency);
  const ra = rec(dec?.rates_a), rb = rec(dec?.rates_b), metric = dec ? String(dec.metric) : "cpa";
  // The waterfall is drawn in currency: each effect's share of the change in cost per result (or per click).
  const prev = typeof ra[metric] === "number" ? (ra[metric] as number) : null, now = typeof rb[metric] === "number" ? (rb[metric] as number) : null;
  const total = typeof dec?.total_pct === "number" ? (dec.total_pct as number) : null;
  const steps = dec && prev != null && now != null && total != null
    ? (["cpm", "ctr", "cvr"] as const).filter((x) => typeof dec[`${x}_pts`] === "number").map((x) => { const pts = dec[`${x}_pts`] as number; const delta = Math.abs(total) > 1e-9 ? (now - prev) * (pts / total) : 0; return { key: x, label: x === "cpm" ? "CPM effect" : x === "ctr" ? "CTR effect" : "CVR effect", pts, pts_display: d(pts, "pct"), delta, delta_display: d(Math.abs(delta), "currency") }; })
    : [];
  const fat = deeper.filter((x) => x.level === "creative" && x.index_key === "fatigue").map((x) => ({ entity_key: x.entity_key, ad: x.entity_key.split("|").slice(3).join("|") || x.entity_key.split("|").slice(2).join("|"), adset: x.entity_key.split("|")[2] ?? "", decay: x.value, decay_display: valueDisplay(x, currency), status: x.status, reason_na: x.reason_na,
    break_x: (x.detail?.break_x as number | null) ?? null, axis: String(x.detail?.exposure_axis ?? ""), fatigued: !!x.detail?.fatigued, curve: (x.detail?.curve as { x: number; ctr: number }[] | undefined) ?? [] })).sort((a, b) => (b.decay ?? -1) - (a.decay ?? -1));
  const sets = new Map<string, { adset: string; rows: Record<string, IndexView> }>();
  for (const x of deeper.filter((y) => y.level === "adset")) { const name = x.entity_key.split("|").slice(2).join("|"); (sets.get(name) ?? sets.set(name, { adset: name, rows: {} }).get(name)!).rows[x.index_key] = indexView(x, currency); }
  const fs = own.find((x) => x.index_key === "freq_sat");
  return {
    entity_key: key, campaign: String(k?.campaign ?? s?.campaign ?? key), platform: String(k?.platform ?? s?.platform ?? ""), funnel_stage: String(k?.funnel_stage ?? s?.funnel_stage ?? ""),
    verdict: (k?.verdict as string | null) ?? null, verdict_rule: String(k?.verdict_rule ?? ""), confidence: (k?.confidence as string | null) ?? null, written: !!k?.written, why: fill(k?.why), better: fill(k?.better),
    drivers: arr(k?.drivers).map((x) => ({ flag: String(x.flag), text: fill(x.text) })),
    show: { spend: d(k?.spend ?? s?.spend, "currency"), results: d(k?.results ?? s?.results, "count"), cpa: d(k?.cpa ?? s?.cpa, "currency"), score: d(k?.score ?? s?.score, "score"), could_save: k?.could_save ? d(k.could_save, "currency") : null },
    could_save_basis: (k?.could_save_basis as string | null) ?? null, lever: (k?.lever as string | null) ?? null,
    waterfall: dec && prev != null && now != null ? { metric, prev, now, prev_display: d(prev, "currency"), now_display: d(now, "currency"), total_display: d(total, "pct"), interval: dec.ci_low != null ? `${d(dec.ci_low, "pct")} to ${d(dec.ci_high, "pct")}` : null,
      significant: (dec.significant as boolean | null) ?? null, period: dec.period, steps } : null,
    indices: own.filter((x) => order.has(x.index_key)).sort((a, b) => order.get(a.index_key)! - order.get(b.index_key)!).map((x) => indexView(x, currency)),
    adsets: [...sets.values()].slice(0, 60), creatives: fat.slice(0, 40),
    reach_curve: (fs?.detail?.curve as { frequency: number; reach_per_spend: number | null }[] | undefined) ?? [], saturation: fs ? indexView(fs, currency) : null,
  };
}
