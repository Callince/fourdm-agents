// Narratives that work (slice B2): the brief's ad messages grouped into themes, and a verdict per theme × platform
// against that platform's other themes in the same funnel stage. Statistics are computed in python/bmm/narratives.
import "server-only";
import { tx } from "@/server/db";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { runPy } from "@/server/py";
import { currencyOf } from "@/server/campaigns";
import { NARRATIVE_THEMES, delta, themeOf, type Delta, type Period, type VerdictKey } from "@/lib/measure";
import type { Scope } from "../period";
import { cached } from "../cache";
import { ensureClassified, mapSignature } from "./classify";
import type { AttrRow, Cell, Creative, Fatigue, NarrativeBoard, ThemeRow } from "./types";

export type { NarrativeBoard, ThemeRow, Cell, Creative, MetricRead, Fatigue, AttrRow, ClassifyResult } from "./types";

export const NARRATIVE_METHOD = [
  "Each distinct ad message is given one theme. Rules decide first; messages the rules cannot settle take the theme of the most similar settled messages; a model is asked only about messages still under 0.5 confidence.",
  "A theme on a platform is compared with the other themes on the same platform in the same funnel stage, never across platforms or stages.",
  "The metric that decides depends on the stage: view rate and engagement rate for awareness, click-through rate and engaged-session rate for consideration, conversion rate and cost per conversion for conversion and retargeting.",
  "A metric is read only above its minimum: 5,000 impressions and 50 clicks, views or engagements for a rate on impressions; 30 conversions for conversion rate and cost per conversion; 200 sessions for session metrics.",
  "The difference carries a 95% interval from resampling days. “Working” means the interval is clear of zero and the gap is at least 5% in the good direction; “Not working” is the same in the bad direction; otherwise “Mixed”. Under the minimums the verdict is “Too little data”.",
  "A theme that runs in several stages on one platform takes the verdict of the stage with the most spend.",
  "Fatigue is the robust (Theil–Sen) slope of weekly click-through rate over at least 6 weeks: a narrative is fatiguing when the whole interval of the slope is below zero and the fitted drop is at least 15%.",
  "Site sessions are tied to campaigns by analytics and shared between a campaign's ads by their link clicks, so session metrics per narrative are estimates.",
];

type PyVerdicts = {
  theme: { cells: Cell[] }; hook: { cells: Cell[] }; offer: { cells: Cell[] }; tone: { cells: Cell[] };
  fatigue?: Record<string, Fatigue>; minimums: Record<string, number>; metrics: NarrativeBoard["metrics"];
};

/** Daily rows per ad with its classification and its share of the campaign's site sessions, as a temp CSV. */
function exportRows(s: Scope, p: Period) {
  return exportCsv(s.tenantId,
    `with f as (
       select platform, campaign, adset, ad, date, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(link_clicks)::float8 link_clicks,
              sum(conversions)::float8 conversions, sum(video_views)::float8 video_views, sum(engagements)::float8 engagements
         from fact_daily where campaign_id = $1 and date between $2 and $3 group by 1,2,3,4,5),
     c as (select platform, campaign, date, sum(case when link_clicks > 0 then link_clicks else clicks end) k from f group by 1,2,3),
     g as (select platform, lower(campaign) campaign, date, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions
             from fact_ga4_daily where campaign_id = $1 and campaign <> '' and match <> 'unmatched' and date between $2 and $3 group by 1,2,3)
     select coalesce(nullif(m.theme, ''), 'other') theme, coalesce(nullif(m.hook, ''), 'statement') hook, coalesce(nullif(m.offer, ''), 'no offer') offer, coalesce(nullif(m.tone, ''), 'informative') tone,
            f.platform, coalesce(nullif(d.funnel_stage, ''), dc.funnel_stage, '') stage, to_char(f.date, 'YYYY-MM-DD') date,
            f.spend, f.impressions, f.clicks, f.link_clicks, f.conversions, f.video_views, f.engagements,
            coalesce(g.sessions * (case when f.link_clicks > 0 then f.link_clicks else f.clicks end) / nullif(c.k, 0), 0) sessions,
            coalesce(g.engaged_sessions * (case when f.link_clicks > 0 then f.link_clicks else f.clicks end) / nullif(c.k, 0), 0) engaged_sessions
       from f
       left join narrative_map m on m.campaign_id = $1 and m.entity_key = lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad))
       left join dim_entity d on d.campaign_id = $1 and d.level = 'ad' and d.entity_key = lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad))
       left join dim_entity dc on dc.campaign_id = $1 and dc.level = 'campaign' and dc.platform = f.platform and dc.campaign = f.campaign
       left join c on c.platform = f.platform and c.campaign = f.campaign and c.date = f.date
       left join g on g.platform = f.platform and g.campaign = lower(f.campaign) and g.date = f.date`, [s.campaignId, p.from, p.to]);
}
async function verdictsFor(s: Scope, p: Period, fatigue: boolean): Promise<PyVerdicts> {
  const csv = await exportRows(s, p);
  return withCleanup([csv.path], () => runPy<PyVerdicts>("narratives_verdicts", { path: csv.path, dims: ["theme", "hook", "offer", "tone"], fatigue }, { timeoutMs: 240_000 }));
}

