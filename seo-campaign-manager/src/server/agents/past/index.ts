import type { AgentCtx, AgentResult } from "../types";
import { STYLE, briefBlock, bullets, clip, mdTable } from "../shared";
import { tx } from "../../db";
import { gateKeywords } from "../../relevance";
import { algoUpdates, exportFirstParty, firstPartyMeta } from "./data";
import { RULES, words, dec, factsOf, groundedText, int, isRec, keepGrounded, num, pc, rec, recs, secs, spc, str, strs, type Rec } from "./util";

/**
 * Agent 2 — Past organic performance. SQL aggregates the stored Search Console and GA4 rows, pandas
 * (python/scm/past) computes every table, and the model only writes the reading of those tables — every sentence it
 * writes is checked against the computed figures before it is kept.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  ctx.log("Reading what is stored from Search Console and GA4 for this brand");
  const meta = await firstPartyMeta(ctx);
  ctx.log(meta.gsc.rows ? `Search Console: ${int(meta.gsc.rows)} rows, ${meta.gsc.from} → ${meta.gsc.to}` : "Search Console: no rows stored");
  ctx.log(meta.ga4.rows ? `GA4 organic: ${int(meta.ga4.rows)} rows, ${meta.ga4.from} → ${meta.ga4.to}` : "GA4: no Organic Search rows stored");
  ctx.log(meta.paths.rows ? `Page-to-page rows: ${int(meta.paths.rows)} (${meta.paths.sources.join(", ")})` : "Page-to-page rows: none stored");
  if (c.is_demo) ctx.log("Demo brand: the rows are synthetic history derived from the demo world; every calculation below runs for real");

  const { paths, notes } = await exportFirstParty(ctx, meta, "past");
  const updates = await algoUpdates(ctx);
  ctx.log("Computing the assessment in pandas (traffic, clusters, keywords, pages, flows, sessions, CTR curve)");
  // The relevance gate reads the brand's top queries before anything is clustered: a query with no direct link to the
  // brand's category or product lines is kept out of every cluster, keyword table and recommendation (traffic totals are untouched).
  if (meta.gsc.rows) {
    const top = await tx([ctx.tenantId], (q) => q.q<{ k: string; w: number }>(
      `select query k, sum(impressions)::float8 w from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' group by 1 order by sum(clicks) desc, 2 desc limit 2000`, [ctx.tenantId]));
    await gateKeywords(ctx, top.map((x) => x.k), { weight: new Map(top.map((x) => [x.k.trim().toLowerCase(), x.w])), what: "Search Console queries" });
  }
  const out = await ctx.py<Rec>("past_analyze", { paths, brand_terms: c.brand_terms, is_demo: c.is_demo, depth: c.depth, updates }, 280_000);
  const cov = rec(out.coverage);
  if (num(out.off_topic_queries)) (cov.gaps = strs(cov.gaps, 20, 400)).push(`${int(num(out.off_topic_queries))} Search Console queries with no direct link to ${c.brand}'s category or product lines are left out of the clusters, keyword tables and recommendations. Traffic totals still count them.`);
  out.coverage = { sources: strs(cov.sources, 20), gaps: [...strs(cov.gaps, 30), ...notes] };
  out.is_demo_data = c.is_demo;

  if (!out.has_data) {
    const md = [
      `# Past organic performance — ${c.brand}`,
      `**No Search Console or GA4 data is stored for this brand, so there is no past assessment.** Nothing in this section is estimated or filled in.`,
      `## What is missing\n${bullets(strs(rec(out.coverage).gaps, 10))}`,
      `## What this means for the rest of the plan`,
      bullets([
        "The objective agent has no baseline: it can restate the targets in the brief but cannot say whether they are achievable.",
        "Share of voice is computed without the brand's own position → CTR curve (a planning curve is used instead and labelled as assumed).",
        "The keyword analyser cannot class owned keywords as winning, lost or retained, and the SEO to Sales table is empty.",
      ]),
      `## What to do\nOpen **Connect accounts**, connect Google Search Console and GA4 for ${c.brand_url || "the brand site"} (through windsor.ai or a direct Google login), pull the data and run this agent again. Search Console keeps 16 months of history, so nothing is lost by connecting today.`,
    ].join("\n\n");
    return { output: out, markdown: md, mode: "rules" };
  }

  // ───────────── tables (one source of numbers for the prompt and the document) ─────────────
  const t = rec(out.totals), win = rec(out.window), base = rec(out.baseline), yoy = rec(out.yoy), pop = rec(out.pop), bs = rec(out.brand_split);
  const kw = rec(out.keywords), pg = rec(out.pages), fl = rec(out.flows), se = rec(out.sessions), src = rec(out.sources);
  const clusters = recs(out.clusters), monthly = recs(out.monthly), landing = recs(out.landing), fav = recs(out.favourites), curve = recs(out.ctr_curve), overlay = recs(out.update_overlay);
  const chg = (v: unknown) => spc(rec(v).change);
  const tTotals = mdTable(["Clicks", "Impressions", "CTR", "Avg position", "Sessions", "Engaged", "Engagement rate", "Avg engaged time", "Key events", "Conversion rate"],
    [[int(t.clicks), int(t.impressions), pc(t.ctr, 2), dec(t.position), int(t.sessions), int(t.engaged_sessions), pc(t.engagement_rate), secs(t.avg_engagement_s), int(t.key_events), pc(t.cvr, 2)]]);
  const mrow = (m: Rec) => [str(m.month) + (m.partial ? "*" : ""), int(m.clicks), int(m.impressions), pc(m.ctr, 2), dec(m.position), int(m.non_brand_clicks), int(m.sessions), int(m.key_events)];
  const mHead = ["Month", "Clicks", "Impressions", "CTR", "Position", "Non-brand clicks", "Sessions", "Key events"];
  const tMonthlyAll = mdTable(mHead, monthly.map(mrow));
  const tMonthly = mdTable(["Month", "Clicks", "CTR", "Position", "Non-brand clicks", "Sessions", "Key events"], monthly.slice(-4).map((m) => [str(m.month) + (m.partial ? "*" : ""), int(m.clicks), pc(m.ctr, 2), dec(m.position), int(m.non_brand_clicks), int(m.sessions), int(m.key_events)]));
  const tCompare = mdTable(["Comparison", "Clicks", "Impressions", "Sessions", "Key events"], [
    ...(yoy.available ? [[`Year on year (${strs(yoy.months).join(", ")} vs a year earlier)`, chg(yoy.clicks), chg(yoy.impressions), chg(yoy.sessions), chg(yoy.key_events)]] : []),
    ...(pop.available ? [[`Latest 90 days vs the 90 before`, chg(pop.clicks), chg(pop.impressions), chg(pop.sessions), chg(pop.key_events)]] : []),
  ]);
  const crow = (r: Rec) => [str(r.cluster), str(r.intent), int(r.clicks), int(r.impressions), pc(r.ctr, 2), dec(r.position), spc(r.trend_pct), int(r.sessions), pc(r.cvr, 2)];
  const cHead = ["Cluster", "Intent", "Clicks", "Impressions", "CTR", "Position", "90-day trend", "Sessions", "Conv. rate"];
  const tClusters = mdTable(cHead, clusters.slice(0, 25).map(crow));
  const tTop = mdTable(["Keyword", "Cluster", "Clicks", "Impressions", "CTR", "Position", "Page"], recs(kw.top).slice(0, 15).map((r) => [str(r.keyword), str(r.cluster), int(r.clicks), int(r.impressions), pc(r.ctr, 2), dec(r.position), str(r.page)]));
  const tLow = mdTable(["Keyword", "Position", "Impressions", "CTR", "Expected CTR", "Clicks left"], recs(kw.low_ctr).slice(0, 10).map((r) => [str(r.keyword), dec(r.position), int(r.impressions), pc(r.ctr, 2), pc(r.expected_ctr, 2), int(r.missed_clicks)]));
  const tStrike = mdTable(["Keyword", "Position (90d)", "Impressions (90d)", "Clicks (90d)", "Potential clicks", "Page"],
    recs(kw.striking).slice(0, 12).map((r) => [str(r.keyword), dec(r.position_90d), int(r.impressions_90d), int(r.clicks_90d), int(r.potential_clicks_90d), str(r.page)]));
  const mv = (r: Rec) => [str(r.keyword), int(r.clicks_prev_90d), int(r.clicks_90d), int(r.delta), `${dec(r.position_prev_90d)} → ${dec(r.position_90d)}`];
  const tGained = mdTable(["Keyword", "Clicks before", "Clicks now", "Change", "Position"], recs(kw.gained).slice(0, 8).map(mv));
  const tLost = mdTable(["Keyword", "Clicks before", "Clicks now", "Change", "Position"], recs(kw.lost).slice(0, 8).map(mv));
  const tPages = mdTable(["Page", "Cluster", "Clicks", "Impressions", "CTR", "Position", "Queries"], recs(pg.top).slice(0, 10).map((r) => [str(r.page), str(r.cluster), int(r.clicks), int(r.impressions), pc(r.ctr, 2), dec(r.position), int(r.queries)]));
  const tDecay = mdTable(["Page", "Best 3 months", "Last 3 months", "Change", "Site over same windows"], recs(pg.decayed).slice(0, 8).map((r) => [str(r.page), int(r.clicks_peak_3m), int(r.clicks_last_3m), spc(r.change), spc(r.site_change_same_windows)]));
  const tZero = mdTable(["Page", "Impressions (90d)", "Position", "Main query"], recs(pg.zero_click).slice(0, 8).map((r) => [str(r.page), int(r.impressions_90d), dec(r.position), str(r.top_query)]));
  const tCann = mdTable(["Query", "Impressions (90d)", "Competing pages"], recs(pg.cannibal).slice(0, 8).map((r) => [str(r.query), int(r.impressions_90d), recs(r.pages).map((p) => `${str(p.page)} (pos ${dec(p.position)})`).join("; ")]));
  const tLanding = mdTable(["Landing page", "Cluster", "Intent", "Sessions", "Engagement rate", "Avg engaged time", "Key events", "Conv. rate"],
    landing.slice(0, 12).map((r) => [str(r.page), str(r.cluster), str(r.intent), int(r.sessions), pc(r.engagement_rate), secs(r.avg_engagement_s), int(r.key_events), pc(r.cvr, 2)]));
  const tFav = mdTable(["Page", "Engaged time per view", "Views", "Views per user", "Why"], fav.slice(0, 6).map((r) => [str(r.page), secs(r.avg_engagement_s), int(r.views), dec(r.views_per_user, 2), str(r.why, 220)]));
  const pth = (r: Rec) => (Array.isArray(r.path) ? (r.path as unknown[]).map((x) => String(x)).join(" → ") : "");
  const tUseful = mdTable(["Path", "Sessions", "Converting sessions", "Conv. rate"], recs(fl.useful).slice(0, 8).map((r) => [pth(r), int(r.sessions), int(r.conversions), pc(r.cvr, 1)]));
  const tNot = mdTable(["Path", "Type", "Sessions", "Share leaving here"], recs(fl.not_useful).slice(0, 8).map((r) => [pth(r), str(r.kind).replace("_", " "), int(r.sessions), pc(r.exit_rate, 0)]));
  const tDevice = mdTable(["Device", "Share", "Sessions", "Engagement rate", "Pages / session", "Key events", "Conv. rate"],
    recs(se.by_device).map((r) => [str(r.device), pc(r.share, 0), int(r.sessions), pc(r.engagement_rate), dec(r.pages_per_session, 2), int(r.key_events), pc(r.cvr, 2)]));
  const tCity = mdTable(["City", "Share", "Sessions", "Key events", "Conv. rate"], recs(se.by_city).slice(0, 8).map((r) => [str(r.city), pc(r.share, 0), int(r.sessions), int(r.key_events), pc(r.cvr, 2)]));
  const tDow = mdTable(["Day", "Avg sessions", "Conv. rate"], recs(se.by_dow).map((r) => [str(r.day), dec(r.avg_sessions, 0), pc(r.cvr, 2)]));
  const tCurve = mdTable(["Position", "CTR (measured)", "Impressions"], curve.slice(0, 12).map((r) => [int(r.position), pc(r.ctr, 2), int(r.impressions)]));
  const tOverlay = mdTable(["Update", "Date", "Avg daily clicks before", "After", "Change"], overlay.slice(0, 8).map((r) => [`${str(r.engine)} — ${str(r.title, 70)}`, str(r.date), dec(r.clicks_before, 0), dec(r.clicks_after, 0), spc(r.change_pct)]));
  const nvr = rec(se.new_vs_returning);
  const codeLearn = strs(out.learnings, 12, 900), codeCont = strs(out.continue, 10, 900), codeDrop = strs(out.drop, 10, 900), codeMeaning = strs(fl.meaning, 8, 1200);
  const flowLabel = src.paths === "bigquery" ? "exact paths from the GA4 BigQuery export" : src.paths === "reconstructed" ? "RECONSTRUCTED from landing-page and next-page aggregates (an approximation)" : "not available";

  const prompt = [
    `BRIEF\n${clip(briefBlock(c), 3500)}`,
    `WINDOW: ${str(win.from)} to ${str(win.to)} (${int(win.days)} days, ${int(win.complete_months)} complete months). Sources: Search Console ${src.gsc ? "yes" : "NOT CONNECTED"}, GA4 ${src.ga4 ? "yes" : "NOT CONNECTED"}, page-to-page flow: ${flowLabel}.`,
    `TOTALS\n${tTotals}`,
    `BASELINE (average of the last complete months ${strs(base.months).join(", ")}): clicks ${int(base.clicks)}, non-brand clicks ${int(base.non_brand_clicks)}, sessions ${int(base.sessions)}, key events ${int(base.key_events)}, conversion rate ${pc(base.cvr, 2)}`,
    `MONTHLY (* = partial month)\n${tMonthlyAll}`,
    tCompare && `COMPARISONS\n${tCompare}`,
    `BRAND SPLIT: brand clicks ${int(bs.brand_clicks)}, non-brand clicks ${int(bs.non_brand_clicks)}, brand share ${pc(bs.brand_share, 0)}; clicks with the query hidden by Search Console: ${int(bs.hidden_query_clicks)} (share ${pc(out.anonymised_share)})`,
    tClusters && `CLUSTERS\n${tClusters}`,
    tTop && `TOP KEYWORDS\n${tTop}`,
    tLow && `HIGH IMPRESSIONS, LOW CTR\n${tLow}`,
    tStrike && `STRIKING DISTANCE (positions 4-20)\n${tStrike}`,
    tGained && `GAINED (latest 90 days vs the 90 before)\n${tGained}`,
    tLost && `LOST\n${tLost}`,
    tPages && `TOP PAGES\n${tPages}`,
    tDecay && `DECAYED PAGES\n${tDecay}`,
    tZero && `PAGES WITH IMPRESSIONS AND NO CLICKS\n${tZero}`,
    tCann && `PAGES COMPETING FOR THE SAME QUERY\n${tCann}`,
    tLanding && `ORGANIC LANDING PAGES (GA4)\n${tLanding}`,
    tFav && `FAVOURITE SPOTS\n${tFav}`,
    tUseful && `USEFUL FLOWS (end in a key event)\n${tUseful}`,
    tNot && `NOT-SO-USEFUL FLOWS\n${tNot}`,
    codeMeaning.length ? `FLOW FACTS (computed)\n${bullets(codeMeaning)}` : "",
    tDevice && `DEVICES\n${tDevice}`,
    tCity && `CITIES\n${tCity}`,
    tDow && `DAY OF WEEK\n${tDow}`,
    nvr.new_share != null ? `NEW USERS: ${pc(nvr.new_share, 0)} of users` : "",
    tCurve && `THE BRAND'S OWN POSITION → CTR CURVE (measured)\n${tCurve}`,
    tOverlay && `ALGORITHM UPDATES INSIDE THE WINDOW (coincidence in time, not proof)\n${tOverlay}`,
    codeLearn.length ? `COMPUTED OBSERVATIONS\n${bullets([...codeLearn, ...codeCont, ...codeDrop])}` : "",
    `Return JSON with exactly these keys:
{"summary": "150-200 words: what the past organic performance says and what the new campaign must build on",
 "traffic_reading": "70-110 words on the traffic trend, brand vs non-brand and seasonality",
 "cluster_notes": [{"cluster": "exact name", "note": "one sentence: why this cluster behaves as it does and what to do with it"}],
 "flow_meaning": ["4-6 points: for a major flow, why the audience moves that way (intent of the landing query, what the page offers next) and what the visitor wanted and did not find"],
 "learnings": ["5-8 learnings, each with its figure"],
 "continue": ["3-6 things to continue, each with a strong reason from the tables"],
 "drop": ["3-6 things to drop or stop, each with a strong reason from the tables"]}`,
  ].filter(Boolean).join("\n\n");

  ctx.log("Asking the model to read the computed tables (aggregates only — it writes meaning and reasons, never a number)");
  const res = await ctx.llm({ json: true, system: `${STYLE}\nYou are writing the past organic assessment that an SEO campaign will be built on. All arithmetic is already done in code; your job is judgement and clear writing.\n${RULES}`, prompt });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let summary = "", reading = "";
  let learnings = codeLearn, cont = codeCont, drop = codeDrop, meaning = codeMeaning;
  if (j) {
    summary = groundedText(ctx, typeof j.summary === "string" ? str(j.summary, 2600) : "", facts, "the summary");
    if (words(summary) < 40) summary = "";
    reading = groundedText(ctx, typeof j.traffic_reading === "string" ? str(j.traffic_reading, 1600) : "", facts, "the traffic paragraph");
    if (words(reading) < 20) reading = "";
    const l = keepGrounded(ctx, strs(j.learnings, 10), facts, "learnings");
    const co = keepGrounded(ctx, strs(j.continue, 8), facts, "'continue' points");
    const dr = keepGrounded(ctx, strs(j.drop, 8), facts, "'drop' points");
    const fm = keepGrounded(ctx, strs(j.flow_meaning, 8, 900), facts, "flow readings");
    if (l.length >= 3) learnings = l;
    if (co.length >= 2) cont = co;
    if (dr.length >= 2) drop = dr;
    if (fm.length >= 2) meaning = fm;
    const known = new Map(clusters.map((r) => [str(r.cluster).toLowerCase(), r]));
    for (const n of recs(j.cluster_notes)) {
      const r = known.get(str(n.cluster).toLowerCase());
      const note = str(n.note, 400);
      if (r && note && keepGrounded(ctx, [note], facts, "cluster notes").length) r.note = note;
    }
    if (summary || l.length >= 3) mode = "llm";
  }

  const topC = clusters.filter((r) => str(r.cluster) !== "brand")[0];
  if (!summary) {
    summary = [
      `Between ${str(win.from)} and ${str(win.to)} ${c.brand} earned ${src.gsc ? `${int(t.clicks)} organic clicks from ${int(t.impressions)} impressions (CTR ${pc(t.ctr, 2)}, average position ${dec(t.position)})` : "an unknown number of organic clicks (Search Console is not connected)"}`
        + `${src.ga4 ? `, and GA4 recorded ${int(t.sessions)} organic sessions, ${int(t.key_events)} key events and a conversion rate of ${pc(t.cvr, 2)}` : "; GA4 is not connected, so sessions and conversions are not available"}.`,
      src.gsc ? `Brand queries account for ${pc(bs.brand_share, 0)} of the clicks whose query is known (${int(bs.brand_clicks)} brand against ${int(bs.non_brand_clicks)} non-brand).` : "",
      pop.available ? `Over the latest 90 days clicks moved ${chg(pop.clicks)} and sessions ${chg(pop.sessions)} against the 90 days before.` : "",
      yoy.available ? `Year on year, clicks moved ${chg(yoy.clicks)}.` : "",
      topC ? `The largest non-brand cluster is “${str(topC.cluster)}” with ${int(topC.clicks)} clicks at position ${dec(topC.position)} (${spc(topC.trend_pct)} in 90 days).` : "",
      num(rec(kw.counts).striking) ? `${int(rec(kw.counts).striking)} keywords sit in striking distance (positions 4-20) and ${int(rec(kw.counts).low_ctr)} page-one keywords under-earn on CTR — these are the quickest gains for the new campaign.` : "",
      num(rec(pg.counts).decayed) || num(rec(pg.counts).cannibal) ? `${int(rec(pg.counts).decayed)} pages have decayed and ${int(rec(pg.counts).cannibal)} queries are split across competing pages.` : "",
      `The monthly baseline the campaign starts from is ${int(base.clicks)} clicks, ${int(base.non_brand_clicks)} non-brand clicks, ${int(base.sessions)} sessions and ${int(base.key_events)} key events.`,
    ].filter(Boolean).join(" ");
  }
  if (!reading) {
    const full = monthly.filter((m) => !m.partial && num(m.clicks) != null);
    const hi = [...full].sort((a, b) => num(b.clicks)! - num(a.clicks)!)[0], lo = [...full].sort((a, b) => num(a.clicks)! - num(b.clicks)!)[0];
    reading = [
      hi && lo ? `Across the ${full.length} complete months, clicks ranged from ${int(lo.clicks)} in ${str(lo.month)} to ${int(hi.clicks)} in ${str(hi.month)}.` : "",
      yoy.available ? `Against the same months a year earlier, clicks are ${chg(yoy.clicks)}, impressions ${chg(yoy.impressions)}, sessions ${chg(yoy.sessions)} and key events ${chg(yoy.key_events)}.` : str(yoy.reason),
      pop.available ? `The latest 90 days against the 90 before: clicks ${chg(pop.clicks)}, impressions ${chg(pop.impressions)}, average position ${dec(rec(pop.position).prev)} → ${dec(rec(pop.position).now)}.` : "",
      out.anonymised_share != null ? `Search Console hides the query for ${pc(out.anonymised_share)} of clicks, so query-level tables add up to less than the page-level total.` : str(out.anonymised_note),
    ].filter(Boolean).join(" ");
  }
  fl.meaning = meaning;
  out.flows = fl;
  out.learnings = learnings;
  out.continue = cont;
  out.drop = drop;
  out.computed = { learnings: codeLearn, continue: codeCont, drop: codeDrop, flow_meaning: codeMeaning };
  out.summary = summary;
  out.traffic_reading = reading;
  out.narrative_mode = mode;

  const gaps = strs(rec(out.coverage).gaps, 12, 400);
  const final = recs(out.final_table);
  const md = [
    `# Past organic performance — ${c.brand}`,
    `_${str(win.from)} to ${str(win.to)} · Search Console ${src.gsc ? "connected" : "not connected"} · GA4 ${src.ga4 ? "connected" : "not connected"} · audience flow ${flowLabel}${out.is_demo_data ? " · synthetic demo history" : ""}. Every figure is computed in pandas from the stored rows; a ratio with a zero denominator is shown as —._`,
    `## Summary\n${summary}`,
    `## Traffic\n${mdTable(["Clicks", "Impressions", "CTR", "Avg position", "Sessions", "Engagement rate", "Key events", "Conversion rate"], [[int(t.clicks), int(t.impressions), pc(t.ctr, 2), dec(t.position), int(t.sessions), pc(t.engagement_rate), int(t.key_events), pc(t.cvr, 2)]])}\n${reading}\n\n${tMonthly}${monthly.some((m) => m.partial) ? "\n_* partial month._" : ""}${tCompare ? `\n\n${tCompare}` : ""}`,
    tClusters ? `## Clusters that attract traffic\n${mdTable(["Cluster", "Intent", "Clicks", "Position", "90-day trend", "Conv. rate"], clusters.slice(0, 7).map((r) => [str(r.cluster), str(r.intent), int(r.clicks), dec(r.position), spc(r.trend_pct), pc(r.cvr, 2)]))}\n${bullets(clusters.filter((r) => r.note).slice(0, 4).map((r) => `**${str(r.cluster)}** — ${str(r.note)}`))}` : "",
    src.gsc ? `## Keywords\n**Top by clicks**\n\n${mdTable(["Keyword", "Clicks", "CTR", "Position"], recs(kw.top).slice(0, 5).map((r) => [str(r.keyword), int(r.clicks), pc(r.ctr, 2), dec(r.position)]))}`
      + (tLow ? `\n**High impressions, low CTR**\n\n${mdTable(["Keyword", "Position", "CTR", "Expected", "Clicks left"], recs(kw.low_ctr).slice(0, 4).map((r) => [str(r.keyword), dec(r.position), pc(r.ctr, 2), pc(r.expected_ctr, 2), int(r.missed_clicks)]))}` : "\nNo page-one keyword falls under 60% of the brand's own CTR curve.\n")
      + (tStrike ? `\n**Striking distance** — ${int(rec(kw.counts).striking)} keywords in positions 4-20\n\n${mdTable(["Keyword", "Position", "Impressions (90d)", "Potential clicks"], recs(kw.striking).slice(0, 4).map((r) => [str(r.keyword), dec(r.position_90d), int(r.impressions_90d), int(r.potential_clicks_90d)]))}_Potential is an estimate priced at position ${int(kw.potential_position)} on the brand's own CTR curve._` : "")
      + `\n\n**Gained:** ${recs(kw.gained).slice(0, 4).map((r) => `${str(r.keyword)} (${int(r.clicks_prev_90d)} → ${int(r.clicks_90d)})`).join("; ") || "none"}. **Lost:** ${recs(kw.lost).slice(0, 4).map((r) => `${str(r.keyword)} (${int(r.clicks_prev_90d)} → ${int(r.clicks_90d)})`).join("; ") || "none"}.` : "",
    src.gsc ? `## Pages\n${mdTable(["Page", "Clicks", "CTR", "Position"], recs(pg.top).slice(0, 5).map((r) => [str(r.page), int(r.clicks), pc(r.ctr, 2), dec(r.position)]))}`
      + `\n**Decayed:** ${recs(pg.decayed).slice(0, 3).map((r) => `${str(r.page)} (${int(r.clicks_peak_3m)} → ${int(r.clicks_last_3m)} clicks per 3 months)`).join("; ") || "none found"}.`
      + `\n\n**Impressions but no clicks:** ${recs(pg.zero_click).slice(0, 3).map((r) => `${str(r.page)} (${int(r.impressions_90d)} impressions)`).join("; ") || "none"}.`
      + `\n\n**Competing for the same query:** ${recs(pg.cannibal).slice(0, 3).map((r) => `“${str(r.query)}” — ${recs(r.pages).map((p) => str(p.page)).join(" vs ")}`).join("; ") || "none"}.` : "",
    src.ga4 ? `## Audience flow into the site\n${mdTable(["Landing page", "Cluster", "Sessions", "Engaged time", "Conv. rate"], landing.slice(0, 6).map((r) => [str(r.page), str(r.cluster), int(r.sessions), secs(r.avg_engagement_s), pc(r.cvr, 2)]))}` : "",
    fav.length ? `## Favourite spots\n${bullets(fav.slice(0, 2).map((r) => `**${str(r.page)}** — ${str(r.why, 240)}.`))}` : "",
    src.ga4 ? `## Useful and not-so-useful flows\n_Flow data: ${flowLabel}; the first two moves after a landing page are exact for that page, a third is joined at page level._\n\n${tUseful ? `**Useful**\n\n${mdTable(["Path", "Sessions", "Conv. rate"], recs(fl.useful).slice(0, 4).map((r) => [pth(r), int(r.sessions), pc(r.cvr, 1)]))}` : "No path ending in a key event is recorded."}`
      + (tNot ? `\n**Not so useful**\n\n${mdTable(["Path", "Type", "Sessions"], recs(fl.not_useful).slice(0, 4).map((r) => [pth(r), str(r.kind).replace("_", " "), int(r.sessions)]))}` : "")
      + `\n**What the movement means**\n\n${bullets(meaning.slice(0, 2))}` : "",
    src.ga4 ? `## Sessions from organic traffic\n${tDevice}${nvr.new_share != null ? `\nNew users are ${pc(nvr.new_share, 0)} of users; pages per session ${dec(se.pages_per_session, 2)}.` : ""}`
      + (recs(se.by_city).length ? ` Leading cities: ${recs(se.by_city).slice(0, 4).map((r) => `${str(r.city)} (${int(r.sessions)} sessions, ${pc(r.cvr, 2)})`).join(", ")}.` : "")
      + (recs(se.by_dow).length ? ` Best day by conversion rate: ${str([...recs(se.by_dow)].sort((a, b) => (num(b.cvr) ?? -1) - (num(a.cvr) ?? -1))[0]?.day)}.` : "") : "",
    curve.length ? `## The brand's own position → CTR curve\nMeasured on ${str(rec(out.ctr_curve_meta).built_on)} (${int(rec(out.ctr_curve_meta).impressions)} impressions). Other agents use this curve for share of voice instead of an industry curve.\n\n${mdTable(["Position", ...curve.slice(0, 8).map((r) => int(r.position))], [["CTR", ...curve.slice(0, 8).map((r) => pc(r.ctr, 1))]])}` : "",
    tOverlay ? `## Algorithm updates inside the window\n${mdTable(["Update", "Date", "Change in daily clicks"], overlay.slice(0, 4).map((r) => [`${str(r.engine)} — ${str(r.title, 60)}`, str(r.date), spc(r.change_pct)]))}_A coincidence in time, not proof of cause._` : "",
    `## Learnings\n${bullets(learnings.slice(0, 4)) || "Not enough data for a learning."}`,
    `## Continue\n${bullets(cont.slice(0, 3)) || "Nothing clears the bar for a clear ‘continue’ on the stored data."}`,
    `## Drop\n${bullets(drop.slice(0, 3)) || "Nothing to drop on the stored data."}`,
    `## Final table\n${int(final.length)} rows of cluster – keyword – landing page – clicks, impressions, CTR, position – sessions, engagement time – key events – conversion rate are in the visual summary and the export. ${str(out.final_table_note, 400)}`,
    gaps.length ? `## What could not be read\n${bullets(gaps.slice(0, 4))}` : "",
  ].filter(Boolean).join("\n\n");

  return { output: out, markdown: md, mode };
}
