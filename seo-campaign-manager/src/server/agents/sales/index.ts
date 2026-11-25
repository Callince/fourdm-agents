import type { AgentCtx, AgentResult } from "../types";
import { STYLE, briefBlock, bullets, clip, mdTable, money } from "../shared";
import { exportFirstParty, firstPartyMeta } from "../past/data";
import { RULES, dec, factsOf, groundedText, int, isRec, keepGrounded, num, pc, rec, recs, str, strs, words, type Rec } from "../past/util";

/**
 * Agent 11 — SEO to Sales. Query cluster → landing page → on-site path → key event → lead / sale, computed in pandas
 * (python/scm/sales). Revenue comes from GA4 when it records it, else from the brief's business values (labelled
 * `assumed`). The optional sales sheet is only joined to landing pages — there is no lead classifier in this app.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.business_value?.currency || "INR";
  const cash = (v: unknown) => money(num(v), cur);
  ctx.log("Reading stored GA4 organic sessions, key events and Search Console query → page rows");
  const meta = await firstPartyMeta(ctx);
  ctx.log(`GA4 organic rows: ${int(meta.ga4.rows)} · Search Console rows: ${int(meta.gsc.rows)} · page-to-page rows: ${int(meta.paths.rows)}${ctx.salesSheet ? ` · sales sheet: ${ctx.salesSheet.filename}` : " · no sales sheet uploaded"}`);
  const { paths, notes } = await exportFirstParty(ctx, meta, "sales");

  // the same cluster names as the past assessment: its clusters seed the grouping
  const seeds: Record<string, string[]> = {};
  for (const cl of recs(ctx.prior.past?.output?.clusters)) {
    const name = str(cl.cluster), qs = strs(cl.top_queries, 8, 120);
    if (name && qs.length && !["brand", "other", "long tail (not clustered)"].includes(name)) seeds[name] = qs;
  }
  if (!ctx.prior.past) ctx.log("The past assessment is not available — clusters are grouped afresh here and may be named differently");

  const out = await ctx.py<Rec>("sales_analyze", { paths, brand_terms: c.brand_terms, is_demo: c.is_demo, seeds, business_value: c.business_value ?? {}, sales_sheet: ctx.salesSheet }, 240_000);
  const cov = rec(out.coverage);
  const gaps = [...strs(cov.gaps, 20), ...notes];
  if (!ctx.salesSheet) gaps.push("No sales / enquiry sheet was uploaded — sales and revenue cannot be observed, only assumed from the brief's values.");
  if (!ctx.prior.past) gaps.push("The past assessment did not run — cluster names here are not tied to it.");
  out.coverage = { sources: strs(cov.sources, 12), gaps };
  out.is_demo_data = c.is_demo;

  const table = recs(out.table), byCluster = recs(out.by_cluster), byIntent = recs(out.by_intent), byDevice = recs(out.by_device), byLoc = recs(out.by_location);
  const quad = rec(out.quadrants), hi = recs(quad.high_traffic_low_cvr), lo = recs(quad.low_traffic_high_cvr), t = rec(out.totals), sheet = isRec(out.sheet) ? out.sheet : null;
  const limits = strs(out.limits, 14, 600), assisted = rec(out.assisted);
  const basis = str(out.value_basis) || "none";

  // tie to the objective and the keyword plan when they exist (absence is fine)
  const primary = rec(ctx.prior.objective?.output?.primary);
  const planned = new Set(recs(ctx.prior.keywords?.output?.clusters).map((k) => str(k.cluster).toLowerCase()).filter(Boolean));
  for (const r of byCluster) r.in_keyword_plan = planned.size ? planned.has(str(r.cluster).toLowerCase()) : null;

  if (!table.length) {
    const md = [
      `# SEO to Sales — ${c.brand}`,
      `**The SEO to Conversion table is empty: no GA4 Organic Search sessions are stored for this brand.** Nothing here is estimated or filled in.`,
      `## What is missing\n${bullets(gaps)}`,
      sheet ? `## The sales sheet\n${str(sheet.filename)} was read (${int(sheet.rows)} rows; columns used: ${Object.entries(rec(sheet.columns_used)).map(([k, v]) => `${k} = “${String(v)}”`).join(", ") || "none recognised"}), but with no GA4 landing pages there is nothing to join it to.\n${bullets(strs(sheet.notes, 6))}` : "",
      `## What this agent will do once the data is there`,
      bullets([
        "Join each query cluster to its landing pages, the path visitors take on site, the key event and the lead or sale.",
        "Report conversion rate, leads, sales and revenue per cluster, landing page, intent, device and location.",
        "Separate high-traffic / low-conversion pages from low-traffic / high-conversion pages, and give the reason from the flow.",
      ]),
      `## Limits that will apply\n${bullets(limits.slice(0, 3))}`,
      `## What to do\nConnect GA4 (and Search Console) in **Connect accounts**, make sure the enquiry or purchase is marked as a key event, pull the data and run this agent again.`,
    ].filter(Boolean).join("\n\n");
    return { output: out, markdown: md, mode: "rules" };
  }

  const vHead = basis === "none" ? [] : ["Sales", "Revenue", "Value / session"];
  const vCells = (r: Rec) => (basis === "none" ? [] : [dec(r.sales, 1), cash(r.revenue), cash(r.value_per_session)]);
  const tCluster = mdTable(["Cluster", "Pages", "Clicks", "Sessions", "Key events", "Conv. rate", "Leads", ...vHead], byCluster.slice(0, 14).map((r) => [str(r.cluster), int(r.pages), int(r.clicks), int(r.sessions), int(r.key_events), pc(r.cvr, 2), int(r.leads), ...vCells(r)]));
  const tPages = mdTable(["Landing page", "Cluster", "Keyword group", "Clicks", "Sessions", "Engaged", "Key events", "Conv. rate", "Leads", ...vHead],
    table.slice(0, 20).map((r) => [str(r.landing_page), str(r.cluster), strs(r.keyword_group, 2, 60).join(", "), int(r.clicks), int(r.sessions), int(r.engaged_sessions), int(r.key_events), pc(r.cvr, 2), int(r.leads), ...vCells(r)]));
  const tIntent = mdTable(["Intent", "Sessions", "Key events", "Conv. rate", "Share of sessions", "Share of key events"], byIntent.map((r) => [str(r.intent), int(r.sessions), int(r.key_events), pc(r.cvr, 2), pc(r.share_of_sessions, 0), pc(r.share_of_key_events, 0)]));
  const tDevice = mdTable(["Device", "Sessions", "Key events", "Conv. rate", "Share of sessions", "Share of key events"], byDevice.map((r) => [str(r.device), int(r.sessions), int(r.key_events), pc(r.cvr, 2), pc(r.share_of_sessions, 0), pc(r.share_of_key_events, 0)]));
  const tLoc = mdTable(["Location", "Sessions", "Key events", "Conv. rate"], byLoc.slice(0, 8).map((r) => [str(r.location), int(r.sessions), int(r.key_events), pc(r.cvr, 2)]));
  const qrow = (r: Rec) => [str(r.landing_page), str(r.cluster), int(r.sessions), int(r.key_events), pc(r.cvr, 2), pc(r.exit_rate, 0)];
  const tHi = mdTable(["Landing page", "Cluster", "Sessions", "Key events", "Conv. rate", "Leave on landing"], hi.slice(0, 8).map(qrow));
  const tLo = mdTable(["Landing page", "Cluster", "Sessions", "Key events", "Conv. rate", "Leave on landing"], lo.slice(0, 8).map(qrow));
  const reasons = table.slice(0, 14).map((r) => `- ${str(r.landing_page)}: ${str(r.reasoning, 600)}`).join("\n");

  const prompt = [
    `BRIEF\n${clip(briefBlock(c), 3000)}`,
    primary.kpi ? `OBJECTIVE (from the objective agent): ${str(primary.kpi)} — baseline ${int(primary.baseline)}, target ${int(primary.target)} ${str(primary.unit)}` : "",
    `TOTALS (organic): sessions ${int(t.sessions)}, key events ${int(t.key_events)}, conversion rate ${pc(t.cvr, 2)}, leads ${int(t.leads)}${basis !== "none" ? `, sales ${dec(t.sales, 1)}, revenue ${cash(t.revenue)}, value per session ${cash(t.value_per_session)}` : ""}`,
    `HOW VALUE IS COMPUTED (${basis}): ${str(out.value_method, 500)} Leads: ${str(out.lead_basis, 200)}.`,
    `BY CLUSTER\n${tCluster}`,
    `BY LANDING PAGE\n${tPages}`,
    `BY INTENT\n${tIntent}`,
    `BY DEVICE\n${tDevice}`,
    tLoc && `BY LOCATION\n${tLoc}`,
    tHi && `HIGH TRAFFIC, LOW CONVERSION\n${tHi}`,
    tLo && `LOW TRAFFIC, HIGH CONVERSION\n${tLo}`,
    `FLOW FACTS PER LANDING PAGE (computed)\n${reasons}`,
    `LIMITS\n${bullets(limits)}`,
    `Return JSON with exactly these keys:
{"summary": "130-180 words: how organic traffic turned into conversions, which clusters sell and which only read, and what that means for where SEO effort goes",
 "reasoning": [{"landing_page": "exact path", "note": "one or two sentences: what the visitor searched, landed on, where they went, where they dropped and what was missing"}],
 "sell": ["2-5 clusters or pages that deserve more SEO effort because they sell — each with its figures"],
 "read_only": ["2-5 clusters or pages that bring traffic which only reads — each with its figures and what to do about it"],
 "recommendations": ["4-6 conversion improvements on organic landing pages, each tied to a figure above"]}`,
  ].filter(Boolean).join("\n\n");

  ctx.log("Asking the model for the reasoning behind the computed table (it writes reasons, never a number)");
  const res = await ctx.llm({ json: true, system: `${STYLE}\nYou are explaining how organic search traffic converts for this brand. All arithmetic is done in code. Never describe lead quality, lead scores or qualified leads — the app does not measure them.\n${RULES}`, prompt });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let summary = "";
  let sell: string[] = [], readOnly: string[] = [], recos: string[] = [];
  if (j) {
    summary = groundedText(ctx, typeof j.summary === "string" ? str(j.summary, 2400) : "", facts, "the summary");
    if (words(summary) < 40) summary = "";
    sell = keepGrounded(ctx, strs(j.sell, 6), facts, "'sells' points");
    readOnly = keepGrounded(ctx, strs(j.read_only, 6), facts, "'only reads' points");
    recos = keepGrounded(ctx, strs(j.recommendations, 8), facts, "recommendations");
    const byPage = new Map(table.map((r) => [str(r.landing_page), r]));
    let notesKept = 0;
    for (const n of recs(j.reasoning)) {
      const r = byPage.get(str(n.landing_page));
      const note = typeof n.note === "string" ? str(n.note, 500) : "";
      if (r && words(note) >= 8 && !/qualif|lead scor|lead quality/i.test(note) && keepGrounded(ctx, [note], facts, "page reasons").length) {
        r.reasoning_computed = r.reasoning;
        r.reasoning = note;
        r.reasoning_basis = "model reading of the computed flow";
        notesKept++;
      }
    }
    if (summary || notesKept || recos.length >= 2) mode = "llm";
  }
  const judged = byCluster.filter((r) => num(r.cvr) != null && (num(r.sessions) ?? 0) >= 50 && r.cluster !== "not mapped to a query cluster");
  const best = [...judged].sort((a, b) => num(b.cvr)! - num(a.cvr)!), worst = [...judged].sort((a, b) => num(a.cvr)! - num(b.cvr)!);
  const cl = (r: Rec) => `“${str(r.cluster)}” — ${int(r.sessions)} sessions, ${int(r.key_events)} key events, conversion rate ${pc(r.cvr, 2)} (${dec(r.cvr_vs_site, 2)}x the site)${basis !== "none" ? `, ${cash(r.value_per_session)} per session` : ""}`;
  if (!summary) {
    summary = [
      `Organic search brought ${int(t.sessions)} sessions and ${int(t.key_events)} key events in the window — a conversion rate of ${pc(t.cvr, 2)}${basis !== "none" ? `, worth ${cash(t.revenue)} (${basis}) or ${cash(t.value_per_session)} per session` : ""}.`,
      out.has_conversions ? "" : "GA4 recorded no key event, so nothing below can be judged on conversions until one is configured.",
      best[0] ? `The cluster that converts best is ${cl(best[0])}.` : "",
      worst[0] && worst[0] !== best[0] ? `The weakest is ${cl(worst[0])}.` : "",
      byIntent.length > 1 ? `By intent, ${byIntent.map((r) => `${str(r.intent)} traffic converts at ${pc(r.cvr, 2)} on ${pc(r.share_of_sessions, 0)} of sessions`).join("; ")}.` : "",
      byDevice.length > 1 ? `By device: ${byDevice.map((r) => `${str(r.device)} ${pc(r.cvr, 2)} (${pc(r.share_of_sessions, 0)} of sessions)`).join(", ")}.` : "",
      `${int(hi.length)} landing pages have high traffic and low conversion; ${int(lo.length)} have low traffic and high conversion.`,
      `SEO effort should follow the clusters that convert, and the high-traffic pages that do not need a conversion fix before they need more traffic.`,
    ].filter(Boolean).join(" ");
  }
  if (!sell.length) sell = best.filter((r) => (num(r.cvr_vs_site) ?? 0) >= 1).slice(0, 4).map((r) => `${cl(r)}.`);
  if (!readOnly.length) readOnly = worst.filter((r) => (num(r.cvr_vs_site) ?? 1) < 0.6).slice(0, 4).map((r) => `${cl(r)}. Its pages need a next step towards enquiry before more traffic is sent to them.`);
  if (!recos.length) recos = recs(out.actions).slice(0, 6).map((a) => `${str(a.title)} — ${str(a.detail, 900).split(/(?<=[.!?])\s/)[0]}`);
  out.summary = summary;
  out.sell = sell;
  out.read_only = readOnly;
  out.recommendations = recos;
  out.narrative_mode = mode;

  const md = [
    `# SEO to Sales — ${c.brand}`,
    `_${str(rec(out.window).from)} to ${str(rec(out.window).to)} · GA4 Organic Search joined to Search Console at landing-page level${out.is_demo_data ? " · synthetic demo history" : ""}. Leads are observed; sales and revenue are **${basis}**. Every figure is computed in pandas._`,
    `## Summary\n${summary}`,
    `## How value is counted\n${str(out.value_method, 500)} Leads are ${str(out.lead_basis, 200)}.`,
    `## By cluster\n${mdTable(["Cluster", "Clicks", "Sessions", "Key events", "Conv. rate", "Leads", ...vHead], byCluster.slice(0, 8).map((r) => [str(r.cluster), int(r.clicks), int(r.sessions), int(r.key_events), pc(r.cvr, 2), int(r.leads), ...vCells(r)]))}`,
    `## SEO to Conversion table (top landing pages)\n${mdTable(["Landing page", "Keyword group", "Clicks", "Sessions", "Key events", "Conv. rate", ...(basis === "none" ? [] : ["Revenue"])],
      table.slice(0, 7).map((r) => [str(r.landing_page), strs(r.keyword_group, 2, 50).join(", "), int(r.clicks), int(r.sessions), int(r.key_events), pc(r.cvr, 2), ...(basis === "none" ? [] : [cash(r.revenue)])]))}_The full table (${int(out.table_rows_total)} landing pages, with engaged sessions, leads, sales, value per session, reasoning and action) is in the visual summary and the export._`,
    `## By intent, device and location\n${tIntent}\n${tDevice}${byLoc.length ? `\nLeading locations: ${byLoc.slice(0, 5).map((r) => `${str(r.location)} (${int(r.sessions)} sessions, ${pc(r.cvr, 2)})`).join(", ")}.` : ""}`,
    `## Traffic that converts and traffic that only reads\n**High traffic, low conversion** — ${str(rec(quad.rules).high_traffic)}; ${str(rec(quad.rules).low_cvr)}.\n\n${tHi ? mdTable(["Landing page", "Sessions", "Conv. rate", "Leave on landing"], hi.slice(0, 5).map((r) => [str(r.landing_page), int(r.sessions), pc(r.cvr, 2), pc(r.exit_rate, 0)])) : "No landing page falls in this quadrant.\n"}`
      + `\n**Low traffic, high conversion** — ${str(rec(quad.rules).low_traffic)}; ${str(rec(quad.rules).high_cvr)}.\n\n${tLo ? mdTable(["Landing page", "Sessions", "Conv. rate"], lo.slice(0, 5).map((r) => [str(r.landing_page), int(r.sessions), pc(r.cvr, 2)])) : "No landing page falls in this quadrant.\n"}`
      + `\n**Assisted conversions:** ${assisted.available ? `${int(assisted.organic_first_touch_closed_elsewhere)} rows in the sales sheet began with organic search and closed through another channel.` : "not measured — it needs user-level touch points (GA4 attribution paths / BigQuery, or a sales sheet with first-touch and last-touch source columns); only key events inside an organic session are counted, which understates organic where another channel closes."}`,
    `## Reasons from the flow\n${bullets(table.slice(0, 3).map((r) => `**${str(r.landing_page)}** — ${str(r.reasoning, 900)}`))}`,
    sell.length ? `## Where SEO effort should go because it sells\n${bullets(sell.slice(0, 4))}` : "",
    readOnly.length ? `## Traffic that only reads\n${bullets(readOnly.slice(0, 4))}` : "",
    sheet ? `## The sales sheet\n${str(sheet.filename)}: ${int(sheet.rows)} rows; columns used — ${Object.entries(rec(sheet.columns_used)).map(([k, v]) => `${k}: “${String(v)}”`).join(", ") || "none recognised"}. ${sheet.joinable ? `${int(sheet.joined_rows)} rows joined to organic landing pages (${pc(sheet.join_rate, 0)}); sheet totals: ${int(rec(sheet.totals).leads)} leads, ${int(rec(sheet.totals).sales)} sales, ${cash(rec(sheet.totals).revenue)}.` : "It could not be joined to landing pages."}` : "",
    `## Conversion improvements\n${bullets(recos.slice(0, 4))}`,
    `## Limits of this analysis\n${bullets(limits.slice(0, 5))}`,
    gaps.length ? `## What could not be read\n${bullets(gaps.slice(0, 4))}` : "",
  ].filter(Boolean).join("\n\n");
  return { output: out, markdown: md, mode };
}
