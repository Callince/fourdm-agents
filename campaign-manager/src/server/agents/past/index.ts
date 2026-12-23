import type { AgentCtx, AgentResult } from "../types";
import { dataCheck } from "../../connect/coverage";
import { SYSTEM_RULES, briefHeader, bullets, cash, factsOf, grounded, groundedText, int, isRec, keepGrounded, mdTable, num, pc, readAdRows, recs, str, strs, x2, type Rec } from "../../pastdata/shared";

/**
 * Agent 2 — Past campaigns. pandas computes everything (python/pcm/past); the model (Anthropic by default) only
 * writes the reading of those numbers, and every sentence it writes is checked against the computed figures.
 */

const PLAT: Record<string, string> = { meta: "Meta", google_ads: "Google Ads", google: "Google Ads", bing: "Microsoft Ads", linkedin: "LinkedIn", tiktok: "TikTok", dv360: "DV360" };
const plat = (p: unknown) => PLAT[String(p ?? "").toLowerCase()] ?? String(p ?? "");
const VERDICT: Record<string, string> = { continue: "Continue", fix: "Fix", drop: "Drop", insufficient: "Insufficient data" };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.budget?.currency || "INR";
  ctx.log("Reading the stored ad history for this brand");
  const { columns, data, sources } = await readAdRows(ctx.tenantId, c.is_demo);
  ctx.log(data.length ? `${data.length.toLocaleString("en-IN")} daily lines from ${sources.map((s) => `${s.source} (${s.rows.toLocaleString("en-IN")} rows)`).join(", ")}` : "No ad rows stored for this brand");

  const out = await ctx.py<Rec>("past_analyze", { columns, data, currency: cur, campaign: { start_date: c.start_date, end_date: c.end_date, objective: c.objective } }, 240_000);
  out.sources = sources;
  out.is_demo_data = c.is_demo && sources.some((s) => s.source === "demo");
  out.currency_note = `Amounts are as reported by the ad platforms and are read as ${cur} (the brief's currency).`;

  if (!out.has_data) {
    const md = [
      `# Past campaign analysis — ${c.brand}`,
      `**No past campaign data is available for this brand.** ${str(out.message) || ""}`,
      `Nothing in this section is estimated or filled in. Until an ad account is connected (Connect accounts → Meta Ads / Google Ads / others) or an export is uploaded:`,
      bullets([
        "the budget agent splits the budget on objective fit alone and holds a larger test-and-learn reserve;",
        "the cost-benchmark agent falls back to house planning assumptions, labelled as assumed, with wide ranges;",
        "no campaign, audience or creative can be recommended to continue or drop.",
      ]),
      `Connect the accounts and run this agent again — it needs at least a few weeks of delivery to say anything useful.`,
    ].join("\n\n");
    return { output: out, markdown: md, mode: "rules" };
  }

  const t = isRec(out.totals) ? out.totals : {};
  const counts = isRec(out.counts) ? out.counts : {};
  const bench = isRec(out.benchmarks) ? out.benchmarks : {};
  const rules = isRec(out.rules) ? out.rules : {};
  const win = isRec(out.window) ? out.window : {};
  const camps = recs(out.campaigns), adsets = recs(out.adsets), narr = recs(out.narratives), auds = recs(out.audiences);
  const byP = recs(out.by_platform), byM = recs(out.by_medium), monthly = recs(out.monthly), dow = recs(out.day_of_week), final = recs(out.final_table);
  const word = out.outcome_metric === "conversions" ? "conversion" : out.outcome_metric === "clicks" ? "click" : "lead";

  // ── tables (used both in the prompt and in the document — one source of numbers) ──
  const tPlatform = mdTable(["Platform", "Campaigns", "Spend", "Share of spend", `Share of ${word}s`, "CPM", "CPC", "CTR", "Click→lead", "CPL"],
    byP.map((r) => [plat(r.platform), int(r.campaigns), cash(r.spend, cur), pc(r.spend_share, 0), pc(r.outcome_share, 0), cash(r.cpm, cur), cash(r.cpc, cur), pc(r.ctr, 2), pc(r.cvr, 2), cash(r.cpl, cur)]));
  const tMedium = mdTable(["Platform", "Medium", "Spend", "Share of spend", `Share of ${word}s`, "Leads", "CPM", "CPC", "CTR", "CPL"],
    byM.slice(0, 20).map((r) => [plat(r.platform), str(r.medium), cash(r.spend, cur), pc(r.spend_share, 0), pc(r.outcome_share, 0), int(r.leads), cash(r.cpm, cur), cash(r.cpc, cur), pc(r.ctr, 2), cash(r.cpl, cur)]));
  const campRow = (r: Rec) => [str(r.campaign), `${plat(r.platform)} · ${str(r.medium)}`, str(r.objective) || "—", cash(r.spend, cur), int(r.leads), cash(r.cpl, cur), cash(r.cpc, cur), pc(r.ctr, 2), x2(r.vs_median), VERDICT[str(r.verdict)] ?? str(r.verdict)];
  const tCamps = mdTable(["Campaign", "Platform · medium", "Objective", "Spend", "Leads", "CPL", "CPC", "CTR", "vs median", "Verdict"], camps.slice(0, 40).map(campRow));
  const tAdsets = mdTable(["Ad set", "Campaign", "Audience targeted", "Spend", "Leads", "CPL", "CTR", "Verdict"],
    adsets.slice(0, 25).map((r) => [str(r.adset), str(r.campaign), str(r.audience, 110) || "—", cash(r.spend, cur), int(r.leads), cash(r.cpl, cur), pc(r.ctr, 2), VERDICT[str(r.verdict)] ?? "—"]));
  const tNarr = mdTable(["Narrative", "Platform", "Spend", "Leads", "CTR", "Click→lead", "CPL", "Verdict"],
    narr.slice(0, 25).map((r) => [str(r.narrative), plat(r.platform), cash(r.spend, cur), int(r.leads), pc(r.ctr, 2), pc(r.cvr, 2), cash(r.cpl, cur), (VERDICT[str(r.verdict)] ?? "—") + (r.fatigue ? " · fatigue" : "")]));
  const tAud = mdTable(["Audience", "Platform", "Spend", "Leads", "CTR", "CPL", "Verdict"],
    auds.slice(0, 20).map((r) => [str(r.audience, 120), plat(r.platform), cash(r.spend, cur), int(r.leads), pc(r.ctr, 2), cash(r.cpl, cur), VERDICT[str(r.verdict)] ?? "—"]));
  const tMonthly = mdTable(["Month", "Spend", "Leads", "CPM", "CPC", "CTR", "CPL"], monthly.map((r) => [str(r.month), cash(r.spend, cur), int(r.leads), cash(r.cpm, cur), cash(r.cpc, cur), pc(r.ctr, 2), cash(r.cpl, cur)]));
  const tDow = mdTable(["Day", "Share of spend", `Share of ${word}s`, "CTR", "CPL"], dow.map((r) => [str(r.day), pc(r.spend_share, 0), pc(r.outcome_share, 0), pc(r.ctr, 2), cash(r.cpl, cur)]));
  const tTotals = mdTable(["Spend", "Impressions", "Clicks", "Leads", "CPM", "CPC", "CTR", "Click→lead", "CPL"],
    [[cash(t.spend, cur), int(t.impressions), int(t.clicks), int(t.leads), cash(t.cpm, cur), cash(t.cpc, cur), pc(t.ctr, 2), pc(t.cvr, 2), cash(t.cpl, cur)]]);
  const codeLearn = strs(out.learnings, 20, 900), codeOpt = strs(out.optimisations, 20, 900);
  const reasons = camps.filter((r) => ["continue", "fix", "drop"].includes(str(r.verdict))).slice(0, 40).map((r) => `- ${str(r.campaign)} [${str(r.verdict)}]: ${str(r.reason)}`).join("\n");
  const ruleLine = `Verdict rules (computed in code): continue when cost per ${word} ≤ ${pc(rules.continue_ratio, 0)} of the account's spend-weighted median (${cash(bench.cost_per_outcome_median, cur)}); drop when above ${pc(rules.drop_ratio, 0)}; fix in between; no verdict under ${pc(rules.min_spend_share, 0)} of account spend, ${int(rules.min_days)} active days or ${int(rules.min_clicks)} clicks. Reach campaigns are judged on CPM and traffic campaigns on CPC, against at least three like-for-like campaigns — otherwise they are not benchmarked.`;

  const prompt = [
    briefHeader(c),
    `\nHISTORY WINDOW: ${str(win.from)} to ${str(win.to)} (${int(win.days)} days) · ${int(counts.platforms)} platforms · ${int(counts.campaigns)} campaigns · ${int(counts.adsets)} ad sets · ${int(counts.narratives)} narratives.`,
    `ACCOUNT TOTALS\n${tTotals}`,
    `BY PLATFORM\n${tPlatform}`,
    `BY MEDIUM\n${tMedium}`,
    `CAMPAIGNS (verdicts are final — do not change them)\n${tCamps}`,
    `VERDICT REASONS (computed)\n${reasons}`,
    ruleLine,
    tAdsets && `AD SETS (top by spend)\n${tAdsets}`,
    tAud && `AUDIENCES\n${tAud}`,
    tNarr && `CREATIVE NARRATIVES\n${tNarr}`,
    `MONTHLY\n${tMonthly}`,
    tDow && `DAY OF WEEK\n${tDow}`,
    codeLearn.length ? `COMPUTED OBSERVATIONS\n${bullets(codeLearn)}` : "",
    `\nReturn JSON with exactly these keys:
{"executive_summary": "120-170 words: what this history says and what it means for the new campaign",
 "basis_of_campaigns": "70-110 words: how the account was structured — objectives, funnel roles, how budget was spread",
 "what_worked": ["3-6 points, each naming the campaign / audience / narrative and its figures"],
 "what_did_not": ["3-6 points, same standard"],
 "creative": "60-100 words on what worked and failed at narrative level and why that matters for the new creative",
 "audiences": "60-100 words on which audiences to carry forward and which to stop",
 "learnings": ["5-8 learnings"],
 "optimisations": ["5-8 specific actions for future campaigns"],
 "next_campaign": ["4-7 recommendations for the NEW campaign in the brief, each tied to a figure above"],
 "campaign_notes": [{"campaign": "exact name", "note": "one sentence a strategist would add to the computed reason"}]}`,
  ].filter(Boolean).join("\n\n");

  ctx.log("Asking the model to read the computed tables (aggregates only, no raw rows)");
  const res = await ctx.llm({
    json: true,
    system: `You are a senior performance-marketing strategist writing the past-campaign analysis that a new campaign plan will be built on. All arithmetic has already been done in code; your job is judgement and clear writing.\n${SYSTEM_RULES}`,
    prompt,
  });

  // the document carries shorter tables than the prompt — the full ones are in the visual summary and the export
  const dCamps = mdTable(["Campaign", "Platform · medium", "Spend", "Leads", "CPL", "vs median", "Verdict"],
    camps.slice(0, 16).map((r) => [str(r.campaign), `${plat(r.platform)} · ${str(r.medium)}`, cash(r.spend, cur), int(r.leads), cash(r.cpl, cur), x2(r.vs_median), VERDICT[str(r.verdict)] ?? str(r.verdict)]));
  const dAdsets = mdTable(["Ad set", "Audience targeted", "Spend", "Leads", "CPL", "Verdict"],
    adsets.slice(0, 10).map((r) => [str(r.adset), str(r.audience, 80) || "—", cash(r.spend, cur), int(r.leads), cash(r.cpl, cur), VERDICT[str(r.verdict)] ?? "—"]));
  const dNarr = mdTable(["Narrative", "Platform", "Spend", "CTR", "CPL", "Verdict"],
    narr.slice(0, 10).map((r) => [str(r.narrative), plat(r.platform), cash(r.spend, cur), pc(r.ctr, 2), cash(r.cpl, cur), (VERDICT[str(r.verdict)] ?? "—") + (r.fatigue ? " · fatigue" : "")]));
  const short = (r: Rec) => `**${str(r.campaign)}** (${plat(r.platform)} · ${str(r.medium)}) — ${cash(r.spend, cur)} for ${int(r.leads)} leads at ${cash(r.cpl, cur)}, ${x2(r.vs_median)} the median.`;

  let mode: "llm" | "rules" = "rules";
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  const P: { summary: string; basis: string; worked: string[]; failed: string[]; creative: string; audiences: string; next: string[] } = { summary: "", basis: "", worked: [], failed: [], creative: "", audiences: "", next: [] };
  let learnings = codeLearn, optimisations = codeOpt;
  if (j) {
    P.summary = groundedText(ctx, str(j.executive_summary, 2500), facts, "the summary");
    P.basis = groundedText(ctx, str(j.basis_of_campaigns, 1800), facts, "the campaign-basis paragraph");
    P.worked = keepGrounded(ctx, strs(j.what_worked, 8), facts, "'what worked' points");
    P.failed = keepGrounded(ctx, strs(j.what_did_not, 8), facts, "'what did not work' points");
    P.creative = groundedText(ctx, str(j.creative, 1500), facts, "the creative paragraph");
    P.audiences = groundedText(ctx, str(j.audiences, 1500), facts, "the audience paragraph");
    P.next = keepGrounded(ctx, strs(j.next_campaign, 8), facts, "next-campaign recommendations");
    const l = keepGrounded(ctx, strs(j.learnings, 10), facts, "learnings");
    const o = keepGrounded(ctx, strs(j.optimisations, 10), facts, "optimisations");
    if (l.length >= 3) learnings = l;
    if (o.length >= 3) optimisations = o;
    const notes = new Map(recs(j.campaign_notes).map((n) => [str(n.campaign).toLowerCase(), str(n.note, 400)]));
    for (const r of camps) {
      const n = notes.get(str(r.campaign).toLowerCase());
      if (n && grounded(n, facts)) r.strategist_note = n;
    }
    if (P.summary || P.worked.length || l.length) mode = "llm";
  }

  // ── rules-mode prose for anything the model did not (validly) supply ──
  const cont = camps.filter((r) => r.verdict === "continue"), drop = camps.filter((r) => r.verdict === "drop"), fix = camps.filter((r) => r.verdict === "fix");
  const bestP = [...byP].filter((r) => num(r.cpl) != null).sort((a, b) => num(a.cpl)! - num(b.cpl)!)[0];
  if (!P.summary) {
    P.summary = [
      `Between ${str(win.from)} and ${str(win.to)} the account spent ${cash(t.spend, cur)} across ${int(counts.platforms)} platforms and ${int(counts.campaigns)} campaigns, producing ${int(t.leads)} leads at a blended CPL of ${cash(t.cpl, cur)} (CPM ${cash(t.cpm, cur)}, CPC ${cash(t.cpc, cur)}, CTR ${pc(t.ctr, 2)}, click-to-lead ${pc(t.cvr, 2)}).`,
      `Measured against the account's spend-weighted median cost per ${word} of ${cash(bench.cost_per_outcome_median, cur)}, ${int(counts.continue)} campaigns earn a continue, ${int(counts.fix)} need fixing, ${int(counts.drop)} should be dropped and ${int(counts.insufficient)} carry no verdict (too little delivery, or reach / traffic activity with no like-for-like peers).`,
      bestP ? `${plat(bestP.platform)} is the most efficient platform at ${cash(bestP.cpl, cur)} per lead on ${pc(bestP.spend_share, 0)} of spend.` : "",
      `The new campaign should be built on the continue set, with the drop set's budget released to it.`,
    ].filter(Boolean).join(" ");
  }
  if (!P.basis) {
    const objs = recs(out.by_objective).slice(0, 6).map((r) => `${str(r.campaign_objective)} (${int(r.campaigns)} campaign${num(r.campaigns) === 1 ? "" : "s"}, ${pc(r.spend_share, 0)} of spend)`).join("; ");
    P.basis = `The account ran on these campaign objectives: ${objs || "not recorded by the platforms"}. Budget was concentrated in ${byM.slice(0, 3).map((r) => `${plat(r.platform)} · ${str(r.medium)} (${pc(r.spend_share, 0)})`).join(", ")}. Lead-objective campaigns are judged on cost per ${word}; awareness campaigns on CPM and traffic campaigns on CPC, so reach activity is not penalised for producing few leads.`;
  }
  if (!P.worked.length) P.worked = cont.slice(0, 5).map(short);
  if (!P.failed.length) P.failed = [...drop, ...fix].slice(0, 5).map(short);
  const nRank = narr.filter((r) => num(r.cpl) != null && r.verdict !== "insufficient").sort((a, b) => num(a.cpl)! - num(b.cpl)!);
  if (!P.creative) {
    P.creative = nRank.length >= 2
      ? `Ranked on cost per lead, the strongest narrative is "${str(nRank[0].narrative)}" at ${cash(nRank[0].cpl, cur)} (CTR ${pc(nRank[0].ctr, 2)}, click-to-lead ${pc(nRank[0].cvr, 2)}); the weakest is "${str(nRank[nRank.length - 1].narrative)}" at ${cash(nRank[nRank.length - 1].cpl, cur)} (CTR ${pc(nRank[nRank.length - 1].ctr, 2)}). ${narr.filter((r) => r.fatigue).length ? `Fatigue is flagged on: ${narr.filter((r) => r.fatigue).map((r) => `"${str(r.narrative)}"`).join(", ")}.` : "No narrative shows the CTR-down / cost-up fatigue pattern."} The new creative round should start from the top of this table.`
      : "The platforms did not return enough creative-level data to rank narratives.";
  }
  const aRank = auds.filter((r) => num(r.cpl) != null && r.verdict !== "insufficient").sort((a, b) => num(a.cpl)! - num(b.cpl)!);
  if (!P.audiences) {
    P.audiences = aRank.length >= 2
      ? `The cheapest audience per lead is "${str(aRank[0].audience, 140)}" at ${cash(aRank[0].cpl, cur)}; the dearest judged audience is "${str(aRank[aRank.length - 1].audience, 140)}" at ${cash(aRank[aRank.length - 1].cpl, cur)}. ${recs(out.audiences_saved).length} audiences are saved for the new plan (continue or fix verdicts).`
      : "The platforms did not return enough audience-level data to rank audiences.";
  }
  if (!P.next.length) {
    P.next = [
      cont.length ? `Carry forward ${cont.slice(0, 4).map((r) => `"${str(r.campaign)}"`).join(", ")} as the base of the new plan — together they delivered at or below ${pc(rules.continue_ratio, 0)} of the median cost per ${word}.` : "",
      drop.length ? `Do not relaunch ${drop.slice(0, 4).map((r) => `"${str(r.campaign)}"`).join(", ")} in their current form.` : "",
      nRank.length ? `Lead the new creative with "${str(nRank[0].narrative)}".` : "",
      aRank.length ? `Seed the first ad sets with "${str(aRank[0].audience, 120)}".` : "",
      isRec(out.peak_month) ? `Plan for the season: in ${str(out.peak_month.month)} spend ran ${x2(out.peak_month.spend_vs_median)} the median month${num(out.peak_month.cpm_vs_median) != null ? ` and CPM ${x2(out.peak_month.cpm_vs_median)}` : ""}.` : "",
    ].filter(Boolean);
  }

  out.learnings = learnings;
  out.optimisations = optimisations;
  out.computed_learnings = codeLearn;
  out.computed_optimisations = codeOpt;
  out.next_campaign = P.next;
  out.summary = P.summary;
  out.narrative_mode = mode;

  const contList = recs(out.continue), dropList = recs(out.drop), fixList = recs(out.fix);
  const note = (name: unknown) => { const n = camps.find((r) => r.campaign === name)?.strategist_note; return n ? ` _${str(n)}_` : ""; };
  void tDow;
  // The data check: the totals to hold against each platform's own console, and anything that would make them differ.
  const check = await dataCheck(ctx.tenantId, c.is_demo).catch(() => null);
  out.data_check = check;
  const checkLines: string[] = [];
  if (check) {
    for (const a of check.ads) {
      const nb = Math.max(a.not_broken_down.spend, a.not_broken_down.leads, a.not_broken_down.clicks);
      if (nb >= 0.005) checkLines.push(`${plat(a.platform)}: ${pc(a.not_broken_down.spend, 1)} of spend, ${pc(a.not_broken_down.clicks, 1)} of link clicks and ${pc(a.not_broken_down.leads, 1)} of leads were reported by the platform only at campaign level — they are in every total here, but not in the placement, ad-set or creative tables.`);
      if (a.empty_days > 0) checkLines.push(`${plat(a.platform)}: ${int(a.empty_days)} day(s) between ${str(a.from)} and ${str(a.to)} hold no rows — no delivery on those days, or a period still to be fetched.`);
    }
    for (const o of check.owed) checkLines.push(`**Still owed** — ${int(o.periods)} period(s) of ${str(o.source).replace(/_/g, " ")} between ${str(o.oldest)} and ${str(o.newest)} could not be fetched (${str(o.why, 120)}). They are fetched again automatically; until then the figures for those dates are short.`);
    if (check.unreconciled.length) checkLines.push(`**Not yet reconciled** — ${check.unreconciled.map((k) => k.replace(/_/g, " ")).join(", ")}: the stored rows were pulled before platform totals were checked, so they can be up to a fifth below the console. The next data pull reads them again.`);
  }
  const dCheck = check && check.ads.length
    ? `## Data check — does this match the platforms?\nCompare these with the platform's own console for the same dates. Spend, impressions, clicks and leads are reconciled to the platform's campaign-level totals when the data is pulled.\n\n` +
      mdTable(["Platform", "From", "To", "Spend", "Impressions", "Link clicks", "Clicks (all)", "Leads"], check.ads.map((a) => [plat(a.platform), str(a.from), str(a.to), cash(a.spend, cur), int(a.impressions), int(a.clicks), int(a.clicks_all), int(a.leads)])) +
      `\n\n` + bullets([
        "Meta: “clicks” everywhere in this document are link clicks; Ads Manager's default Clicks column is “Clicks (all)”, shown above. Leads are Meta's standard lead actions (website and on-Facebook forms); a leads-objective campaign that records only a custom conversion is counted on that.",
        "Google Ads reports conversions, not leads — the leads column holds the account's conversions.",
        "Dates are each ad account's own reporting days. Amounts are in the account's currency as reported.",
        ...checkLines,
      ])
    : "";
  const md = [
    `# Past campaign analysis — ${c.brand}`,
    `_${str(win.from)} to ${str(win.to)} · ${int(counts.rows)} daily lines · ${sources.map((s) => s.source).join(", ")} data${out.is_demo_data ? " (synthetic demo history)" : ""}. Every figure below is computed in pandas from the stored rows; ratios with a zero denominator are shown as —._`,
    `## Executive summary\n${P.summary}`,
    `## The account at a glance\n${tTotals}\n\n${mdTable(["Platform", "Campaigns", "Spend", "Share of spend", `Share of ${word}s`, "CPM", "CPC", "CPL"],
      byP.map((r) => [plat(r.platform), int(r.campaigns), cash(r.spend, cur), pc(r.spend_share, 0), pc(r.outcome_share, 0), cash(r.cpm, cur), cash(r.cpc, cur), cash(r.cpl, cur)]))}`,
    dCheck,
    `## Basis of the campaigns\n${P.basis}`,
    `## Mediums used\n${mdTable(["Platform", "Medium", "Spend", "Leads", "CPC", "CPL"], byM.slice(0, 10).map((r) => [plat(r.platform), str(r.medium), cash(r.spend, cur), int(r.leads), cash(r.cpc, cur), cash(r.cpl, cur)]))}`,
    `## What worked\n${bullets(P.worked) || "No campaign cleared the continue line."}`,
    `## What did not\n${bullets(P.failed) || "No campaign fell into the fix or drop bands."}`,
    `## Campaign verdicts\n${dCamps}\n\n_${ruleLine}_`,
    dAdsets ? `## Ad sets and audiences\n${P.audiences}\n\n${dAdsets}` : "",
    dNarr ? `## Creative and narrative\n${P.creative}\n\n${dNarr}` : "",
    `## Timing\n${mdTable(["Month", "Spend", "Leads", "CPM", "CPL"], monthly.map((r) => [str(r.month), cash(r.spend, cur), int(r.leads), cash(r.cpm, cur), cash(r.cpl, cur)]))}`,
    `## Learnings\n${bullets(learnings.slice(0, 7))}`,
    `## Optimisations for future campaigns\n${bullets(optimisations.slice(0, 7))}`,
    `## Continue — with reasons\n${bullets(contList.slice(0, 8).map((r) => `**${str(r.campaign)}** — ${str(r.reason)}${note(r.campaign)}`)) || "None."}`,
    fixList.length ? `## Fix before continuing\n${bullets(fixList.slice(0, 6).map((r) => `**${str(r.campaign)}** — ${str(r.reason)}${note(r.campaign)}`))}` : "",
    `## Drop — with reasons\n${bullets(dropList.slice(0, 8).map((r) => `**${str(r.campaign)}** — ${str(r.reason)}${note(r.campaign)}`)) || "None."}`,
    `## What this means for the new campaign\n${bullets(P.next)}`,
    `## Final table\nThe full platform → medium → campaign → ad set → narrative table (${int(out.final_table_rows)} lines with spend, CPM, CPC, CPL and leads) is in the visual summary above and in the export. Largest line: ${final[0] ? `${plat(final[0].platform)} → ${str(final[0].medium)} → ${str(final[0].campaign)} → ${str(final[0].adset) || "—"} → ${str(final[0].narrative) || "—"}: ${cash(final[0].spend, cur)}, CPL ${cash(final[0].cpl, cur)}, ${int(final[0].leads)} leads` : "not available"}.`,
  ].filter(Boolean).join("\n\n");

  return { output: out, markdown: md, mode };
}
