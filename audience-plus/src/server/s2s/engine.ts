/**
 * Search-to-Sale engine. Pure TypeScript over pre-aggregated inputs (see data.ts) — no I/O, no LLM.
 *
 * Series, per topic × region cell, on one weekly axis (Monday weeks, tenant timezone):
 *   X   market search visibility  = Trends interest (regional demand) × CTR-weighted rank score / 100  (collector / demo)
 *   X'  first-party organic demand = organic-search sessions that researched the topic, by geo_region (exact)
 *   M   on-site intent             = dealer-locator / calculator / form-start sessions from visitors with the topic in their affinity
 *   L   leads                      = leads, attributed to topics by the buyer's pre-lead research and to regions by leads.region
 *   Y   CLOSED DEALS               = deal_outcomes.converted, same attribution, bucketed by close week (recorded_at)
 *   Y'  closed deals by LEAD week  = alternative outcome timing (right-censored weeks trimmed)
 *
 * Topic attribution: a buyer's pre-lead identity-linked sessions are counted per configured topic; each deal is
 * split fractionally in proportion (a buyer who read "range" in 3 sessions and "pricing" in 1 gives range 0.75).
 * Deals whose buyer researched none of the topics stay in totals but in no cell.
 *
 * Every scope (all cells, a region, a topic, a cell) runs panelAnalysis (stats.ts). The S2S Index is then
 *   S2S = round(100 × S × G × C)
 *     S strength     = max(0, r*)                                  r* = best-lag pooled correlation (0–1)
 *     G significance = clamp(−log10(p) / 2, 0, 1)                   p = block-permutation p-value (p ≤ 0.01 → 1)
 *     C coverage     = √( min(1, weeks / 26) × min(1, deals / 100) )  outcome history and attributed closed deals
 * and is withheld (null) below the minimum-data rules.
 */

import { median, panelAnalysis, percentile, type PanelCell } from "./stats";
import { addWeeks, composeVisibility, rankScore, weekAxis } from "./visibility";
import type { Buyer, Inputs } from "./data";
import type { ChainStep, Confidence, Hop, Maturity, RegionRow, S2SPayload, ScopeResult, SeriesScope, SourceInfo, Status, TopicRow } from "./types";

export const K = {
  MAX_LAG: 12,
  MIN_WEEKS: 8,
  MIN_DEALS_SCOPE: 10,
  MIN_DEALS_CELL: 5,
  MIN_PAIRS_PANEL: 12,
  MIN_PAIRS_CELL: 6,
  WEEKS_FULL: 26,
  DEALS_FULL: 100,
  MED_WEEKS: 12,
  MED_DEALS: 40,
  HIGH_WEEKS: 26,
  HIGH_DEALS: 150,
  P_SIG: 0.05,
  P_EMERGING: 0.1,
  PERMUTATIONS: 1000,
  BOOTSTRAPS: 1000,
  HISTORY_WEEKS: 104,
};

export type EngineOpts = { permutations?: number; bootstraps?: number; seed?: number; scopes?: "all" | "headline" };

type SeriesKey = "x" | "xfp" | "m" | "l" | "y" | "yLead";
type Cell = { topic: string; region: string; s: Record<SeriesKey, (number | null)[]> };
type Window = { from: number; to: number };

const r2 = (x: number | null | undefined, d = 2) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const norm = (s: string) => s.trim().toLowerCase();
const DAY = 864e5;

export function indexOf(r: number | null, p: number | null, weeks: number, deals: number) {
  const strength = Math.max(0, r ?? 0);
  const significance = p == null ? 0 : Math.min(1, Math.max(0, -Math.log10(Math.max(p, 1e-6)) / 2));
  const coverage = Math.sqrt(Math.min(1, weeks / K.WEEKS_FULL) * Math.min(1, deals / K.DEALS_FULL));
  return { index: Math.round(100 * strength * significance * coverage), components: { strength: r2(strength)!, significance: r2(significance)!, coverage: r2(coverage)! } };
}

function statusOf(r: number | null, p: number | null): Status {
  if (r == null || p == null || r <= 0) return "no_signal";
  if (p <= K.P_SIG) return "significant";
  if (p <= K.P_EMERGING) return "emerging";
  return "no_signal";
}

function confidenceOf(weeks: number, deals: number, p: number | null, effectLo: number | null, status: Status): Confidence {
  if (status !== "significant" || p == null) return "low";
  if (weeks >= K.HIGH_WEEKS && deals >= K.HIGH_DEALS && p <= 0.01 && (effectLo ?? -1) > 0) return "high";
  if (weeks >= K.MED_WEEKS && deals >= K.MED_DEALS && p <= K.P_SIG && (effectLo ?? -1) > 0) return "medium";
  return "low";
}

