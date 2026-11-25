import type { Assessment, AssessmentResult } from "../types";
import { Builder, confFromN, dayLabel, minConf } from "../helpers";
import { clusterTerms, intentOf, laggedCorrelations, pctv, ratio, round } from "../stats";
import { MarketUnavailable, ahrefsOrganicHistory, dfsRankHistory, isPlaceholderDomain, searchVolume } from "@/server/connectors/market";

const W = `tenant_id = $1 and started_at >= $2 and started_at < $3`;
const ER = `tenant_id = $1 and period = 'day' and period_start >= date_trunc('day', $2::timestamptz) and period_start < $3`;

/** Merge market-data facts into an existing result, continuing the F# numbering. */
function extend(base: AssessmentResult) {
  const b = new Builder(base.facts.length + 1);
  const done = (confidence = base.confidence): AssessmentResult => ({
    ...base,
    facts: [...base.facts, ...b.facts],
    charts: [...base.charts, ...b.charts],
    kpis: [...base.kpis, ...b.kpis],
    caveats: [...base.caveats, ...b.caveats],
    highlights: [...base.highlights, ...b.highlights],
    next: [...base.next, ...b.next],
    confidence,
  });
  return { b, done };
}

function marketGap(e: unknown, what: string) {
  if (e instanceof MarketUnavailable) return `${what} not included: ${e.message}. ${e.hint}`;
  return `${what} not included: ${(e as Error).message}.`;
}

