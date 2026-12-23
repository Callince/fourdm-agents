import "server-only";
import { tx } from "../db";
import { currencyOf, getCampaign } from "../campaigns";
import { getCells } from "../cells";
import { PLATFORMS, TIERS, type Verdict } from "@/lib/audit";
import { asArr, asNum, asStr, obj } from "../agents/shared";
import { pickResultCol, RESULT_LABEL } from "../strategy/data";
import { loadPrior } from "../report";

/**
 * The live dashboard. It READS: the canonical facts (fact_daily, fact_ga4_daily, dim_entity), the stored stage results
 * and the numbers register. It computes nothing a stage should have computed — sums and ratios of stored facts only —
 * and every filter (campaign, platform, audience type) is applied in SQL on the facts.
 */
export type DashFilters = { platform?: string | null; campaign?: string | null; audience?: string | null };
type Num = number | null;
export type DashCampaign = { entity_key: string; platform: string; campaign: string; funnel_stage: string; audience_type: string; spend: number; impressions: number; clicks: number; results: number; cpa: Num; ctr: Num; cpm: Num; sessions: Num; key_events: Num; verdict: Verdict | null; confidence: string | null; score: Num; lever: string | null };
export type DashStage = { stage: string; label: string; value: Num; rate_from_prev: Num; benchmark_own: Num; gap_pts: Num };
export type Dashboard = {
  campaign: { id: string; name: string; brand: string; start_date: string | null; end_date: string | null; currency: string; is_demo: boolean; objective_type: string; status: string };
  built: boolean; has_facts: boolean; as_of: string | null; result: { key: string; label: string; cost: string };
  filters: { platforms: { key: string; label: string }[]; campaigns: { entity_key: string; platform: string; campaign: string }[]; audiences: string[]; applied: DashFilters; filtered: boolean };
  score: { value: number; display: string; pillars: { pillar: string; label: string; score: number; weight: Num }[] } | null;
  kpis: { spend: number; impressions: number; clicks: number; results: number; cpa: Num; ctr: Num; cpm: Num; cvr: Num; sessions: Num; key_events: Num; days: number };
  trend: { week: string; spend: number; results: number; cpa: Num; clicks: number }[];
  funnel: { stages: DashStage[]; worst_stage: string | null; source: "stage" | "facts" | "none"; note: string; depth: string | null };
  paths: { source: string; nodes: { name: string }[]; links: { source: number; target: number; value: number }[]; note: string; filtered_note: string | null };
  campaigns: DashCampaign[];
  tiers: { overall: Record<string, number> | null; rows: { campaign: string; platform: string; sessions: Num; bounced: number; browsing: number; evaluating: number; high_intent: number }[]; method: string; labels: Record<string, string> };
  segments: { key: string; name: string; definition: string; size: Num; size_basis: string; recency_days: Num; destination: string; use_next: string; exclusions: string[] }[];
  indices: { index_key: string; label: string; display: string; status: string; benchmark_own: Num; benchmark_category: Num; unit: string; tells: string; reason_na: string | null }[];
  notes: string[];
};

const PL = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.label])) as Record<string, string>;
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : Number(v) || 0);