function creatives(s: Scope, p: Period): Promise<Creative[]> {
  return tx([s.tenantId], (q) => q.q<Creative>(
    `with f as (
       select platform, campaign, adset, ad, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(conversions)::float8 conversions
         from fact_daily where campaign_id = $1 and date between $2 and $3 group by 1,2,3,4),
     u as (select platform, lower(campaign) campaign, lower(adset) adset, lower(ad) ad, max(creative_url) creative_url, max(format) format from ad_rows where tenant_id = $4 group by 1,2,3,4)
     select lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad)) entity_key, f.platform, f.campaign, f.ad, coalesce(m.narrative_text, f.ad) "text", coalesce(u.creative_url, '') creative_url,
            coalesce(nullif(d.format, ''), u.format, '') format, coalesce(nullif(d.funnel_stage, ''), dc.funnel_stage, '') stage,
            coalesce(nullif(m.theme, ''), 'other') theme, coalesce(m.sub_theme, '') sub_theme, coalesce(nullif(m.hook, ''), 'statement') hook, coalesce(nullif(m.offer, ''), 'no offer') offer,
            coalesce(nullif(m.tone, ''), 'informative') tone, coalesce(m.cta, '') cta, coalesce(m.method, '') method, m.confidence,
            f.spend, f.impressions, f.clicks, f.conversions,
            case when f.impressions > 0 then f.clicks / f.impressions end ctr, case when f.clicks > 0 then f.conversions / f.clicks end cvr, case when f.conversions > 0 then f.spend / f.conversions end cpa
       from f
       left join narrative_map m on m.campaign_id = $1 and m.entity_key = lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad))
       left join dim_entity d on d.campaign_id = $1 and d.level = 'ad' and d.entity_key = lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad))
       left join dim_entity dc on dc.campaign_id = $1 and dc.level = 'campaign' and dc.platform = f.platform and dc.campaign = f.campaign
       left join u on u.platform = f.platform and u.campaign = lower(f.campaign) and u.adset = lower(f.adset) and u.ad = lower(f.ad)
      where f.spend > 0 or f.impressions > 0 order by f.spend desc`, [s.campaignId, p.from, p.to, s.tenantId]));
}

const div = (a: number, b: number) => (b > 0 ? a / b : null);
const RANK: Record<VerdictKey, number> = { working: 3, mixed: 2, not_working: 1, thin: 0 };
function overall(cells: Cell[]): VerdictKey {
  const judged = cells.filter((c) => c.verdict !== "thin");
  if (!judged.length) return "thin";
  const w = judged.some((c) => c.verdict === "working"), n = judged.some((c) => c.verdict === "not_working");
  return w && !n ? "working" : n && !w ? "not_working" : "mixed";
}
const title = (k: string) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function attrs(items: Creative[], cells: Cell[], field: "hook" | "offer" | "tone", total: number): AttrRow[] {
  const by = new Map<string, Creative[]>();
  for (const i of items) by.set(i[field], [...(by.get(i[field]) ?? []), i]);
  return [...by].map(([key, list]) => {
    const spend = list.reduce((a, x) => a + x.spend, 0), imp = list.reduce((a, x) => a + x.impressions, 0), clk = list.reduce((a, x) => a + x.clicks, 0), conv = list.reduce((a, x) => a + x.conversions, 0);
    return { key, label: title(key), spend, spend_share: div(spend, total), impressions: imp, ctr: div(clk, imp), cvr: div(conv, clk), cpa: div(spend, conv), ads: list.length, platforms: cells.filter((c) => c.key === key) };
  }).sort((a, b) => b.spend - a.spend);
}
const workingShare = (cells: Cell[]) => {
  const total = cells.reduce((a, c) => a + c.totals.spend, 0);
  return { working: div(cells.filter((c) => c.verdict === "working").reduce((a, c) => a + c.totals.spend, 0), total), judged: div(cells.filter((c) => c.verdict !== "thin").reduce((a, c) => a + c.totals.spend, 0), total), themes: new Set(cells.map((c) => c.key)).size };
};