export const searchIntent: Assessment = {
  key: "search_intent",
  name: "Search Intent",
  question: "What are visitors searching for on-site, how does it cluster by intent, and how does it compare with market demand?",
  category: "Content & search",
  method: "On-site search terms from event_rollup, clustered in code by TF-IDF-weighted token overlap and tagged by an intent lexicon; market volume from DataForSEO Google Ads search volume when connected.",
  needsMarket: true,
  task: "search_intent",
  keywords: ["search", "intent", "query", "queries", "keyword", "looking for", "zero result", "demand"],
  async compute(q, t, p) {
    const b = new Builder();
    const terms = await q.q<{ term: string; count: number; visitors: number }>(
      `select dim_value term, sum(value)::int count, sum(visitors)::int visitors from event_rollup where ${ER} and metric = 'search_term' and dim_value <> '(none)' group by 1 order by 2 desc limit 300`,
      [t, p.from, p.to],
    );
    const zero = await q.q<{ term: string; count: number }>(
      `select dim_value term, sum(value)::int count from event_rollup where ${ER} and metric = 'zero_result_term' and dim_value <> '(none)' group by 1 order by 2 desc limit 20`,
      [t, p.from, p.to],
    );
    const total = terms.reduce((s, x) => s + x.count, 0);
    const zeroTotal = zero.reduce((s, x) => s + x.count, 0);
    const f1 = b.f("On-site searches", total, undefined, "event_rollup:search_term");
    const f2 = b.f("Distinct search terms", terms.length, undefined, "event_rollup:search_term");
    const f3 = b.f("Zero-result search rate", pctv(zeroTotal, total + zeroTotal), "%", "event_rollup:zero_result_term");
    b.kpi("Searches", f1);
    b.kpi("Distinct terms", f2);
    b.kpi("Zero-result rate", f3);
    if (!total) {
      b.caveats.push("No on-site searches were recorded in this period — check that search_query events are enabled in Settings → Events.");
      return b.build("low");
    }
    b.say(`Visitors ran ${b.c(f1)} on-site searches across ${b.c(f2)} distinct terms; ${b.c(f3)} returned nothing.`);

    const clusters = clusterTerms(terms.map((x) => ({ term: x.term, count: x.count })));
    b.chart({ type: "hbar", title: "Search clusters by volume", subtitle: "Terms grouped by shared vocabulary", x: "label", unit: "count", data: clusters.slice(0, 10).map((c) => ({ label: c.label, searches: c.volume, sub: `${c.members.length} terms` })), series: [{ key: "searches", label: "Searches" }] });
    clusters.slice(0, 5).forEach((c, i) => {
      const r = b.f(`Cluster "${c.label}" — share of searches (${c.members.length} terms: ${c.members.slice(0, 4).map((m) => m.term).join(", ")})`, pctv(c.volume, total), "%", "event_rollup:search_term");
      if (i === 0) b.say(`The largest intent cluster is "${c.label}" at ${b.c(r)} of searches.`);
    });
    const intents = new Map<string, number>();
    for (const x of terms) intents.set(intentOf(x.term), (intents.get(intentOf(x.term)) ?? 0) + x.count);
    const intentRows = [...intents.entries()].sort((a, c) => c[1] - a[1]);
    b.chart({ type: "donut", title: "Search intent mix", x: "label", data: intentRows.map(([k, v]) => ({ label: k, value: v })), series: [{ key: "value" }] });
    const irefs = intentRows.map(([k, v]) => b.f(`Intent share — ${k}`, pctv(v, total), "%", "event_rollup:search_term"));
    b.say(`By intent, ${intentRows[0][0].toLowerCase()} queries lead with ${b.c(irefs[0])}${intentRows[1] ? `, followed by ${intentRows[1][0].toLowerCase()} at ${b.c(irefs[1])}` : ""}.`);
    if (zero.length) {
      b.chart({ type: "barlist", title: "Zero-result terms (content gaps)", x: "label", unit: "count", data: zero.slice(0, 8).map((z) => ({ label: z.term, value: z.count })), series: [{ key: "value" }] });
      const fz = b.f(`Top zero-result term: "${zero[0].term}"`, zero[0].count, undefined, "event_rollup:zero_result_term");
      b.say(`The biggest unmet query is "${zero[0].term}" (${b.c(fz)} searches with no results) — a content or catalogue gap.`);
    }
    const sconv = (await q.one<{ sn: number; sc: number; nn: number; nc: number }>(
      `select count(*) filter (where cardinality(search_terms) > 0)::int sn, count(*) filter (where cardinality(search_terms) > 0 and converted)::int sc,
              count(*) filter (where cardinality(search_terms) = 0)::int nn, count(*) filter (where cardinality(search_terms) = 0 and converted)::int nc
         from session_rollup where ${W}`,
      [t, p.from, p.to],
    ))!;
    const fs1 = b.f("Conversion rate of sessions that searched", pctv(sconv.sc, sconv.sn), "%", "session_rollup");
    const fs2 = b.f("Conversion rate of sessions that did not search", pctv(sconv.nc, sconv.nn), "%", "session_rollup");
    b.say(`Searchers convert at ${b.c(fs1)} vs ${b.c(fs2)} for non-searchers.`);
    const settings = await q.one<{ country?: string }>(`select settings->>'country' country from tenants where id = $1`, [t]);
    b.state = { terms: terms.slice(0, 20).map((x) => ({ term: x.term, count: x.count })), total, country: settings?.country ?? "IN" };
    b.caveats.push("Clustering is lexical (shared words), not semantic — synonyms like “EMI” and “finance” land in separate clusters unless they share a word.");
    return b.build(confFromN(total, 200, 2000));
  },
  async enrich(tenantId, _p, base) {
    const st = base.state as { terms?: { term: string; count: number }[]; total?: number; country?: string } | undefined;
    const { b, done } = extend(base);
    if (!st?.terms?.length) return base;
    try {
      const vol = await searchVolume(tenantId, st.terms.map((x) => x.term), st.country ?? "IN");
      const byTerm = new Map(vol.items.map((i) => [i.keyword, i.volume]));
      const rows = st.terms.map((x) => ({ term: x.term, onsite: x.count, market: byTerm.get(x.term.toLowerCase()) ?? 0 }));
      const mTotal = rows.reduce((s, r) => s + r.market, 0);
      const oTotal = rows.reduce((s, r) => s + r.onsite, 0);
      const fm = b.f("Monthly Google search volume for the top on-site terms (sum)", mTotal, undefined, "dataforseo:keywords_data/google_ads/search_volume");
      b.say(`In the wider market, the same top terms carry ${b.c(fm)} monthly Google searches.`);
      if (mTotal && oTotal) {
        const gaps = rows.map((r) => ({ ...r, gap: pctv(r.market, mTotal) - pctv(r.onsite, oTotal) })).sort((a, c) => c.gap - a.gap);
        b.chart({ type: "table", title: "On-site share vs market share (top terms)", data: rows.slice(0, 12).map((r) => ({ term: r.term, onsite_searches: r.onsite, onsite_share: `${pctv(r.onsite, oTotal)}%`, market_volume: r.market, market_share: `${pctv(r.market, mTotal)}%` })) });
        const g = gaps[0];
        const fg = b.f(`Largest market-vs-site gap: "${g.term}" (market share minus on-site share)`, round(g.gap, 1), "pts", "dataforseo:keywords_data/google_ads/search_volume");
        b.say(`"${g.term}" is the most under-served theme: its market share of demand exceeds its on-site share by ${b.c(fg)}.`);
        for (const r of rows.slice(0, 5)) b.f(`Market monthly volume — "${r.term}"`, r.market, undefined, "dataforseo:keywords_data/google_ads/search_volume");
      }
      if (!vol.items.some((i) => i.volume)) b.caveats.push("DataForSEO returned no volume for these terms — they may be too long-tail or brand-specific.");
      return done();
    } catch (e) {
      b.caveats.push(marketGap(e, "Market search volume (DataForSEO)"));
      b.next.push("Connect DataForSEO in Settings → Credentials to compare on-site demand with Google search volume.");
      return done(minConf(base.confidence, "medium"));
    }
  },
};

