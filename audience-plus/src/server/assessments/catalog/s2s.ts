import type { Assessment, FactSource } from "../types";
import { Builder } from "../helpers";
import { effectiveConfig } from "@/server/s2s/config";
import { loadInputs } from "@/server/s2s/data";
import { computeS2S } from "@/server/s2s/engine";
import type { S2SPayload, ScopeResult } from "@/server/s2s/types";

/**
 * Search-to-Sale Index — the flagship cross-domain read: market search visibility → on-site research →
 * dealer intent → lead → CLOSED deal, per topic × region, with lags. Reads the latest computed index
 * (s2s_results); if none is fresh, computes it inside this transaction from the same rollups the page uses.
 * Numbers all come from the S2S engine (src/server/s2s/engine.ts); nothing is recomputed here.
 */

const MAX_AGE_MS = 26 * 3600_000;
const pStr = (p: number | null) => (p == null ? "n/a" : p <= 0.001 ? "<0.001" : String(p));

export const searchToSale: Assessment = {
  key: "search_to_sale",
  name: "Search-to-Sale Index",
  question: "Does rising search visibility on a topic precede actual closed deals in a region — by how many weeks, and how strongly?",
  category: "Flagship",
  method:
    "Weekly topic × region series of market visibility (Google Trends interest × CTR-weighted rank, or first-party organic-search demand when no market data), on-site intent, leads and dealer-confirmed closed deals (attributed to topics by the buyer's pre-lead research, to regions by lead region). First differences, within-cell z-scores, pooled lagged correlation for lags 0–12 weeks, block-permutation test of the best-lag statistic (1,000 shuffles), Granger-style nested OLS F-test, cluster-bootstrap effect interval. Uses the full outcome history, not only the selected period.",
  task: "stat_narration",
  keywords: ["search to sale", "s2s", "seo", "visibility", "rank", "ranking", "rankings", "deals", "sales", "closed", "region", "lag", "precede", "google trends"],
  async compute(q, t) {
    let payload: S2SPayload | null = null;
    const row = await q.one<{ payload: S2SPayload; computed_at: Date }>(`select payload, computed_at from s2s_results where tenant_id = $1 order by computed_at desc limit 1`, [t]);
    if (row && Date.now() - new Date(row.computed_at).getTime() < MAX_AGE_MS && row.payload.version === 1) payload = row.payload;
    if (!payload) {
      const cfg = await effectiveConfig(q, t);
      payload = computeS2S(await loadInputs(q, t, cfg));
      await q.q(`insert into s2s_results (tenant_id, computed_at, payload) values ($1, $2, $3)`, [t, payload.computedAt, JSON.stringify(payload)]);
    }
    return fromPayload(payload);
  },
};