async function compute(s: Scope): Promise<NarrativeBoard> {
  await ensureClassified(s);
  const [now, before, items, cls] = await Promise.all([
    verdictsFor(s, s.period, true),
    s.compare ? verdictsFor(s, s.compare, false).catch(() => null) : Promise.resolve(null),
    creatives(s, s.period),
    tx([s.tenantId], (q) => q.q<{ narrative_text: string; method: string; confidence: number | null }>(`select narrative_text, max(method) method, max(confidence) confidence from narrative_map where campaign_id = $1 group by 1`, [s.campaignId])),
  ]);
  const cells = now.theme.cells;
  const total = items.reduce((a, x) => a + x.spend, 0);
  const platforms = [...new Set(cells.map((c) => c.platform))].sort((a, b) => cells.filter((c) => c.platform === b).reduce((x, c) => x + c.totals.spend, 0) - cells.filter((c) => c.platform === a).reduce((x, c) => x + c.totals.spend, 0));

  const themes: ThemeRow[] = NARRATIVE_THEMES.map((t): ThemeRow | null => {
    const mine = items.filter((i) => i.theme === t.key);
    if (!mine.length) return null;
    const pc = cells.filter((c) => c.key === t.key).sort((a, b) => b.totals.spend - a.totals.spend);
    const spend = mine.reduce((a, x) => a + x.spend, 0), imp = mine.reduce((a, x) => a + x.impressions, 0), clk = mine.reduce((a, x) => a + x.clicks, 0), conv = mine.reduce((a, x) => a + x.conversions, 0);
    const subs = new Map<string, Creative[]>();
    for (const i of mine) if (i.sub_theme) subs.set(i.sub_theme, [...(subs.get(i.sub_theme) ?? []), i]);
    const best = [...pc].filter((c) => c.verdict !== "thin").sort((a, b) => RANK[b.verdict] - RANK[a.verdict] || (b.lead?.delta ?? 0) * (b.lead?.higher_is_better === false ? -1 : 1) - (a.lead?.delta ?? 0) * (a.lead?.higher_is_better === false ? -1 : 1))[0];
    return {
      key: t.key, label: t.label, color: t.color, spend, spend_share: div(spend, total), impressions: imp, clicks: clk, conversions: conv, ctr: div(clk, imp), cvr: div(conv, clk), cpa: div(spend, conv),
      ads: mine.length, messages: new Set(mine.map((i) => i.text)).size, verdict: overall(pc), platforms: pc,
      works_on: pc.filter((c) => c.verdict === "working").map((c) => c.platform), not_on: pc.filter((c) => c.verdict === "not_working").map((c) => c.platform),
      best_platform: best && best.verdict !== "not_working" ? best.platform : null,
      sub_themes: [...subs].map(([label, l]) => { const i2 = l.reduce((a, x) => a + x.impressions, 0), c2 = l.reduce((a, x) => a + x.clicks, 0); return { label, ads: l.length, spend: l.reduce((a, x) => a + x.spend, 0), ctr: div(c2, i2), cvr: div(l.reduce((a, x) => a + x.conversions, 0), c2) }; }).sort((a, b) => b.spend - a.spend),
      top_creatives: mine.slice(0, 4), fatigue: now.fatigue?.[t.key] ?? null,
    };
  }).filter((x): x is ThemeRow => x != null).sort((a, b) => b.spend - a.spend);

  const ws = workingShare(cells), wb = before ? workingShare(before.theme.cells) : null;
  const bestCell = cells.filter((c) => c.verdict === "working" && c.lead?.delta != null).sort((a, b) => Math.abs(b.lead!.delta!) - Math.abs(a.lead!.delta!))[0];
  const tired = themes.filter((t) => t.fatigue?.status === "fatiguing").sort((a, b) => (a.fatigue!.change ?? 0) - (b.fatigue!.change ?? 0))[0];
  const distinct = cls.length, low = cls.filter((c) => (c.confidence ?? 0) < 0.5).length;
  const by_method: Record<string, number> = {};
  for (const c of cls) by_method[c.method] = (by_method[c.method] ?? 0) + 1;

  const gaps: string[] = [];
  if (!items.length) gaps.push(`No paid delivery is stored for ${s.period.from} to ${s.period.to}, so no narrative can be judged.`);
  const thin = cells.filter((c) => c.verdict === "thin");
  if (thin.length) gaps.push(`${thin.length} of ${cells.length} narrative and platform pairs have too little data, or nothing on the same platform and stage to compare with, so they carry no verdict.`);
  if (low) gaps.push(`${low} of ${distinct} messages were classified with low confidence${by_method.model ? "" : " and no model was available to check them"}. Correct them by hand where they look wrong.`);
  const other = themes.find((t) => t.key === "other");
  if (other) gaps.push(`${other.ads} ads carry a message that fits no theme. They are shown as unclassified.`);
  if (!cells.some((c) => c.totals.sessions > 0) && items.length) gaps.push("Analytics sessions could not be tied to these campaigns, so engaged-session metrics are not used.");
  else if (items.length) gaps.push("Site sessions are shared between a campaign's ads by link clicks, so session metrics per narrative are estimates.");
  if (themes.length && !themes.some((t) => t.sub_themes.length)) gaps.push("No theme has the 8 distinct messages needed to split it into sub-angles.");
  if (s.compare && !before) gaps.push("The comparison period could not be computed, so changes are not shown.");

  const d = (a: number | null | undefined, b: number | null | undefined): Delta => delta(a, before && before.theme.cells.length ? b : null);
  return {
    period: s.period, compare: s.compare, currency: currencyOf(s.campaign), themes,
    matrix: { platforms, rows: themes.map((t) => ({ theme: t.key, label: t.label, color: t.color, cells: Object.fromEntries(platforms.map((p) => [p, t.platforms.find((c) => c.platform === p) ?? null])) })) },
    hooks: attrs(items, now.hook.cells, "hook", total), offers: attrs(items, now.offer.cells, "offer", total), tones: attrs(items, now.tone.cells, "tone", total),
    classified: { total: items.length, distinct, by_method, low_confidence: low },
    tiles: {
      in_play: d(themes.filter((t) => t.key !== "other").length, wb?.themes), working_spend_share: d(ws.working, wb?.working), judged_spend_share: ws.judged,
      best: bestCell ? { theme: bestCell.key, label: themeOf(bestCell.key).label, platform: bestCell.platform, lead: bestCell.lead } : null,
      most_fatigued: tired ? { theme: tired.key, label: tired.label, change: tired.fatigue!.change } : null,
    },
    items, total_spend: total, minimums: now.minimums, metrics: now.metrics, method: NARRATIVE_METHOD, gaps,
  };
}