/** Attribution weights of a buyer over the configured topics (fractional, sums to 1 when any topic was researched). */
export function attributionWeights(b: Buyer, topics: string[]) {
  const pairs = topics.map((t) => [t, b.topics[t] ?? 0] as const).filter(([, n]) => n > 0);
  const tot = pairs.reduce((s, [, n]) => s + n, 0);
  return tot ? pairs.map(([t, n]) => [t, n / tot] as const) : [];
}

export function computeS2S(inp: Inputs, opts: EngineOpts = {}): S2SPayload {
  const t0 = Date.now();
  const permutations = opts.permutations ?? K.PERMUTATIONS;
  const bootstraps = opts.bootstraps ?? K.BOOTSTRAPS;
  const seed = opts.seed ?? 20260919;
  const topics = Object.keys(inp.topics);
  const regions = inp.regions;
  const regionByNorm = new Map(regions.map((r) => [norm(r), r]));
  const lastWeek = addWeeks(inp.currentWeek, -1);

  // ── market visibility source selection ──
  const inTopics = inp.visibility.filter((v) => topics.includes(v.topic));
  const real = inTopics.filter((v) => v.source !== "demo");
  const demoRows = inTopics.filter((v) => v.source === "demo");
  const useDemo = !real.length && demoRows.length > 0;
  const mkt = useDemo ? demoRows : real;

  // ── week axis ──
  const outcomeWeeks = inp.buyers.map((b) => b.closeWeek).filter((w): w is string => !!w && w <= lastWeek);
  const leadWeeks = inp.buyers.map((b) => b.leadWeek).filter((w) => w <= lastWeek);
  const starts = [inp.firstSessionWeek, ...mkt.map((m) => m.week), ...outcomeWeeks, ...leadWeeks].filter((w): w is string => !!w && w <= lastWeek);
  const floor = addWeeks(lastWeek, -(K.HISTORY_WEEKS - 1));
  const firstWeek = starts.length ? starts.reduce((a, b) => (a < b ? a : b)) : lastWeek;
  const weeks = weekAxis(firstWeek < floor ? floor : firstWeek, lastWeek);
  const W = weeks.length;
  const wi = new Map(weeks.map((w, i) => [w, i]));

  const fpFrom = inp.firstSessionWeek && wi.has(inp.firstSessionWeek) ? wi.get(inp.firstSessionWeek)! : inp.firstSessionWeek && inp.firstSessionWeek < weeks[0] ? 0 : -1;
  const firstOutcome = outcomeWeeks.length ? outcomeWeeks.reduce((a, b) => (a < b ? a : b)) : null;
  const yWin: Window | null = firstOutcome ? { from: Math.max(0, wi.get(firstOutcome) ?? 0), to: W - 1 } : null;
  const firstLead = leadWeeks.length ? leadWeeks.reduce((a, b) => (a < b ? a : b)) : null;
  const closeDays = inp.buyers.filter((b) => b.converted && b.closedAt).map((b) => (new Date(b.closedAt!).getTime() - new Date(b.leadAt).getTime()) / DAY);
  const censorWeeks = Math.max(1, Math.ceil((percentile(closeDays, 0.75) ?? 14) / 7));
  const leadWin: Window | null = firstLead ? { from: Math.max(0, wi.get(firstLead) ?? 0), to: W - 1 - censorWeeks } : null;
  const fpWin: Window | null = fpFrom >= 0 ? { from: fpFrom, to: W - 1 } : null;

  // ── cells ──
  const cells: Cell[] = [];
  const cellOf = new Map<string, Cell>();
  const blank = (win: Window | null) => Array.from({ length: W }, (_, i) => (win && i >= win.from && i <= win.to ? 0 : null)) as (number | null)[];
  for (const t of topics)
    for (const r of regions) {
      const c: Cell = { topic: t, region: r, s: { x: new Array(W).fill(null), xfp: blank(fpWin), m: blank(fpWin), l: blank(firstLead ? { from: leadWin!.from, to: W - 1 } : null), y: blank(yWin), yLead: blank(leadWin) } };
      cells.push(c);
      cellOf.set(`${t}|${r}`, c);
    }
  const cellFor = (t: string, region: string) => {
    const r = regionByNorm.get(norm(region));
    return r ? cellOf.get(`${t}|${r}`) : undefined;
  };

  // X: market visibility
  let marketCells = 0;
  if (mkt.length) {
    if (useDemo) {
      const by = new Map(mkt.map((v) => [`${v.topic}|${norm(v.region)}|${v.week}`, v.vis]));
      for (const c of cells) {
        let any = 0;
        c.s.x = weeks.map((w) => {
          const v = by.get(`${c.topic}|${norm(c.region)}|${w}`) ?? by.get(`${c.topic}|in|${w}`) ?? null;
          if (v != null) any++;
          return v;
        });
        if (any >= K.MIN_WEEKS) marketCells++;
      }
    } else {
      const interest = new Map<string, number>();
      const rank = new Map<string, number[]>();
      for (const v of mkt) {
        if (v.source === "dataforseo_trends" && v.interest != null) interest.set(`${v.topic}|${norm(v.region)}|${v.week}`, v.interest);
        if ((v.source === "dataforseo_serp" || v.source === "ahrefs") && norm(v.region) === "in") {
          const k = `${v.topic}|${v.week}`;
          rank.set(k, [...(rank.get(k) ?? []), v.pos != null ? rankScore(v.pos) : 0]);
        }
      }
      // Rank per topic per week, carried to the nearest observed week (a constant multiplier within a cell
      // does not change its correlation; it only scales the level).
      const rankWeeks = new Map<string, { i: number; v: number }[]>();
      for (const [k, arr] of rank) {
        const [t, w] = k.split("|");
        if (!wi.has(w)) continue;
        rankWeeks.set(t, [...(rankWeeks.get(t) ?? []), { i: wi.get(w)!, v: arr.reduce((a, b) => a + b, 0) / arr.length }]);
      }
      const rankAt = (t: string, i: number) => {
        const list = rankWeeks.get(t);
        if (!list?.length) return null;
        let best = list[0];
        for (const e of list) if (Math.abs(e.i - i) < Math.abs(best.i - i)) best = e;
        return best.v;
      };
      for (const c of cells) {
        let any = 0;
        c.s.x = weeks.map((w, i) => {
          const it = interest.get(`${c.topic}|${norm(c.region)}|${w}`) ?? interest.get(`${c.topic}|in|${w}`) ?? null;
          const rk = rankAt(c.topic, i);
          const v = it != null ? composeVisibility(it, rk) : rankWeeks.get(c.topic)?.some((e) => e.i === i) ? rk : null;
          if (v != null) any++;
          return v;
        });
        if (any >= K.MIN_WEEKS) marketCells++;
      }
    }
  }
  const marketAvailable = marketCells > 0;

  // X', M: first-party
  for (const a of inp.organic) {
    const c = cellFor(a.topic, a.region);
    const i = wi.get(a.week);
    if (c && i != null && c.s.xfp[i] != null) c.s.xfp[i]! += a.n;
  }
  for (const a of inp.intent) {
    const c = cellFor(a.topic, a.region);
    const i = wi.get(a.week);
    if (c && i != null && c.s.m[i] != null) c.s.m[i]! += a.n;
  }
  // L, Y, Y'
  let dealsTotal = 0, dealsAttributed = 0, dealsInRegions = 0;
  for (const b of inp.buyers) {
    const ws = attributionWeights(b, topics);
    const li = wi.get(b.leadWeek);
    const ci = b.closeWeek ? wi.get(b.closeWeek) : undefined;
    const won = b.converted === true && ci != null;
    if (won) {
      dealsTotal++;
      if (ws.length) dealsAttributed++;
      if (regionByNorm.has(norm(b.region))) dealsInRegions++;
    }
    for (const [t, w] of ws) {
      const c = cellFor(t, b.region);
      if (!c) continue;
      if (li != null && c.s.l[li] != null) c.s.l[li]! += w;
      if (won && c.s.y[ci!] != null) c.s.y[ci!]! += w;
      if (b.converted === true && li != null && c.s.yLead[li] != null) c.s.yLead[li]! += w;
    }
  }

  const driver: "market" | "first_party" = marketAvailable ? "market" : "first_party";
  const xKey: SeriesKey = driver === "market" ? "x" : "xfp";
  const driverUnit = driver === "market" ? "visibility points" : "organic-search sessions";

  // ── scope analysis ──
  const sumY = (cs: Cell[], key: SeriesKey, win: Window | null) => {
    if (!win) return 0;
    let s = 0;
    for (const c of cs) for (let i = win.from; i <= win.to; i++) s += c.s[key][i] ?? 0;
    return s;
  };

  let permsRun = 0;
  const analyze = (o: { key: string; label: string; kind: ScopeResult["kind"]; topic?: string; region?: string; cs: Cell[]; x: SeriesKey; y: SeriesKey; win: Window | null; maxLag?: number }): ScopeResult => {
    const isCell = o.kind === "cell";
    const weeksN = o.win ? Math.max(0, o.win.to - o.win.from + 1) : 0;
    const deals = Math.round(sumY(o.cs, o.y, o.win) * 10) / 10;
    const minDeals = isCell ? K.MIN_DEALS_CELL : K.MIN_DEALS_SCOPE;
    const base = { key: o.key, label: o.label, kind: o.kind, ...(o.topic ? { topic: o.topic } : {}), ...(o.region ? { region: o.region } : {}), cells: o.cs.length, weeks: weeksN, deals };
    const empty: ScopeResult = { ...base, status: "insufficient", confidence: "low", index: null, lag: null, r: null, p: null, threshold: null, grangerF: null, grangerP: null, effect: null, effectLo: null, effectHi: null, lags: [], needs: { weeks: Math.max(0, K.MIN_WEEKS - weeksN), deals: Math.max(0, Math.ceil(minDeals - deals)) } };
    if (!o.win || weeksN < K.MIN_WEEKS || deals < minDeals) return empty;
    const panel: PanelCell[] = o.cs.map((c) => ({ x: c.s[o.x], y: c.s[o.y] }));
    const res = panelAnalysis(panel, {
      maxLag: o.maxLag ?? K.MAX_LAG,
      yFrom: o.win.from,
      yTo: o.win.to,
      permutations,
      bootstraps,
      seed: seed + hash(o.key),
      minPairs: isCell ? K.MIN_PAIRS_CELL : K.MIN_PAIRS_PANEL,
      effectStep: 10,
    });
    permsRun += permutations;
    const lags = res.lags.map((l) => ({ lag: l.lag, r: r2(l.r), n: l.n, lo: r2(l.lo), hi: r2(l.hi) }));
    if (!res.best || res.p == null) return { ...empty, lags, needs: { weeks: 0, deals: 0 } };
    const r = res.best.r, p = res.p;
    const status = statusOf(r, p);
    const eff = res.effect;
    const effectLo = eff && isFinite(eff.lo) ? eff.lo : null;
    const { index, components } = indexOf(r, p, weeksN, deals);
    return {
      ...base,
      status,
      confidence: confidenceOf(weeksN, deals, p, effectLo, status),
      index,
      lag: res.best.lag,
      r: r2(r),
      p: r2(p, 3),
      threshold: r2(res.threshold),
      grangerF: r2(res.granger?.f ?? null),
      grangerP: res.granger ? Math.max(0.001, r2(res.granger.p, 3)!) : null,
      effect: r2(eff?.value ?? null),
      effectLo: r2(effectLo),
      effectHi: r2(eff && isFinite(eff.hi) ? eff.hi : null),
      lags,
      components,
    };
  };

  const overall = analyze({ key: "all", label: "All topics · all regions", kind: "all", cs: cells, x: xKey, y: "y", win: yWin });
  const full = opts.scopes !== "headline";
  const firstParty = driver === "market" ? analyze({ key: "all:fp", label: "First-party organic demand → closed deals", kind: "all", cs: cells, x: "xfp", y: "y", win: yWin }) : null;
  const byLeadWeek = analyze({ key: "all:lead", label: "Closed deals by lead week", kind: "all", cs: cells, x: xKey, y: "yLead", win: leadWin });

  // ── yield (exact) and per-scope counts over the first-party window ──
  const fpStart = fpWin ? weeks[fpWin.from] : null;
  const inFp = (w: string | null) => !!w && !!fpStart && w >= fpStart && w <= lastWeek;
  const organicBy = (pred: (a: { region: string; topic: string }) => boolean, list = inp.organicTotal) => list.filter((a) => inFp(a.week) && pred(a)).reduce((s, a) => s + a.n, 0);
  const searchDeals = inp.buyers.filter((b) => b.converted === true && b.firstOrganicAt && inFp(b.closeWeek));
  const organicAll = organicBy(() => true);
  const yieldOf = (deals: number, sessions: number) => (sessions ? r2((1000 * deals) / sessions, 1) : null);
  const leadsIn = (pred: (b: Buyer) => boolean) => inp.buyers.filter((b) => b.leadWeek <= lastWeek && pred(b)).length;

  const regionRows: RegionRow[] = full
    ? regions.map((r) => {
        const res = analyze({ key: `r:${r}`, label: r, kind: "region", region: r, cs: cells.filter((c) => c.region === r), x: xKey, y: "y", win: yWin });
        const sessions = organicBy((a) => norm(a.region) === norm(r));
        const sd = searchDeals.filter((b) => norm(b.region) === norm(r)).length;
        return { ...res, organicSessions: sessions, searchDeals: sd, yield: yieldOf(sd, sessions), leads: leadsIn((b) => norm(b.region) === norm(r)) };
      })
    : [];
  const topicRows: TopicRow[] = full
    ? topics.map((t) => {
        const res = analyze({ key: `t:${t}`, label: t, kind: "topic", topic: t, cs: cells.filter((c) => c.topic === t), x: xKey, y: "y", win: yWin });
        const sessions = organicBy((a) => a.topic === t, inp.organic);
        const sd = searchDeals.reduce((s, b) => s + (attributionWeights(b, topics).find(([k]) => k === t)?.[1] ?? 0), 0);
        const ld = inp.buyers.filter((b) => b.leadWeek <= lastWeek).reduce((s, b) => s + (attributionWeights(b, topics).find(([k]) => k === t)?.[1] ?? 0), 0);
        return { ...res, organicSessions: sessions, searchDeals: r2(sd, 1)!, yield: yieldOf(sd, sessions), leads: r2(ld, 1)!, keywords: inp.topics[t] };
      })
    : [];
  const cellRows: ScopeResult[] = full ? cells.map((c) => analyze({ key: `c:${c.topic}|${c.region}`, label: `${c.topic} · ${c.region}`, kind: "cell", topic: c.topic, region: c.region, cs: [c], x: xKey, y: "y", win: yWin })) : [];

  // ── chain: counts + exact hop lags + series-level hop correlations ──
  const researchSessions = organicBy(() => true, inp.researchTotal);
  const intentSessions = organicBy(() => true, inp.intentTotal);
  const leadsFp = inp.buyers.filter((b) => inFp(b.leadWeek)).length;
  const dealsFp = inp.buyers.filter((b) => b.converted === true && inFp(b.closeWeek)).length;
  const days = (a: string | null, b: string | null) => (a && b ? (new Date(b).getTime() - new Date(a).getTime()) / DAY : null);
  const dist = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x != null && x >= 0);
    return { medianDays: v.length ? r2(median(v), 1) : null, p25Days: r2(percentile(v, 0.25), 1), p75Days: r2(percentile(v, 0.75), 1), n: v.length };
  };
  const mktAvg = marketAvailable ? r2(avgOver(cells, "x", yWin ?? { from: 0, to: W - 1 }), 1) : null;
  const hopSeries = (x: SeriesKey, y: SeriesKey, win: Window | null, key: string) => {
    if (!full) return { seriesLag: null, r: null, p: null, status: null };
    const res = analyze({ key, label: key, kind: "all", cs: cells, x, y, win, maxLag: 8 });
    return res.status === "insufficient" ? { seriesLag: null, r: null, p: null, status: res.status } : { seriesLag: res.lag, r: res.r, p: res.p, status: res.status };
  };
  const steps: ChainStep[] = [
    { key: "visibility", label: "Visibility", value: mktAvg, unit: marketAvailable ? "avg index" : "", note: marketAvailable ? (useDemo ? "Demo visibility data (synthetic)" : "Market search visibility, 0–100") : "No market data — connect DataForSEO or Ahrefs" },
    { key: "research", label: "Research", value: researchSessions, unit: "organic sessions", note: "Organic-search sessions that researched a tracked topic" },
    { key: "intent", label: "Intent", value: intentSessions, unit: "sessions", note: "Dealer locator, EMI calculator or form start, by visitors who researched via organic search" },
    { key: "lead", label: "Lead", value: leadsFp, unit: "leads", note: "Leads created" },
    { key: "deal", label: "Deal", value: dealsFp, unit: "closed deals", note: "Dealer-confirmed closed deals" },
  ];
  const hops: Hop[] = [
    { from: "Visibility", to: "Research", ...dist([]), ...(marketAvailable ? hopSeries("x", "xfp", fpWin, "hop:vis-research") : { seriesLag: null, r: null, p: null, status: null }) },
    { from: "Research", to: "Intent", ...dist(inp.buyers.map((b) => days(b.firstOrganicAt, b.firstIntentAt))), ...hopSeries("xfp", "m", fpWin, "hop:research-intent") },
    { from: "Intent", to: "Lead", ...dist(inp.buyers.map((b) => days(b.firstIntentAt, b.leadAt))), ...hopSeries("m", "l", fpWin, "hop:intent-lead") },
    { from: "Lead", to: "Deal", ...dist(inp.buyers.filter((b) => b.converted).map((b) => days(b.leadAt, b.closedAt))), ...hopSeries("l", "y", yWin, "hop:lead-deal") },
  ];
  const searchToLead = dist(inp.buyers.map((b) => days(b.firstOrganicAt, b.leadAt)));

  // ── series for charts ──
  const scopeSeries = (cs: Cell[]): SeriesScope => ({
    x: weeks.map((_, i) => r2(avgAt(cs, "x", i), 1)),
    xfp: weeks.map((_, i) => sumAt(cs, "xfp", i)),
    y: weeks.map((_, i) => r2(sumAt(cs, "y", i), 2)),
    yLead: weeks.map((_, i) => r2(sumAt(cs, "yLead", i), 2)),
  });
  const series: Record<string, SeriesScope> = { all: scopeSeries(cells) };
  if (full) {
    for (const r of regions) series[`r:${r}`] = scopeSeries(cells.filter((c) => c.region === r));
    for (const t of topics) series[`t:${t}`] = scopeSeries(cells.filter((c) => c.topic === t));
    for (const c of cells) series[`c:${c.topic}|${c.region}`] = scopeSeries([c]);
  }

  // ── headline ──
  const orgYield = yieldOf(searchDeals.length, organicAll);
  const pick = [...cellRows, ...regionRows, ...topicRows].filter((s) => s.status === "significant" && s.index != null).sort((a, b) => (b.index ?? 0) - (a.index ?? 0) || (a.p ?? 1) - (b.p ?? 1))[0];
  const verb = driver === "market" ? "Rising search visibility" : "Rising organic search demand";
  const where = (s: ScopeResult) => (s.kind === "cell" ? `on "${s.topic}" in ${s.region}` : s.kind === "region" ? `in ${s.region}` : s.kind === "topic" ? `on "${s.topic}"` : "across tracked topics");
  const lagTxt = (l: number | null) => (l ? `by ~${l} week${l === 1 ? "" : "s"}` : "in the same week");
  const pTxt = (p: number | null) => (p == null ? "" : p < 0.001 ? "p < 0.001" : `p = ${p}`);
  let sentence: string;
  const focus = pick ?? overall;
  if (overall.status === "insufficient") {
    const n = overall.needs!;
    sentence = `Not enough outcome history yet to read search-to-sale: ${[n.weeks ? `${n.weeks} more week${n.weeks === 1 ? "" : "s"} of closed-deal history` : "", n.deals ? `${n.deals} more attributed closed deals` : ""].filter(Boolean).join(" and ") || "more closed deals"} needed.`;
  } else if (pick) {
    sentence = `${verb} ${where(pick)} precedes closed deals ${lagTxt(pick.lag)} (r = ${pick.r}, ${pTxt(pick.p)}).`;
    if (pick.lag === 0) sentence = `${verb} ${where(pick)} moves with closed deals in the same week (r = ${pick.r}, ${pTxt(pick.p)}).`;
  } else if (overall.status === "emerging") {
    sentence = `An emerging pattern: ${verb.toLowerCase()} ${where(overall)} tends to precede closed deals ${lagTxt(overall.lag)} (r = ${overall.r}, ${pTxt(overall.p)}) — not yet significant.`;
  } else {
    sentence = `No reliable search-to-sale lead yet: the strongest pattern (${lagTxt(overall.lag).replace("by ", "")} lag, r = ${overall.r ?? 0}) is within what shuffled data produces (${pTxt(overall.p)}).`;
  }

  // ── maturity ──
  const mWeeks = overall.weeks;
  const mDeals = overall.deals;
  const level: Maturity["level"] = mWeeks >= K.HIGH_WEEKS && mDeals >= K.HIGH_DEALS ? "mature" : mWeeks >= K.MED_WEEKS && mDeals >= K.MED_DEALS ? "developing" : "early";
  const unlocks: string[] = [];
  if (mWeeks < K.MIN_WEEKS || mDeals < K.MIN_DEALS_SCOPE) unlocks.push(`A first read needs ${K.MIN_WEEKS} weeks of closed-deal history and ${K.MIN_DEALS_SCOPE} attributed closed deals.`);
  if (mWeeks < K.MED_WEEKS || mDeals < K.MED_DEALS) unlocks.push(`Medium confidence unlocks at ${K.MED_WEEKS} weeks and ${K.MED_DEALS} attributed closed deals${mWeeks < K.MED_WEEKS ? ` — ${K.MED_WEEKS - mWeeks} more week${K.MED_WEEKS - mWeeks === 1 ? "" : "s"}` : ""}.`);
  if (mWeeks < K.HIGH_WEEKS || mDeals < K.HIGH_DEALS) unlocks.push(`High confidence unlocks at ${K.HIGH_WEEKS} weeks and ${K.HIGH_DEALS} attributed closed deals (a full season), with p ≤ 0.01 and an effect interval above zero.`);
  if (inp.counts.awaitingOutcome) unlocks.push(`${inp.counts.awaitingOutcome} leads older than 30 days have no recorded outcome — every close-out dealers record adds to the corpus.`);
  if (!marketAvailable) unlocks.push("Connect DataForSEO (Google Trends + SERP) or Ahrefs to measure market visibility instead of the first-party proxy.");
  if (dealsTotal && dealsAttributed / dealsTotal < 0.6) unlocks.push("Many closed deals have no identity-linked pre-lead research — capture phone/email on more forms to link sessions to buyers.");
  const maturity: Maturity = {
    level,
    progress: r2(0.5 * Math.min(1, mWeeks / K.HIGH_WEEKS) + 0.5 * Math.min(1, mDeals / K.HIGH_DEALS))!,
    weeks: mWeeks,
    weeksTarget: K.HIGH_WEEKS,
    deals: mDeals,
    dealsTarget: K.HIGH_DEALS,
    outcomes: inp.counts.outcomes,
    leads: inp.counts.leads,
    leadsAwaitingOutcome: inp.counts.awaitingOutcome,
    attributedShare: dealsTotal ? r2(dealsAttributed / dealsTotal, 3) : null,
    marketWeeks: marketAvailable ? new Set(mkt.map((m) => m.week)).size : 0,
    unlocks,
  };

  // ── sources ──
  const srcInfo = (key: string, label: string, rows: typeof inp.visibility, active: boolean, demo = false): SourceInfo => ({
    key,
    label,
    rows: rows.reduce((s, r) => s + r.rows, 0),
    weeks: new Set(rows.map((r) => r.week)).size,
    lastFetched: rows.length ? rows.map((r) => r.last).reduce((a, b) => (a > b ? a : b)) : null,
    active,
    ...(demo ? { demo: true } : {}),
  });
  const sources: SourceInfo[] = [
    { key: "session_rollup", label: "First-party sessions (organic search, research, intent)", rows: inp.organicTotal.reduce((s, a) => s + a.n, 0), weeks: fpWin ? fpWin.to - fpWin.from + 1 : 0, lastFetched: inp.asOf, active: true },
    { key: "deal_outcomes", label: "Dealer close-outs joined to leads.region", rows: inp.counts.outcomes, weeks: yWin ? yWin.to - yWin.from + 1 : 0, lastFetched: inp.asOf, active: true },
  ];
  const bySrc = (s: string) => inTopics.filter((v) => v.source === s);
  if (bySrc("dataforseo_trends").length) sources.push(srcInfo("dataforseo_trends", "DataForSEO Google Trends (weekly interest, India + states)", bySrc("dataforseo_trends"), !useDemo));
  if (bySrc("dataforseo_serp").length) sources.push(srcInfo("dataforseo_serp", "DataForSEO SERP (weekly national rank)", bySrc("dataforseo_serp"), !useDemo));
  if (bySrc("ahrefs").length) sources.push(srcInfo("ahrefs", "Ahrefs organic keywords (national rank)", bySrc("ahrefs"), !useDemo));
  if (demoRows.length) sources.push(srcInfo("demo", "Demo visibility data (synthetic)", demoRows, useDemo, true));

  // ── caveats ──
  const caveats = [
    "Observational: a lagged correlation shows that visibility changes tend to come before deal changes — not that rankings cause sales. Paid media, pricing, stock and festive seasons can move both.",
    "Seasonality: series are first-differenced, and the permutation test shuffles whole blocks of weeks across every cell at once, so a pattern shared by all regions does not count as a lead. A long season can still masquerade as one until a full year of history exists.",
    `Topic attribution is by pre-lead research: each closed deal is split across the tracked topics its buyer read before the lead, in proportion to sessions. ${dealsTotal ? `${Math.round((100 * dealsAttributed) / dealsTotal)}% of closed deals had identity-linked research on a tracked topic.` : ""}`.trim(),
    `The best lag is chosen from 0–${K.MAX_LAG} weeks; the permutation p-value already pays for that choice (the null is the best lag of shuffled data).`,
  ];
  if (useDemo) caveats.unshift("Demo visibility data (synthetic): the market series on this demo brand is generated with a planted, noisy lag to its closed deals so the flagship view can be explored. Connect DataForSEO or Ahrefs on a real brand.");
  if (!marketAvailable) caveats.push("Market visibility is missing (no DataForSEO/Ahrefs data yet), so the index runs on first-party organic-search demand — exact, but it only sees searchers who reached the site.");
  if (!useDemo && marketAvailable && !mkt.some((m) => m.source === "dataforseo_serp" || m.source === "ahrefs")) caveats.push("No rank data yet: visibility is Google Trends demand only. Add the brand domain and run a collection to weight it by the brand's position.");
  if (!useDemo && mkt.some((m) => m.source === "dataforseo_trends")) caveats.push("Google Trends values are relative (0–100 within each request), so levels are not comparable across states; only week-to-week movement is used.");
  if (dealsInRegions < dealsTotal) caveats.push(`${dealsTotal - dealsInRegions} closed deals came from leads outside the tracked regions (or with no region) and sit only in the totals.`);
  caveats.push(`The lead-week alternative drops the last ${censorWeeks} week${censorWeeks === 1 ? "" : "s"}, whose leads have mostly not closed yet.`);

  const payload: S2SPayload = {
    version: 1,
    computedAt: new Date().toISOString(),
    asOfWeek: lastWeek,
    driver,
    driverLabel: driver === "market" ? (useDemo ? "Market visibility (demo, synthetic)" : "Market search visibility") : "First-party organic search demand",
    driverUnit,
    demo: useDemo,
    headline: {
      index: overall.index,
      lag: overall.status === "insufficient" ? null : overall.lag,
      yield: orgYield,
      r: overall.r,
      p: overall.p,
      status: overall.status,
      confidence: overall.confidence,
      sentence,
      scopeKey: focus.key,
      effect: overall.effect,
      effectLo: overall.effectLo,
      effectHi: overall.effectHi,
    },
    definition: {
      index: `S2S Index = 100 × strength × significance × coverage. Strength is the best-lag correlation between week-on-week changes in ${driver === "market" ? "search visibility" : "organic search demand"} and in closed deals L weeks later (pooled across topic × region cells, 0 if negative). Significance is −log10(p)/2 capped at 1, where p comes from ${permutations.toLocaleString("en-IN")} block-shuffles of the visibility weeks (p ≤ 0.01 scores 1). Coverage is √(min(1, weeks/${K.WEEKS_FULL}) × min(1, deals/${K.DEALS_FULL})) — how much outcome history backs the read.`,
      lag: "S2S Lag = the lag (in weeks, 0–12) at which visibility changes best line up with later changes in closed deals.",
      yield: "S2S Yield = closed deals whose buyer arrived through organic search before the lead, per 1,000 organic-search sessions (exact counts, same window).",
      method: "First differences, within-cell z-scores, pooled lagged Pearson r, block-permutation test on the best-lag statistic, Granger-style nested OLS F-test, cluster-bootstrap effect interval.",
      constants: { maxLag: K.MAX_LAG, minWeeks: K.MIN_WEEKS, minDealsScope: K.MIN_DEALS_SCOPE, minDealsCell: K.MIN_DEALS_CELL, weeksFull: K.WEEKS_FULL, dealsFull: K.DEALS_FULL, permutations, bootstraps },
    },
    overall,
    alt: { firstParty, byLeadWeek },
    chain: { steps, hops: [{ from: "Search", to: "Lead", ...searchToLead, seriesLag: null, r: null, p: null, status: null }, ...hops] },
    regions: regionRows,
    topics: topicRows,
    cells: cellRows,
    series: { weeks, scopes: series },
    maturity,
    sources,
    caveats,
    config: { topics: inp.topics, regions, cadence: inp.cadence, isDefault: inp.isDefaultConfig },
    lastCollection: null,
    timing: { ms: 0, permutations: permsRun, bootstraps },
  };
  payload.timing.ms = Date.now() - t0;
  return payload;
}

function sumAt(cs: Cell[], k: SeriesKey, i: number) {
  let s = 0, any = false;
  for (const c of cs) { const v = c.s[k][i]; if (v != null) { s += v; any = true; } }
  return any ? s : null;
}
function avgAt(cs: Cell[], k: SeriesKey, i: number) {
  let s = 0, n = 0;
  for (const c of cs) { const v = c.s[k][i]; if (v != null) { s += v; n++; } }
  return n ? s / n : null;
}
function avgOver(cs: Cell[], k: SeriesKey, win: Window) {
  let s = 0, n = 0;
  for (const c of cs) for (let i = win.from; i <= win.to; i++) { const v = c.s[k][i]; if (v != null) { s += v; n++; } }
  return n ? s / n : null;
}
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 100000;
}