export function fromPayload(p: S2SPayload) {
  const b = new Builder();
  const o = p.overall;
  const h = p.headline;
  const real = p.driver === "market" && !p.demo;
  const trendsActive = p.sources.some((s) => s.key === "dataforseo_trends" && s.active);
  const mkt: FactSource = trendsActive ? "dataforseo:keywords_data/google_trends/explore" : p.sources.some((s) => s.key === "ahrefs" && s.active) ? "ahrefs:site-explorer/organic-keywords" : "dataforseo:serp/google/organic";
  const driverName = p.driver === "market" ? (p.demo ? "demo visibility data (synthetic)" : "market search visibility") : "first-party organic search demand";

  const fWeeks = b.f("Weeks of closed-deal history", o.weeks, undefined, "deal_outcomes");
  const fDeals = b.f("Closed deals attributed to a tracked topic and region", o.deals, undefined, "deal_outcomes");
  const fYield = b.f("S2S Yield — closed deals from organic-search buyers per 1,000 organic-search sessions", h.yield ?? "n/a", undefined, "session_rollup");
  b.kpi("S2S Yield / 1k", fYield);

  if (o.status === "insufficient" || o.index == null) {
    const fIdx = b.f(`S2S Index (driver: ${driverName})`, "withheld — not enough outcome history", undefined, "deal_outcomes");
    b.kpi("S2S Index", fIdx);
    b.say(`The Search-to-Sale Index is withheld: there are ${b.c(fWeeks)} weeks of closed-deal history and ${b.c(fDeals)} attributed closed deals, below the minimum for a lagged read.`);
    if (o.needs) {
      const fn = b.f("More weeks of closed-deal history needed for a first read", o.needs.weeks, undefined, "deal_outcomes");
      const fd = b.f("More attributed closed deals needed for a first read", o.needs.deals, undefined, "deal_outcomes");
      b.say(`A first read needs ${b.c(fn)} more weeks and ${b.c(fd)} more attributed closed deals.`);
    }
    b.say(`Meanwhile the exact yield is ${b.c(fYield)} closed deals per 1,000 organic-search sessions.`);
  } else {
    const fIdx = b.f(`S2S Index, 0–100 (driver: ${driverName})`, o.index, undefined, "deal_outcomes");
    const fLag = b.f("S2S Lag — weeks from a visibility change to the matching change in closed deals", o.lag ?? "n/a", o.lag != null ? "weeks" : undefined, "deal_outcomes");
    const fR = b.f("Best-lag pooled correlation of weekly changes (Pearson r)", o.r ?? "n/a", undefined, "deal_outcomes");
    const fP = b.f("Permutation p-value of the best-lag correlation (1,000 block shuffles, lag choice included)", pStr(o.p), undefined, "deal_outcomes");
    const fT = b.f("Best-lag r that 95% of shuffled datasets stay below", o.threshold ?? "n/a", undefined, "deal_outcomes");
    b.kpi("S2S Index", fIdx);
    b.kpi("S2S Lag", fLag);
    const sig = o.status === "significant";
    b.say(
      sig
        ? `The Search-to-Sale Index is ${b.c(fIdx)}: week-on-week changes in ${driverName} line up with changes in closed deals ${b.c(fLag)} later, at r = ${fR.txt} ${fR.ref}, above what shuffled data produces (${fT.txt} ${fT.ref}; p ${fP.txt.startsWith("<") ? fP.txt : `= ${fP.txt}`} ${fP.ref}).`
        : `The Search-to-Sale Index is ${b.c(fIdx)}: the strongest lag (${b.c(fLag)}, r = ${fR.txt} ${fR.ref}) is within what shuffled data produces (p = ${fP.txt} ${fP.ref}), so no lead is claimed yet.`,
    );
    if (o.grangerP != null) {
      const fG = b.f(`Granger-style F-test p-value at lag ${Math.max(1, o.lag ?? 1)} (does lagged ${p.driver === "market" ? "visibility" : "organic demand"} add to closed deals' own history)`, pStr(o.grangerP), undefined, "deal_outcomes");
      b.say(`Adding lagged ${p.driver === "market" ? "visibility" : "organic demand"} to a model of closed deals that already knows last week's deals gives an F-test p-value of ${fG.txt} ${fG.ref}.`);
    }
    if (o.effect != null && o.effectLo != null && o.effectHi != null) {
      const unit = p.driver === "market" ? "visibility points" : "organic sessions";
      const fE = b.f(`Weekly closed deals across all tracked cells per +10 ${unit} in every cell, ${o.lag} weeks later`, o.effect, undefined, "deal_outcomes");
      const fLo = b.f("Effect 95% bootstrap interval — low", o.effectLo, undefined, "deal_outcomes");
      const fHi = b.f("Effect 95% bootstrap interval — high", o.effectHi, undefined, "deal_outcomes");
      b.say(`In size: +10 ${unit} across every tracked topic and region is followed by about ${b.c(fE)} more closed deals a week (95% interval ${fLo.txt} ${fLo.ref} to ${fHi.txt} ${fHi.ref}).`);
    }
    b.chart({
      type: "stacked",
      title: "Correlation by lag (weeks)",
      subtitle: "Week-on-week changes; highlighted bar = S2S Lag",
      x: "label",
      data: o.lags.map((l) => ({ label: `${l.lag}w`, best: l.lag === o.lag ? l.r : 0, other: l.lag === o.lag ? 0 : l.r })),
      series: [{ key: "best", label: "Best lag" }, { key: "other", label: "Other lags" }],
    });
    b.say(`Coverage: ${b.c(fWeeks)} weeks of closed-deal history and ${b.c(fDeals)} attributed closed deals; the exact S2S Yield is ${b.c(fYield)} per 1,000 organic-search sessions.`);
  }

  // Hop lags (exact, from records).
  const s2l = p.chain.hops.find((x) => x.from === "Search" && x.to === "Lead");
  const l2d = p.chain.hops.find((x) => x.from === "Lead" && x.to === "Deal");
  if (s2l?.medianDays != null && l2d?.medianDays != null) {
    const f1 = b.f(`Median days from a buyer's first organic-search session to the lead (${s2l.n} buyers)`, s2l.medianDays, "days", "leads");
    const f2 = b.f(`Median days from lead to closed deal (${l2d.n} deals)`, l2d.medianDays, "days", "deal_outcomes");
    b.say(`Along the chain, buyers took a median ${b.c(f1)} from their first organic-search visit to the lead, and closed a median ${b.c(f2)} after it.`);
  }

  const best = (rows: ScopeResult[]) => rows.filter((r) => r.index != null && r.status === "significant").sort((a, c) => (c.index ?? 0) - (a.index ?? 0))[0];
  const topR = best(p.regions);
  if (topR) {
    const fi = b.f(`S2S Index — ${topR.label}`, topR.index, undefined, "deal_outcomes");
    const fl = b.f(`S2S Lag — ${topR.label}`, topR.lag ?? "n/a", topR.lag != null ? "weeks" : undefined, "deal_outcomes");
    const fr = b.f(`Best-lag r — ${topR.label}`, topR.r ?? "n/a", undefined, "deal_outcomes");
    b.say(`By region, the clearest search-to-sale link is ${topR.label}: index ${b.c(fi)}, lag ${b.c(fl)}, r = ${fr.txt} ${fr.ref}.`);
  }
  const topT = best(p.topics);
  if (topT) {
    const fi = b.f(`S2S Index — topic "${topT.label}"`, topT.index, undefined, "deal_outcomes");
    const fl = b.f(`S2S Lag — topic "${topT.label}"`, topT.lag ?? "n/a", topT.lag != null ? "weeks" : undefined, "deal_outcomes");
    b.say(`By topic, "${topT.label}" leads: index ${b.c(fi)} at a lag of ${b.c(fl)}.`);
  }
  const withheldRegions = p.regions.filter((r) => r.status === "insufficient").length;
  if (withheldRegions) {
    const fw = b.f("Regions withheld for too little outcome data", withheldRegions, undefined, "deal_outcomes");
    b.say(`${b.c(fw)} of the tracked regions don't yet have enough closed deals for their own read.`);
  }
  if (p.alt.firstParty && p.alt.firstParty.r != null) {
    const fa = b.f("Cross-check: first-party organic demand → closed deals, best-lag r", p.alt.firstParty.r, undefined, "session_rollup");
    const fap = b.f("Cross-check permutation p-value", pStr(p.alt.firstParty.p), undefined, "session_rollup");
    b.say(`As a cross-check, first-party organic demand alone gives r = ${fa.txt} ${fa.ref} (p = ${fap.txt} ${fap.ref}).`);
  }
  if (real) b.f("Weeks of market visibility history", p.maturity.marketWeeks, undefined, mkt);
  b.f("Weeks of history for high confidence", p.maturity.weeksTarget, undefined, "deal_outcomes");
  b.f("Attributed closed deals for high confidence", p.maturity.dealsTarget, undefined, "deal_outcomes");

  if (p.regions.some((r) => r.index != null)) {
    b.chart({ type: "hbar", title: "S2S Index by region", x: "label", data: p.regions.filter((r) => r.index != null).sort((a, c) => (c.index ?? 0) - (a.index ?? 0)).map((r) => ({ label: r.label, index: r.index, sub: `lag ${r.lag}w` })), series: [{ key: "index", label: "S2S Index" }] });
  }
  const s = p.series.scopes.all;
  const lag = o.lag ?? 0;
  const maxX = Math.max(1, ...s.x.filter((v): v is number => v != null)), maxY = Math.max(1, ...s.y.filter((v): v is number => v != null));
  const src = p.driver === "market" ? s.x : s.xfp;
  const maxS = Math.max(1, ...src.filter((v): v is number => v != null));
  b.chart({
    type: "line",
    title: `Visibility (shifted ${lag} weeks) vs closed deals`,
    subtitle: "Each series indexed to its own peak = 100",
    x: "label",
    data: p.series.weeks.map((w, i) => ({ label: w.slice(5), visibility: src[i - lag] != null ? Math.round((100 * src[i - lag]!) / (p.driver === "market" ? maxX : maxS)) : null, deals: s.y[i] != null ? Math.round((100 * s.y[i]!) / maxY) : null })).filter((d) => d.deals != null),
    series: [{ key: "visibility", label: "Visibility (shifted)" }, { key: "deals", label: "Closed deals" }],
  });

  b.caveats.push(...p.caveats.slice(0, 5));
  if (p.demo) b.caveats.unshift("Demo visibility data (synthetic) — this brand's market series is generated for demonstration; do not read it as market data.");
  b.next.push(...p.maturity.unlocks.slice(0, 4));
  return b.build(o.confidence);
}