/** The narratives board for a brief and a period (cached; a re-classification or a correction makes it recompute). */
export async function narrativeBoard(s: Scope, opts: { fresh?: boolean } = {}): Promise<NarrativeBoard> {
  await ensureClassified(s);
  const sig = await mapSignature(s.tenantId, s.campaignId);
  return cached(s, "narratives", `board|${s.compareMode}|${sig.slice(0, 12)}`, () => compute(s), opts);
}

/** Headline figures for an overview. Cheap once the board is cached. */
export async function narrativeSummary(s: Scope): Promise<{
  in_play: Delta; working_spend_share: Delta; judged_spend_share: number | null; best_lift: Delta; fatiguing: Delta;
  best: NarrativeBoard["tiles"]["best"]; most_fatigued: NarrativeBoard["tiles"]["most_fatigued"]; gaps: string[];
}> {
  const b = await narrativeBoard(s);
  return {
    in_play: b.tiles.in_play, working_spend_share: b.tiles.working_spend_share, judged_spend_share: b.tiles.judged_spend_share,
    best_lift: delta(b.tiles.best?.lead?.delta ?? null, null), fatiguing: delta(b.themes.filter((t) => t.fatigue?.status === "fatiguing").length, null),
    best: b.tiles.best, most_fatigued: b.tiles.most_fatigued, gaps: b.gaps,
  };
}
export { narrativeSummary as summary };
