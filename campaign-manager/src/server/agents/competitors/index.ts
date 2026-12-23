import type { AgentCtx, AgentResult } from "../types";
import { serviceKey } from "../../llm";
import { usableApify } from "../../apify";
import { ownCosts, readCompetitorAds, replaceCompetitorAds, type AdRow } from "../../competitors/store";
import { STRATEGIST_RULES, bullets, cash, factSet, int, isGrounded, isRec, mdTable, num, pc, range, rec, recs, str, strs, type Rec } from "../../competitors/shared";

/**
 * Agent 4 — Competitors.
 *
 *   scan (python/pcm/competitors)  site crawl per competitor + Meta Ad Library + Google Ads Transparency Center
 *                                  (Apify actors with a token, headless Chrome best-effort without one)
 *   store                          every observed ad → competitor_ads (one snapshot per run)
 *   analyse (pandas)               mediums, formats, longevity, themes, timeline, inferred campaign table and
 *                                  ESTIMATED spend ranges anchored on the brand's own measured CPM / CPC
 *   write                          the model interprets the tables; every figure it repeats must exist in them,
 *                                  and any money figure it writes must be worded as an estimate or range
 *
 * What is never claimed: a competitor's actual spend, CPM, CPC, CPL, leads or targeting. Those are not public.
 */

const MONEY_WORD = /₹|\$|€|£|\brs\.?\b|\binr\b|lakh|crore|\bcpm\b|\bcpc\b|\bcpl\b|\bspen[dt]|\bbudget/i;
const HEDGE = /estimat|assum|\brange|proxy|not public|not available|between|\d[\d,.]*\s*(?:l|cr|k|m|lakh|crore)?\s*(?:–|-|to)\s*(?:₹|\$|€|£|rs\.?\s*)?\d/i;
/** A model line may talk about money only as an estimate; and may repeat only figures it was given. */
const honest = (t: string, facts: Set<string>) => isGrounded(t, facts) && (!MONEY_WORD.test(t) || !/\d/.test(t) || HEDGE.test(t));

/**
 * Ads read per competitor, per source search. The public libraries hold hundreds of ads for an active advertiser,
 * and the readers charge per ad (Meta about $0.005, Google about $0.002), so this is the ceiling of what one scan
 * can cost: roughly $4 a competitor at 500. Set PCM_COMPETITOR_MAX_ADS to change it.
 */