export async function dashboardFor(tenantId: string, campaignId: string, f: DashFilters = {}): Promise<Dashboard> {
  const c = await getCampaign(tenantId, campaignId);
  const currency = currencyOf(c);
  const applied: DashFilters = { platform: f.platform || null, campaign: f.campaign || null, audience: f.audience || null };
  const filtered = !!(applied.platform || applied.campaign || applied.audience);
  const [{ prior, runs }, col, cells] = await Promise.all([loadPrior(tenantId, campaignId), pickResultCol(tenantId, campaignId, c.objective_type), getCells(tenantId, campaignId)]);
  const disp = new Map(cells.map((k) => [k.cell_id, k.display]));
  const RL = RESULT_LABEL[col];
  // The filter, once, as SQL over the facts joined to the campaign-level entity.
  const where = `f.campaign_id = $1 and f.in_window and ($2::text is null or f.platform = $2) and ($3::text is null or d.entity_key = $3) and ($4::text is null or d.audience_type = $4)`;
  const params = [campaignId, applied.platform, applied.campaign, applied.audience];
  const join = `left join dim_entity d on d.campaign_id = f.campaign_id and d.level = 'campaign' and d.platform = f.platform and d.campaign = f.campaign`;
  const data = await tx([tenantId], async (q) => {
    const rows = await q.q<Record<string, unknown>>(
      `select f.platform, f.campaign, coalesce(max(d.entity_key), lower(f.platform || '|' || f.campaign)) entity_key, coalesce(max(d.funnel_stage), '') funnel_stage, coalesce(max(d.audience_type), '') audience_type,
              sum(f.spend)::float8 spend, sum(f.impressions)::float8 impressions, sum(f.clicks)::float8 clicks, sum(f.${col})::float8 results, count(distinct f.date)::int days
         from fact_daily f ${join} where ${where} group by 1, 2 order by 6 desc limit 400`, params);
    const ga = await q.q<Record<string, unknown>>(
      `select f.platform, f.campaign, sum(f.sessions)::float8 sessions, sum(f.engaged_sessions)::float8 engaged, sum(f.key_events)::float8 key_events
         from fact_ga4_daily f ${join} where ${where} and f.campaign <> '' group by 1, 2`, params);
    const trend = await q.q<Record<string, unknown>>(
      `select to_char(date_trunc('week', f.date)::date, 'YYYY-MM-DD') week, sum(f.spend)::float8 spend, sum(f.${col})::float8 results, sum(f.clicks)::float8 clicks
         from fact_daily f ${join} where ${where} group by 1 order by 1`, params);
    const opts = await q.q<{ entity_key: string; platform: string; campaign: string; audience_type: string }>(
      `select d.entity_key, d.platform, d.campaign, d.audience_type from dim_entity d where d.campaign_id = $1 and d.level = 'campaign' order by d.platform, d.campaign limit 500`, [campaignId]);
    const days = await q.one<{ days: number; to: string | null }>(`select count(distinct f.date)::int days, to_char(max(f.date), 'YYYY-MM-DD') "to" from fact_daily f ${join} where ${where}`, params);
    const segs = await q.q<Record<string, unknown>>(`select key, name, definition, size, size_basis, recency_days, destination, use_next, overlap from segments where campaign_id = $1 order by size desc nulls last limit 60`, [campaignId]);
    const idx = await q.q<Record<string, unknown>>(`select index_key, value, unit, benchmark_own, benchmark_category, status, reason_na, cell_id from index_values where campaign_id = $1 and level = 'account' order by index_key limit 80`, [campaignId]);
    return { rows, ga, trend, opts, days, segs, idx };
  });

  const S6 = obj(prior.forensics?.output), S7 = obj(prior.audience?.output), S5 = obj(prior.indices?.output);
  const verdicts = new Map(asArr(S6.campaigns).map(obj).map((r) => [`${asStr(r.platform)}|${asStr(r.campaign)}`, r]));
  const gaBy = new Map(data.ga.map((r) => [`${r.platform}|${r.campaign}`, r]));
  const campaigns: DashCampaign[] = data.rows.map((r) => {
    const k = `${r.platform}|${r.campaign}`, v = verdicts.get(k), g = gaBy.get(k);
    const spend = n(r.spend), imp = n(r.impressions), clicks = n(r.clicks), results = n(r.results);
    const vd = asStr(v?.verdict);
    return { entity_key: String(r.entity_key), platform: String(r.platform), campaign: String(r.campaign), funnel_stage: String(r.funnel_stage ?? ""), audience_type: String(r.audience_type ?? ""), spend, impressions: imp, clicks, results,
      cpa: div(spend, results), ctr: div(clicks * 100, imp), cpm: div(spend * 1000, imp), sessions: g ? n(g.sessions) : null, key_events: g ? n(g.key_events) : null,
      verdict: (["scale", "fix", "stop", "insufficient"].includes(vd) ? vd : null) as Verdict | null, confidence: asStr(v?.confidence) || null, score: asNum(v?.score), lever: asStr(v?.lever) || null };
  });
  const sum = (k: "spend" | "impressions" | "clicks" | "results") => campaigns.reduce((s, r) => s + r[k], 0);
  const sessions = data.ga.reduce((s, r) => s + n(r.sessions), 0), keyEvents = data.ga.reduce((s, r) => s + n(r.key_events), 0), engaged = data.ga.reduce((s, r) => s + n(r.engaged), 0);
  const kpis = { spend: sum("spend"), impressions: sum("impressions"), clicks: sum("clicks"), results: sum("results"), cpa: div(sum("spend"), sum("results")), ctr: div(sum("clicks") * 100, sum("impressions")), cpm: div(sum("spend") * 1000, sum("impressions")),
    cvr: div(sum("results") * 100, sum("clicks")), sessions: data.ga.length ? sessions : null, key_events: data.ga.length ? keyEvents : null, days: data.days?.days ?? 0 };
  const notes: string[] = [];

  // Funnel: the stage's own (slice C) when it has one for this filter; else the plain funnel from the stored facts.
  let funnel: Dashboard["funnel"] = { stages: [], worst_stage: null, source: "none", note: "", depth: asStr(S7.depth) || null };
  try {
    const { funnelFor } = await import("../audience");
    const fu = await funnelFor(tenantId, campaignId, { platform: applied.platform ?? undefined, entity_key: applied.campaign ?? undefined, audience_type: applied.audience ?? undefined });
    const st = (fu?.stages ?? []).filter((s) => s.value != null);
    if (fu?.available && st.length) funnel = { stages: st.map((s) => ({ stage: s.stage, label: s.label, value: s.value, rate_from_prev: s.rate_from_prev, benchmark_own: s.benchmark_own, gap_pts: s.gap_pts })), worst_stage: fu.worst_stage, source: "stage", note: fu.note ?? "", depth: fu.depth ?? funnel.depth };
  } catch { /* slice C's module is optional here */ }
  if (!funnel.stages.length && !filtered) {
    const st = asArr(obj(S7.funnel).stages).map(obj).filter((s) => asNum(s.value) != null);
    if (st.length) funnel = { stages: st.map((s) => ({ stage: asStr(s.stage), label: asStr(s.label) || asStr(s.stage), value: asNum(s.value), rate_from_prev: asNum(s.rate_from_prev), benchmark_own: asNum(s.benchmark_own), gap_pts: asNum(s.gap_pts) })), worst_stage: asStr(obj(S7.funnel).worst_stage) || null, source: "stage", note: "From the Audience & funnel stage.", depth: funnel.depth };
  }
  if (!funnel.stages.length && kpis.impressions > 0) {
    const raw: [string, string, Num][] = [["impressions", "Impressions", kpis.impressions], ["clicks", "Clicks", kpis.clicks], ["sessions", "Paid sessions (GA4)", kpis.sessions], ["engaged", "Engaged sessions", data.ga.length ? engaged : null], ["results", RL.many[0].toUpperCase() + RL.many.slice(1), col === "impressions" ? null : kpis.results]];
    const st = raw.filter((r) => r[2] != null && (r[2] as number) > 0);
    funnel = { stages: st.map((r, i) => ({ stage: r[0], label: r[1], value: r[2], rate_from_prev: i ? div(r[2] as number, st[i - 1][2] as number) : null, benchmark_own: null, gap_pts: null })), worst_stage: null, source: "facts",
      note: "Computed from the stored daily facts for this filter: platform impressions and clicks, GA4 sessions matched to the campaigns, and platform-reported results. No benchmark is attached to a filtered funnel.", depth: funnel.depth };
  }

  const P = obj(S7.paths);
  const paths = { source: asStr(P.source) || "none", nodes: asArr(P.nodes).map(obj).map((x) => ({ name: asStr(x.name, 80) })).filter((x) => x.name).slice(0, 60),
    links: asArr(P.links).map(obj).map((l) => ({ source: n(l.source), target: n(l.target), value: n(l.value) })).filter((l) => l.value > 0).slice(0, 160), note: asStr(P.note, 400),
    filtered_note: filtered ? "Path flows are stored for all paid traffic; they are not re-cut by this filter." : null };
  // A flow chart needs a graph without loops: links are added largest first, and one that would close a loop is left out.
  {
    const ok = paths.links.filter((l) => Number.isInteger(l.source) && Number.isInteger(l.target) && l.source >= 0 && l.target >= 0 && l.source < paths.nodes.length && l.target < paths.nodes.length && l.source !== l.target).sort((a, b) => b.value - a.value);
    const out = new Map<number, number[]>();
    const reaches = (from: number, to: number, seen = new Set<number>()): boolean => from === to || (!seen.has(from) && (seen.add(from), (out.get(from) ?? []).some((nx) => reaches(nx, to, seen))));
    const kept: typeof ok = [];
    for (const l of ok) { if (reaches(l.target, l.source)) continue; kept.push(l); out.set(l.source, [...(out.get(l.source) ?? []), l.target]); }
    paths.links = kept;
  }

  const tiersO = obj(S7.tiers);
  const tk = ["bounced", "browsing", "evaluating", "high_intent"] as const;
  const shares = (row: Record<string, unknown>) => { const v = tk.map((k) => asNum(row[k]) ?? 0); const s = v.reduce((a, b) => a + b, 0); return s > 0 ? v.map((x) => (x / s) * 100) : null; };
  const inFilter = new Set(campaigns.map((r) => `${r.platform}|${r.campaign}`));
  const tierRows = asArr(tiersO.by_campaign).map(obj).filter((r) => shares(r) && (!filtered || inFilter.has(`${asStr(r.platform)}|${asStr(r.campaign)}`))).map((r) => { const s = shares(r)!; return { campaign: asStr(r.campaign), platform: asStr(r.platform), sessions: asNum(r.sessions), bounced: s[0], browsing: s[1], evaluating: s[2], high_intent: s[3] }; })
    .sort((a, b) => (b.sessions ?? 0) - (a.sessions ?? 0)).slice(0, 40);
  const ovS = !filtered && Object.keys(obj(tiersO.overall)).length ? shares(obj(tiersO.overall)) : null;
  const wsum = tierRows.reduce((s, r) => s + (r.sessions ?? 0), 0);
  const overall = ovS ? Object.fromEntries(tk.map((k, i) => [k, ovS[i]])) : tierRows.length && wsum > 0 ? Object.fromEntries(tk.map((k) => [k, tierRows.reduce((s, r) => s + r[k] * (r.sessions ?? 0), 0) / wsum])) : null;

  const acct = new Map(asArr(S5.account).map(obj).map((r) => [asStr(r.index_key), r]));
  const idxRows = (data.idx.length ? data.idx : asArr(S5.account).map(obj)).map((r) => {
    const a = acct.get(asStr(r.index_key)) ?? {};
    const cid = asStr(r.cell_id) || asStr(a.cell_id);
    return { index_key: asStr(r.index_key), label: asStr(a.label) || asStr(r.index_key), display: disp.get(cid) ?? (asStr(a.display) || (asNum(r.value) != null ? String(Math.round(asNum(r.value)! * 100) / 100) : "—")), status: asStr(r.status) || "na", benchmark_own: asNum(r.benchmark_own), benchmark_category: asNum(r.benchmark_category), unit: asStr(r.unit), tells: asStr(a.tells), reason_na: asStr(r.reason_na) || null };
  });
  const sc = obj(S5.score);
  const score = asNum(sc.value) != null ? { value: asNum(sc.value)!, display: disp.get(asStr(sc.cell_id)) ?? String(Math.round(asNum(sc.value)!)), pillars: asArr(sc.pillars).map(obj).filter((p) => asNum(p.score) != null).map((p) => ({ pillar: asStr(p.pillar), label: asStr(p.label) || asStr(p.pillar), score: asNum(p.score)!, weight: asNum(p.weight) })) } : null;
  const ovl = asArr(S7.overlap).map(obj);
  const segments = data.segs.map((s) => {
    const key = String(s.key), ex = new Set<string>();
    for (const o of ovl) if ((asStr(o.a) === key || asStr(o.b) === key) && asStr(o.rule)) ex.add(asStr(o.rule));
    for (const o of asArr(s.overlap).map(obj)) if (asStr(o.rule)) ex.add(asStr(o.rule));
    return { key, name: String(s.name), definition: asStr(s.definition, 400), size: asNum(s.size), size_basis: asStr(s.size_basis) || "observed", recency_days: asNum(s.recency_days), destination: asStr(s.destination), use_next: asStr(s.use_next, 400), exclusions: [...ex].slice(0, 6) };
  });

  if (!data.rows.length) notes.push(filtered ? "No facts match this filter in the audit window." : "The canonical facts are empty: run the audit (S4 builds them) to fill the dashboard.");
  if (!prior.forensics) notes.push("Campaign verdicts appear once Campaign forensics (S6) has run.");
  if (!prior.audience) notes.push("Tiers, the stage funnel, paths and segments appear once Audience & funnel (S7) has run.");
  if (!score) notes.push("The headline score appears once Measurement indices (S5) has run.");
  if (applied.audience) notes.push("The audience filter uses the audience type parsed from each campaign's name and settings (S4).");
  const audiences = [...new Set(data.opts.map((o) => o.audience_type).filter(Boolean))].sort();
  const usedPlatforms = [...new Set(data.opts.map((o) => o.platform))];
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, start_date: c.start_date, end_date: c.end_date, currency, is_demo: c.is_demo, objective_type: c.objective_type, status: c.status },
    built: runs.some((r) => r.agent === "report" && r.status === "done"), has_facts: data.rows.length > 0, as_of: data.days?.to ?? null, result: { key: col, label: RL.many, cost: RL.cost },
    filters: { platforms: usedPlatforms.map((k) => ({ key: k, label: PL[k] ?? k })), campaigns: data.opts.map((o) => ({ entity_key: o.entity_key, platform: o.platform, campaign: o.campaign })), audiences, applied, filtered },
    score: filtered ? null : score, kpis,
    trend: data.trend.map((r) => ({ week: String(r.week), spend: n(r.spend), results: n(r.results), clicks: n(r.clicks), cpa: div(n(r.spend), n(r.results)) })),
    funnel, paths, campaigns, tiers: { overall, rows: tierRows, method: asStr(tiersO.method, 300), labels: Object.fromEntries(tk.map((k) => [k, TIERS[k].label])) }, segments, indices: filtered ? [] : idxRows, notes,
  };
}