export const seoBehavior: Assessment = {
  key: "seo_behavior",
  name: "SEO-Behavioral Correlation",
  question: "Does organic visibility move with on-site research and dealer-locator demand, and with what lag?",
  category: "Content & search",
  method: "Weekly organic sessions, topic engagement and dealer-locator rate from session_rollup; lagged Pearson correlation against Ahrefs organic-traffic history (or DataForSEO rank history) when connected.",
  needsMarket: true,
  task: "stat_narration",
  keywords: ["seo", "organic", "ranking", "rank", "visibility", "google", "serp"],
  async compute(q, t, p) {
    const b = new Builder();
    const weeks = await q.q<{ wk: string; n: number; org: number; org_eng: number; dl: number; research: number }>(
      `select date_trunc('week', started_at)::date::text wk, count(*)::int n,
              count(*) filter (where utm_medium = 'organic' or (utm_source is null and referrer ~* '(google|bing|duckduckgo|yahoo)\\.'))::int org,
              count(*) filter (where (utm_medium = 'organic' or (utm_source is null and referrer ~* '(google|bing|duckduckgo|yahoo)\\.')) and (page_views >= 2 or duration_s >= 60))::int org_eng,
              count(*) filter (where dealer_locator > 0)::int dl,
              count(*) filter (where cardinality(topics) > 0)::int research
         from session_rollup where ${W} group by 1 order by 1`,
      [t, p.from, p.to],
    );
    const n = weeks.reduce((s, w) => s + w.n, 0);
    const org = weeks.reduce((s, w) => s + w.org, 0);
    const fo = b.f("Organic search sessions", org, undefined, "session_rollup");
    const fs = b.f("Organic share of sessions", pctv(org, n), "%", "session_rollup");
    const fe = b.f("Engaged rate of organic sessions", pctv(weeks.reduce((s, w) => s + w.org_eng, 0), org), "%", "session_rollup");
    const fd = b.f("Dealer-locator sessions per 1,000 sessions", round(1000 * ratio(weeks.reduce((s, w) => s + w.dl, 0), n), 1), undefined, "session_rollup");
    const fw = b.f("Weeks in the series", weeks.length, undefined, "session_rollup");
    b.kpi("Organic sessions", fo);
    b.kpi("Organic share", fs);
    b.kpi("Dealer-locator / 1k", fd);
    b.say(`Organic search brought ${b.c(fo)} sessions (${b.c(fs)} of traffic), of which ${b.c(fe)} were engaged; dealer-locator use ran at ${b.c(fd)} sessions per 1,000.`);
    b.chart({
      type: "line",
      title: "Weekly organic sessions vs dealer-locator rate",
      x: "label",
      data: weeks.map((w) => ({ label: dayLabel(w.wk), organic: w.org, dealer_locator_per_1k: round(1000 * ratio(w.dl, w.n), 1) })),
      series: [{ key: "organic", label: "Organic sessions" }, { key: "dealer_locator_per_1k", label: "Dealer locator / 1k" }],
    });
    const lags = laggedCorrelations(weeks.map((w) => w.org), weeks.map((w) => 1000 * ratio(w.dl, w.n)), 3);
    const best = lags.filter((l) => l.r != null).sort((a, c) => Math.abs(c.r!) - Math.abs(a.r!))[0];
    if (best) {
      const fr = b.f(`Strongest internal correlation: organic sessions → dealer-locator rate at a ${best.lag}-week lag (Pearson r)`, round(best.r!, 2), undefined, "session_rollup");
      b.say(`Internally, weekly organic volume and dealer-locator rate correlate at r = ${fr.txt} ${fr.ref} (lag ${best.lag} week${best.lag === 1 ? "" : "s"}, ${b.c(fw)} of data).`);
    }
    const tenant = await q.one<{ domain: string | null; country: string | null }>(`select domain, settings->>'country' country from tenants where id = $1`, [t]);
    b.state = { weeks: weeks.map((w) => ({ wk: w.wk, n: w.n, org: w.org, dl: w.dl })), domain: tenant?.domain ?? null, country: tenant?.country ?? "IN", from: p.from, to: p.to };
    b.caveats.push(`Correlation over ${weeks.length} weekly points is fragile: with fewer than ~12 points, |r| below 0.6 is indistinguishable from noise.`);
    b.caveats.push("Correlation between visibility and on-site behaviour does not show that rankings cause dealer visits — seasonality and paid media move both.");
    return b.build(minConf(confFromN(n), weeks.length >= 12 ? "medium" : "low"));
  },
  async enrich(tenantId, _p, base) {
    const st = base.state as { weeks: { wk: string; n: number; org: number; dl: number }[]; domain: string | null; country: string; from: string; to: string };
    const { b, done } = extend(base);
    if (isPlaceholderDomain(st.domain)) {
      b.caveats.push(`Ranking/visibility half not included: the brand domain (${st.domain ?? "not set"}) is a placeholder, so there is nothing to look up in Ahrefs or DataForSEO. Set the real domain in Settings → Brand.`);
      b.next.push("Set the real brand domain and connect Ahrefs or DataForSEO to correlate rankings with on-site demand.");
      return done();
    }
    const internalDl = st.weeks.map((w) => 1000 * ratio(w.dl, w.n));
    try {
      const hist = await ahrefsOrganicHistory(tenantId, st.domain!, st.from, st.to, st.country);
      if (hist.length < 4) throw new Error("fewer than 4 weekly points returned");
      const byWeek = new Map(hist.map((h) => [h.date.slice(0, 10), h.traffic]));
      // Align by nearest week start.
      const vis = st.weeks.map((w) => {
        const d = new Date(w.wk).getTime();
        let bestV = 0, bestD = Infinity;
        for (const [k, v] of byWeek) { const dd = Math.abs(new Date(k).getTime() - d); if (dd < bestD) { bestD = dd; bestV = v; } }
        return bestV;
      });
      const fv = b.f("Ahrefs estimated weekly organic traffic (latest week)", vis[vis.length - 1] ?? 0, undefined, "ahrefs:site-explorer/metrics-history");
      const lags = laggedCorrelations(vis, internalDl, 3);
      const best = lags.filter((l) => l.r != null).sort((a, c) => Math.abs(c.r!) - Math.abs(a.r!))[0];
      b.chart({ type: "line", title: "Organic visibility (Ahrefs) vs dealer-locator rate", x: "label", data: st.weeks.map((w, i) => ({ label: dayLabel(w.wk), visibility: vis[i], dealer_locator_per_1k: round(internalDl[i], 1) })), series: [{ key: "visibility", label: "Est. organic traffic" }, { key: "dealer_locator_per_1k", label: "Dealer locator / 1k" }] });
      if (best) {
        const fr = b.f(`Visibility → dealer-locator correlation at ${best.lag}-week lag (Pearson r)`, round(best.r!, 2), undefined, "ahrefs:site-explorer/metrics-history");
        b.say(`Ahrefs puts weekly organic traffic at ${b.c(fv)}; its strongest link to dealer-locator rate is r = ${fr.txt} ${fr.ref} at a ${best.lag}-week lag.`);
      }
      return done();
    } catch (e1) {
      try {
        const hist = await dfsRankHistory(tenantId, st.domain!, st.country);
        if (!hist.length) throw new Error("no rank history for this domain");
        const last = hist[hist.length - 1];
        const fk = b.f(`DataForSEO ranked keywords (${last.date.slice(0, 7)})`, last.keywords, undefined, "dataforseo:dataforseo_labs/google/historical_rank_overview");
        const ft = b.f(`DataForSEO keywords in top 10 (${last.date.slice(0, 7)})`, last.top10, undefined, "dataforseo:dataforseo_labs/google/historical_rank_overview");
        b.chart({ type: "line", title: "Monthly organic visibility (DataForSEO)", x: "label", data: hist.slice(-12).map((h) => ({ label: h.date.slice(0, 7), keywords: h.keywords, top10: h.top10 })), series: [{ key: "keywords", label: "Ranked keywords" }, { key: "top10", label: "Top-10 keywords" }] });
        b.say(`DataForSEO shows ${b.c(fk)} ranked keywords, ${b.c(ft)} of them in the top 10; monthly granularity is too coarse to correlate with the weekly on-site series.`);
        b.caveats.push(marketGap(e1, "Weekly Ahrefs visibility"));
        return done();
      } catch (e2) {
        b.caveats.push(marketGap(e1, "Ranking/visibility history (Ahrefs)"), marketGap(e2, "Ranking history (DataForSEO)"));
        b.next.push("Connect Ahrefs (weekly organic traffic) to complete the external half of this correlation.");
        return done(minConf(base.confidence, "low"));
      }
    }
  },
};