const MAX_ADS = Math.min(3000, Math.max(50, Number(process.env.PCM_COMPETITOR_MAX_ADS) || 500));

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.budget?.currency || "INR";
  const comps = (c.competitors ?? []).filter((x) => x?.name);

  // ── 1. scan ──
  let scan: Rec;
  let apifyProblem: string | null = null;
  try {
    const ap = c.is_demo ? { token: null, problem: null } : await usableApify(ctx.tenantId, ctx.log);
    const token = ap.token;
    apifyProblem = ap.problem;
    if (token) ctx.log("Ad libraries will be read through Apify actors (Meta Ad Library, Google Ads Transparency Center)");
    scan = await ctx.py<Rec>("competitor_scan", { competitors: comps, geography: c.geography, months: 6, from: c.start_date ? String(c.start_date).slice(0, 10) : null, to: c.end_date ? String(c.end_date).slice(0, 10) : null, demo: c.is_demo, apify_token: token, max_pages: 10, max_ads: MAX_ADS }, 3_600_000);
  } catch (e) {
    ctx.log(`Competitor scan failed: ${(e as Error).message}`);
    scan = { competitors: comps.map((x) => ({ name: x.name, url: x.url, site: { pages_crawled: 0 } })), ads: [], coverage: { sources: [], gaps: [`The competitor scan failed: ${(e as Error).message}`] } };
  }
  const coverage = rec(scan.coverage);
  const scanned = (Array.isArray(scan.ads) ? scan.ads : []) as AdRow[];
  // demo rows only ever reach a demo campaign
  const toStore = c.is_demo ? scanned : scanned.filter((r) => r.source !== "demo");

  // ── 2. store, then analyse what is stored ──
  const stored = await replaceCompetitorAds(ctx.tenantId, c.id, toStore);
  ctx.log(`${stored} competitor ad rows stored`);
  const [rows, own] = await Promise.all([readCompetitorAds(ctx.tenantId, c.id), ownCosts(ctx.tenantId, cur, c.is_demo).catch(() => null)]);
  ctx.log(own ? `Own measured costs available for ${own.by_platform.map((p) => p.platform).join(", ")} — competitor estimates are anchored on them` : "No own ad history stored — competitor cost estimates fall back to category assumptions (labelled assumed)");
  const a = await ctx.py<Rec>("competitor_analyze", { ads: rows, competitors: scan.competitors, own, currency: cur, window: scan.window }, 180_000);

  const totals = rec(a.totals), win = rec(a.window);
  const compRows = recs(a.competitors), byMedium = recs(a.by_medium), byPlatform = recs(a.by_platform), themes = recs(a.themes), clusters = recs(a.narrative_clusters);
  const timeline = recs(a.timeline), finalTable = recs(a.final_table), worked = recs(a.what_worked), droppedAds = recs(a.what_dropped), formats = recs(a.formats);
  const vs = rec(a.vs_own), assumptions = strs(a.assumptions, 10, 600), learnRules = strs(a.learnings, 12, 500);
  const nAds = num(totals.ads) ?? 0;
  // Say exactly why Apify was not used (missing, rejected, no credit) rather than a generic "add a token".
  const gaps = [...(apifyProblem ? [`Apify was not used: ${apifyProblem}`] : []), ...strs(coverage.gaps, 30, 400)];
  const sources = recs(coverage.sources);
  const est = rec(totals.est_monthly_spend);
  const longDays = num(rec(a.proxy_rule).long_run_days) ?? 60, shortDays = num(rec(a.proxy_rule).short_run_days) ?? 14;

  // ── 3. code-written takeaways (each a computed fact) ──
  const rulesTake = (r: Rec): string[] => {
    const n = num(r.ads_observed) ?? 0;
    if (!n) return [`No ads were observed for ${str(r.name)} in the sources read — an absence in those sources, not proof it does not advertise.`, ...(strs(rec(r.site).platforms_tagged).length ? [`Its site carries tags for ${strs(rec(r.site).platforms_tagged).join(", ")} (a tag shows capability, not spend).`] : [])];
    const med = recs(r.medium_rows)[0], th = recs(r.themes)[0], ms = rec(r.est_monthly_spend);
    return [
      `${n} ads observed, ${int(r.active_ads)} still live; most on ${med ? `${str(med.platform)} · ${str(med.medium)} (${int(med.ads)} ads)` : "—"}.`,
      th ? `Leads with “${str(th.theme)}” (${pc(th.share)} of its ads)${str(th.example) ? ` — e.g. “${str(th.example, 110)}”` : ""}.` : "",
      num(r.median_days) != null ? `Median ad run ${int(r.median_days)} days; ${int(r.long_running)} kept ≥${longDays} days (proxy for “worked”), ${int(r.short_lived)} ended inside ${shortDays} days (proxy for “dropped”).` : "Run dates were not published for its ads, so longevity is unknown.",
      num(ms.low) != null ? `Estimated media ${range(ms.low, ms.high, cur)} a month (${str(ms.basis)}; a range, not a measurement).` : "",
      strs(r.landing_pages, 1, 200)[0] ? `Main ad destination: ${strs(r.landing_pages, 1, 200)[0]}.` : "",
    ].filter(Boolean);
  };

  // ── 4. the model's reading (tables only, never raw rows) ──
  const facts = {
    brief: { brand: c.brand, category: c.category, geography: c.geography, objective: c.objective, period: `${c.start_date ?? "?"} to ${c.end_date ?? "?"}`, currency: cur },
    window: win, totals, proxy_rule: a.proxy_rule,
    competitors: compRows.map((r) => ({
      name: r.name, ads_observed: r.ads_observed, active_ads: r.active_ads, share_of_observed: r.share_of_observed, platforms: r.platforms, mediums: recs(r.medium_rows).slice(0, 5), formats: r.formats,
      median_days: r.median_days, long_running: r.long_running, short_lived: r.short_lived, themes: recs(r.themes).slice(0, 5).map((t) => ({ theme: t.theme, ads: t.ads, share: t.share, median_days: t.median_days, example: t.example })),
      distinctive_terms: r.distinctive_terms, est_monthly_spend_range: { low: rec(r.est_monthly_spend).low, high: rec(r.est_monthly_spend).high, basis: rec(r.est_monthly_spend).basis },
      landing_pages: recs(r.landing_rows).slice(0, 3), site: { headline: rec(r.site).h1, meta: str(rec(r.site).meta_description, 200), offers: strs(rec(r.site).offers, 4, 170), platforms_tagged: rec(r.site).platforms_tagged },
    })),
    by_medium: byMedium.slice(0, 20), formats, themes: themes.slice(0, 14), narrative_clusters: clusters.slice(0, 8),
    timeline: timeline.map((t) => ({ month: t.label, live_ads: t.live_ads, new_ads: t.new_ads, est_spend_low: t.spend_low, est_spend_high: t.spend_high })),
    kept_longest: worked.slice(0, 10).map((w) => ({ competitor: w.competitor, medium: `${str(w.platform)} · ${str(w.medium)}`, format: w.format, headline: w.headline, theme: w.theme, days: w.days, active: w.active })),
    ended_fastest: droppedAds.slice(0, 8).map((w) => ({ competitor: w.competitor, medium: `${str(w.platform)} · ${str(w.medium)}`, format: w.format, headline: w.headline, theme: w.theme, days: w.days })),
    brand_own_record: vs, estimate_method: assumptions, coverage_gaps: gaps.slice(0, 12), is_demo: c.is_demo,
  };
  let j: Rec | null = null;
  let mode: "llm" | "rules" = "rules";
  if (nAds > 0) {
    const res = await ctx.llm({
      json: true,
      system: `You are a senior performance-marketing strategist reading six months of competitor advertising for a client. The tables below were computed in code from ads observed in public ad libraries.\n${STRATEGIST_RULES}\n` +
        `- Competitor spend, CPM and CPC are ESTIMATES with a low–high range. Whenever you mention money, give the range and the word "estimated". Never state a competitor's CPL, leads, sales or audience targeting — they are not public.\n` +
        `- "Kept ≥ ${longDays} days" is a proxy for an ad that worked and "ended inside ${shortDays} days" a proxy for one that did not. Say "proxy" when you lean on them.\n- Campaign and ad-set groupings are inferred from landing page, theme and format.`,
      prompt: `Client: ${c.brand} (${c.category || "category not stated"}; ${c.geography || "geography not stated"}).\nClient objective: ${c.objective || "not stated"}\n\nReturn JSON with exactly these keys:\n` +
        `{"executive_summary": string (90–130 words: who is loudest, where, with what message, and what it means for the client),\n "competitors": [{"name": string, "takeaways": string[] (2–4 specific points per competitor)}],\n` +
        ` "learnings": string[] (5–8: what the client should take from this, each citing a figure from the tables),\n "what_worked": string[] (3–5, proxy-based),\n "what_did_not": string[] (2–4, proxy-based),\n` +
        ` "narrative_insights": string[] (3–5 on creative and message: themes, formats, hooks, calls to action),\n "white_space": string[] (2–4 openings for the client that the tables support)}\n\nTABLES (JSON):\n${JSON.stringify(facts)}`,
    });
    if (res && isRec(res.json)) {
      j = res.json;
      mode = "llm";
    } else if (res) ctx.log("The model's answer was not usable JSON — writing the document from the computed tables.");
  } else ctx.log("No ads were observed, so no model is called — the document states what was and was not read.");

  const fset = factSet(facts);
  let rejected = 0;
  const take = (v: unknown, n: number) => {
    const all = strs(v, n, 500);
    const ok = all.filter((t) => honest(t, fset));
    rejected += all.length - ok.length;
    return ok;
  };
  const mTake = new Map<string, string[]>();
  for (const r of recs(j?.competitors)) mTake.set(str(r.name).toLowerCase(), take(r.takeaways, 4));
  const mSummary = str(j?.executive_summary, 1400);
  const mLearn = j ? take(j.learnings, 8) : [], mWorked = j ? take(j.what_worked, 5) : [], mNot = j ? take(j.what_did_not, 4) : [], mNarr = j ? take(j.narrative_insights, 5) : [], mWhite = j ? take(j.white_space, 4) : [];
  if (rejected) ctx.log(`${rejected} model statement(s) were dropped: a figure not in the tables, or money stated without being called an estimate`);

  const competitors = compRows.map((r) => {
    const m = mTake.get(str(r.name).toLowerCase()) ?? [];
    const ms = rec(r.est_monthly_spend);
    return {
      name: str(r.name), url: str(r.url, 300), mediums: strs(r.mediums, 12, 80), ads_observed: num(r.ads_observed) ?? 0, creative_versions: num(r.creative_versions) ?? num(r.ads_observed) ?? 0, own_page_ads: num(r.own_page_ads) ?? 0, active_ads: num(r.active_ads) ?? 0, ended_ads: num(r.ended_ads) ?? 0,
      share_of_observed: num(r.share_of_observed), formats: rec(r.formats), platforms: rec(r.platforms), narratives: strs(r.narratives, 6, 80),
      est_monthly_spend: { low: num(ms.low), high: num(ms.high), basis: str(ms.basis) === "observed" ? "observed" : "estimated", method: str(ms.method, 900) },
      landing_pages: strs(r.landing_pages, 6, 300), takeaways: m.length >= 2 ? m : rulesTake(r), takeaways_basis: m.length >= 2 ? "model reading of the tables" : "computed",
      median_days: num(r.median_days), long_running: num(r.long_running) ?? 0, short_lived: num(r.short_lived) ?? 0, themes: recs(r.themes).slice(0, 8), distinctive_terms: strs(r.distinctive_terms, 8, 40),
      medium_rows: recs(r.medium_rows).slice(0, 8), landing_rows: recs(r.landing_rows).slice(0, 6), platforms_tagged: strs(r.platforms_tagged, 10),
      site: { pages_crawled: num(rec(r.site).pages_crawled) ?? 0, title: str(rec(r.site).title, 160), offers: strs(rec(r.site).offers, 5, 200), ctas: strs(rec(r.site).ctas, 6, 60), tags: strs(rec(r.site).tags, 20, 40), source: str(rec(r.site).source) || "crawl" },
    };
  });

  const summaryRules = nAds
    ? `${int(nAds)} competitor ads (${int(totals.creative_versions ?? nAds)} creative versions) were observed across ${int(totals.competitors_with_ads)} of ${int(totals.competitors)} competitors between ${str(win.from)} and ${str(win.to)}${c.is_demo ? " (synthetic demo data)" : ""}; ${int(totals.active)} are still live. ` +
      `${learnRules.slice(0, 3).join(" ")} Estimated combined media across them: ${range(est.low, est.high, cur)} a month — an estimate with a wide range, not a measurement.`
    : `No competitor ads were observed in the sources read${comps.length ? "" : " — the brief names no competitors"}. ${gaps[0] ?? ""} Nothing below is estimated or filled in.`;

  const output = {
    is_demo_data: !!c.is_demo, currency: cur, window: win, totals,
    summary: mSummary && honest(mSummary, fset) ? mSummary : summaryRules,
    competitors, by_medium: byMedium, by_platform: byPlatform, formats, themes, narrative_clusters: clusters, timeline,
    final_table: finalTable, final_table_total: num(a.final_table_total) ?? finalTable.length,
    what_worked: worked, what_dropped: droppedAds, examples: recs(a.examples).slice(0, 24),
    insights: { what_worked: mWorked, what_did_not: mNot, narratives: mNarr, white_space: mWhite },
    learnings: mLearn.length >= 3 ? mLearn : learnRules, learnings_basis: mLearn.length >= 3 ? "model reading of the tables" : "computed",
    computed_learnings: learnRules, vs_own: vs, assumptions, proxy_rule: a.proxy_rule,
    coverage: { sources, gaps },
    honesty: {
      observed: "Ad counts, formats, dates, landing pages and copy — read from public ad libraries and stored row by row.",
      estimated: "Spend, CPM and CPC — low–high ranges from the stated method; never a measured figure.",
      not_available: "Competitor CPL, leads, sales, audience targeting, and their real campaign / ad-set structure.",
    },
    rejected_model_statements: rejected,
  };

  // ── 5. the document ──
  const basisTag = (b: unknown) => (str(b) === "observed" ? "observed" : str(b) === "assumed" ? "assumed" : "estimated");
  const md = [
    `# Competitor intelligence — ${c.brand}`,
    c.is_demo ? "> **Demo brand.** The competitor ads below are synthetic illustrations (source “demo”), not the real advertising of the companies named. All analysis on them ran for real." : "",
    `> **How to read this.** *Observed*: ads, formats, dates, landing pages and copy — public, stored row by row. *Estimated*: spend, CPM and CPC — ranges with the method stated below. *Not available*: competitor CPL, leads, sales, targeting and true campaign / ad-set structure.`,
    `## Summary\n${output.summary}`,
    `## What was read\n` + (sources.length ? mdTable(["Competitor", "Source", "Method", "Ads", "Note"], sources.map((s) => [str(s.competitor), str(s.source, 80), str(s.method, 60), int(s.ads), str(s.note, 160) || "—"])) : "No source returned anything.") +
      (gaps.length ? `\n\n**Not obtained**\n${bullets(gaps.slice(0, 14))}` : ""),
    nAds ? `## Who is advertising\n` + mdTable(["Competitor", "Ads observed", "Creative versions", "Live now", "Platforms", "Top format", "Median run (days)", `Kept ≥${longDays}d`, "Media / month (estimated range)"],
      competitors.map((r) => [r.name, r.ads_observed, r.creative_versions, r.active_ads, Object.entries(r.platforms).map(([k, v]) => `${k} ${v}`).join(", ") || "—", Object.keys(r.formats)[0] ?? "—", int(r.median_days), r.long_running, range(r.est_monthly_spend.low, r.est_monthly_spend.high, cur)])) : "",
    nAds ? `## Mediums used\n` + mdTable(["Platform", "Medium", "Ads", "Share of observed", "Competitors using it", "Median run (days)", "Media in window (estimated range)"],
      byMedium.map((m) => [str(m.platform), str(m.medium), int(m.ads), pc(m.share), `${int(m.n_competitors)} of ${int(totals.competitors)}`, int(m.median_days), range(m.spend_low, m.spend_high, cur)])) : "",
    nAds ? `## Budgets per platform — estimated\nNo ad library publishes commercial ad spend. These are ranges, not measurements.\n\n` + mdTable(["Platform", "Ads", "Share of observed", "Media in window (range)", "Basis"],
      byPlatform.map((p) => [str(p.platform), int(p.ads), pc(p.share), range(p.spend_low, p.spend_high, cur), basisTag(p.basis)])) +
      `\n\nAll competitors together: **${range(est.low, est.high, cur)} a month (estimated)** over the ${str(win.months)}-month window.` : "",
    nAds ? `## Cost per audience — CPM, CPC, CPL\n` + mdTable(["Platform", "Medium", "CPM range", "CPC range", "Anchor", "CPL"],
      byMedium.map((m) => [str(m.platform), str(m.medium), range(m.cpm_low, m.cpm_high, cur), range(m.cpc_low, m.cpc_high, cur),
        m.cost_anchor === "own" ? `your measured cost (CPM ${cash(m.own_cpm, cur, false)}, CPC ${cash(m.own_cpc, cur, false)}) ×0.7–1.4 — estimated` : "category assumption — assumed", "not public"])) : "",
    nAds ? `## Activity by month\n` + mdTable(["Month", "Ads live", "New ads", ...competitors.map((r) => r.name), "Media (estimated range)"],
      timeline.map((t) => [str(t.label) + (t.partial ? "*" : ""), int(t.live_ads), int(t.new_ads), ...competitors.map((r) => int(t[r.name])), range(t.spend_low, t.spend_high, cur)])) + `\n\n\\* partial month. ${int(output.final_table_total)} distinct campaign groupings were inferred (landing page × theme × format); real campaign counts are not public.` : "",
    nAds ? `## What worked — by the longevity proxy\nAn ad kept live ≥${longDays} days is treated as one the advertiser judged worth keeping. It is a proxy: results are not public.\n\n` +
      (mWorked.length ? bullets(mWorked) + "\n\n" : "") +
      (worked.length ? mdTable(["Competitor", "Medium", "Format", "Headline", "Theme", "Days live", "Still live"], worked.slice(0, 10).map((w) => [str(w.competitor), `${str(w.platform)} · ${str(w.medium)}`, str(w.format), str(w.headline, 90) || str(w.body, 90) || "—", str(w.theme), int(w.days), w.active ? "yes" : "no"])) : `No ad ran ≥${longDays} days in the window.`) : "",
    nAds ? `## What did not — by the same proxy\nAds that ended inside ${shortDays} days: tested and dropped, or deliberately short promotions.\n\n` + (mNot.length ? bullets(mNot) + "\n\n" : "") +
      (droppedAds.length ? mdTable(["Competitor", "Medium", "Format", "Headline", "Theme", "Days live"], droppedAds.slice(0, 8).map((w) => [str(w.competitor), `${str(w.platform)} · ${str(w.medium)}`, str(w.format), str(w.headline, 90) || str(w.body, 90) || "—", str(w.theme), int(w.days)])) : `No ad ended inside ${shortDays} days.`) : "",
    nAds ? `## Narratives and creative\n` + (mNarr.length ? bullets(mNarr) + "\n\n" : "") +
      mdTable(["Theme", "Ads", "Share", "Competitors", "Median run (days)", `Kept ≥${longDays}d`, `Ended <${shortDays}d`, "Typical headline"],
        themes.slice(0, 12).map((t) => [str(t.theme), int(t.ads), pc(t.share), strs(t.competitors).length, int(t.median_days), pc(t.long_run_rate), pc(t.short_run_rate), str(t.example, 80) || "—"])) +
      (clusters.length ? `\n\n**Message clusters (TF-IDF + k-means over the ad copy)**\n` + bullets(clusters.slice(0, 6).map((k) => `“${str(k.label)}” — ${int(k.ads)} ads from ${strs(k.competitors).join(", ")}; median run ${int(k.median_days)} days`)) : "") : "",
    nAds ? `## Basis of the campaigns and ad-set mapping\nCampaign objectives, ad sets and targeting are not published. Each row groups one competitor's ads by landing page, theme and format — an inferred structure. The theme and destination indicate the basis (lead capture, offer, brand).\n\n` +
      mdTable(["Competitor", "Platform · medium", "Campaign (inferred)", "Ad set (inferred)", "Narrative", "Media in window (range)", "Outcome (proxy)", "Basis"],
        finalTable.slice(0, 12).map((r) => [str(r.competitor), `${str(r.platform)} · ${str(r.medium)}`, str(r.campaign, 90), str(r.adset, 40).replace(" (targeting not public)", ""), str(r.narrative, 70), range(r.spend_low, r.spend_high, cur), str(r.outcome_short, 80), basisTag(r.basis)])) +
      `\n\nCost for every row is the CPM / CPC range of its medium in the table above; CPL and audience are not public.` +
      (output.final_table_total > 12 ? ` ${output.final_table_total - 12} more rows are in the full table above this document and in the export.` : "") : "",
    `## Against your own record\n` + (vs.has_own_data
      ? bullets([
          `Your connected history covers ${strs(vs.own_platforms).join(", ") || "—"}${num(vs.own_monthly_spend) != null ? `, averaging ${cash(vs.own_monthly_spend, cur)} a month (measured)` : ""}.`,
          strs(vs.competitor_only_platforms).length ? `Competitors were observed on ${strs(vs.competitor_only_platforms).join(", ")}, where you have no recorded spend.` : "Every platform competitors were observed on is one you have already bought.",
          strs(vs.own_only_platforms).length ? `You have spend on ${strs(vs.own_only_platforms).join(", ")}, where no competitor ad was observed (those platforms have no public ad library, so this is not evidence of absence).` : "",
          ...mWhite,
        ].filter(Boolean))
      : "No ad account history is stored for this brand, so competitor costs could not be anchored on your own measured CPM / CPC — category assumptions were used and are labelled assumed."),
    `## Competitor by competitor\n` + competitors.map((r) => `### ${r.name}\n${bullets(r.takeaways)}${r.site.offers.length ? `\n- On its site: “${r.site.offers[0]}”` : ""}${r.platforms_tagged.length ? `\n- Site tags: ${r.platforms_tagged.join(", ")} (capability, not proof of spend)` : ""}`).join("\n\n"),
    `## Learnings\n${bullets(output.learnings)}`,
    `## Method and caveats\n${bullets(assumptions)}`,
  ].filter(Boolean).join("\n\n");

  return { output, markdown: md, mode };
}
