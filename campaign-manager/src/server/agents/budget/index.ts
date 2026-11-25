import type { AgentCtx, AgentResult } from "../types";
import { SYSTEM_RULES, briefHeader, bullets, cash, factsOf, groundedText, int, isRec, keepGrounded, mdTable, num, pc, recs, str, strs, type Rec } from "../../pastdata/shared";

/**
 * Agent 5 — Budget. The split is computed by a deterministic allocator (python/pcm/budget): objective fit × own
 * measured efficiency × competitor presence, phased by the seasonality calendar. The model only explains it.
 */

/** Inputs both the budget and the benchmark engines take from the brief and the upstream agents. */
export function planInput(ctx: AgentCtx) {
  const c = ctx.campaign;
  const monthly = c.budget?.monthly ?? [];
  // "No monthly split given …" is the brief parser's own note for an even spread — that is not a split the user typed.
  const userSplit = monthly.some((m) => m.amount > 0) && !/no monthly split/i.test(c.budget?.note ?? "") && monthly.length > 0;
  return {
    currency: c.budget?.currency || "INR",
    total: c.budget?.total ?? 0,
    monthly,
    user_split: userSplit,
    start_date: c.start_date,
    end_date: c.end_date,
    mediums: c.mediums ?? [],
    objective_text: c.objective ?? "",
    objective: ctx.prior.objective?.output ?? null,
    category: c.category ?? "",
    geography: c.geography ?? "",
    past: ctx.prior.past?.output ?? null,
    competitors: ctx.prior.competitors?.output ?? null,
  };
}

const monthName = (m: unknown) => {
  const s = str(m);
  const d = new Date(`${s}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
};

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const input = planInput(ctx);
  const cur = input.currency;
  if (!ctx.prior.past) ctx.log("Past-campaign analysis is not available — allocating on objective fit alone");
  if (!ctx.prior.competitors) ctx.log("Competitor analysis is not available — no competitor signal applied");
  const out = await ctx.py<Rec>("budget_plan", input, 120_000);

  const byP = recs(out.by_platform), byMed = recs(out.by_medium), byMonth = recs(out.by_month), funnel = recs(out.funnel), season = recs(out.seasonality);
  const warnings = strs(out.warnings, 30, 900), assumptions = strs(out.assumptions, 30, 900), risks = strs(out.risks, 30, 900);
  const reserve = isRec(out.reserve) ? out.reserve : {};
  const months = byMonth.map((m) => str(m.month));
  const ppm = recs(out.by_platform_month);

  const tPlatform = mdTable(["Platform", "Budget", "Share", "Test-and-learn reserve", "Basis"], byP.map((r) => [str(r.platform), cash(r.amount, cur), pc(r.share, 1), cash(r.test_reserve, cur), str(r.basis)]));
  const tMedium = mdTable(["Platform", "Medium", "Funnel stage", "Budget", "Share", "Own CPL", "Efficiency factor", "Minimum viable"],
    byMed.map((r) => [str(r.platform), str(r.medium), str(r.stage), cash(r.amount, cur), pc(r.share, 1), isRec(r.own) ? cash(r.own.cpl, cur) : "no history", num(r.efficiency) != null ? `x${num(r.efficiency)!.toFixed(2)}` : "—", r.warning ? `below (${cash(r.min_viable, cur)} needed)` : "ok"]));
  const tMonth = mdTable(["Month", "Budget", "Share", "Season suggests", "Demand index", "Auction (CPM) index", "Events"],
    byMonth.map((r) => [monthName(r.month), cash(r.amount, cur), pc(r.weight, 0), pc(r.suggested_weight, 0), num(r.demand_index)?.toFixed(2) ?? "—", num(r.cpm_index)?.toFixed(2) ?? "—", strs(r.events, 6).join("; ") || "—"]));
  const tMatrix = mdTable(["Platform", ...months.map(monthName), "Total"],
    byP.map((p) => [str(p.platform), ...months.map((m) => cash(ppm.find((x) => x.platform === p.platform && x.month === m)?.amount, cur)), cash(p.amount, cur)]));
  const tFunnel = mdTable(["Funnel stage", "Budget", "Share", "Guideline", "Mediums"], funnel.map((f) => [str(f.stage), cash(f.amount, cur), pc(f.share, 0), pc(f.guide_share, 0), strs(f.mediums, 10).join(", ") || "none selected"]));
  const tSeason = mdTable(["When", "Event", "Confidence", "Effect on this campaign"], season.map((s) => [str(s.date_label), str(s.name), str(s.confidence).replace("_", " "), str(s.effect)]));
  const whyList = byMed.map((r) => `- ${str(r.platform)} · ${str(r.medium)} (${cash(r.amount, cur)}): ${str(r.why)}`).join("\n");

  const prompt = [
    briefHeader(c),
    `OBJECTIVE TYPE (read in code): ${str(out.objective_type)} — ${str(out.objective_source)}`,
    `PLATFORM SPLIT (final — computed, do not change)\n${tPlatform}`,
    `MEDIUM SPLIT\n${tMedium}`,
    `WHY EACH MEDIUM GOT ITS SHARE (computed)\n${whyList}`,
    `MONTHS (${str(out.split_source)})\n${tMonth}`,
    `PLATFORM × MONTH\n${tMatrix}`,
    `FUNNEL\n${tFunnel}`,
    tSeason && `SEASONALITY CALENDAR (uplifts are assumed planning factors)\n${tSeason}`,
    `TEST-AND-LEARN RESERVE: ${pc(reserve.share, 0)} = ${cash(reserve.amount, cur)}`,
    warnings.length ? `WARNINGS\n${bullets(warnings)}` : "",
    `ASSUMPTIONS\n${bullets(assumptions)}`,
    `RISKS\n${bullets(risks)}`,
    `\nReturn JSON with exactly these keys:
{"summary": "110-160 words: the logic of the split against the objective, period and season",
 "platform_notes": [{"platform": "exact name", "note": "40-70 words: the role this platform plays and how to spend its budget well"}],
 "phasing": "70-110 words: how the budget should flow across the months and around the listed events",
 "watchouts": ["3-5 things the team must watch in the first three weeks, each tied to a figure above"]}`,
  ].filter(Boolean).join("\n\n");

  const res = await ctx.llm({
    json: true,
    system: `You are a media-planning director explaining a budget allocation that has already been computed by a deterministic allocator. You explain and advise; you do not re-allocate.\n${SYSTEM_RULES}`,
    prompt,
  });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let summary = "", phasing = "", watch: string[] = [];
  const notes = new Map<string, string>();
  if (j) {
    summary = groundedText(ctx, str(j.summary, 2500), facts, "the summary");
    phasing = groundedText(ctx, str(j.phasing, 1800), facts, "the phasing paragraph");
    watch = keepGrounded(ctx, strs(j.watchouts, 6), facts, "watch-outs");
    for (const n of recs(j.platform_notes)) {
      const name = byP.find((p) => str(p.platform).toLowerCase() === str(n.platform).toLowerCase());
      const t = groundedText(ctx, str(n.note, 900), facts, `the ${str(n.platform)} note`);
      if (name && t) notes.set(str(name.platform), t);
    }
    if (summary || notes.size) mode = "llm";
  }
  const top = byP[0], topMed = byMed[0];
  if (!summary) {
    summary = [
      `The ${cash(out.total, cur)} budget is split across ${byP.length} platform${byP.length === 1 ? "" : "s"} and ${byMed.length} mediums for a ${str(out.objective_type).replace("_", "-")} objective over ${int(isRec(out.period) ? out.period.days : null)} days.`,
      top ? `${str(top.platform)} takes the largest share at ${pc(top.share, 0)} (${cash(top.amount, cur)})` + (topMed ? `, led by ${str(topMed.medium)} at ${cash(topMed.amount, cur)}.` : ".") : "",
      `Each medium's share is its fit to the objective, multiplied by the brand's own measured efficiency where history exists and by observed competitor presence where the competitor scan found any.`,
      `${pc(reserve.share, 0)} of every platform's budget (${cash(reserve.amount, cur)} in total) is held back as a test-and-learn reserve.`,
      out.user_split ? `The monthly split is the one typed in the brief and has not been altered; the seasonal view is given alongside as comment only.` : `No monthly split was typed in the brief, so months are weighted by active days and the seasonal demand index.`,
      warnings.length ? `${warnings.length} warning${warnings.length === 1 ? "" : "s"} need attention before launch.` : "",
    ].filter(Boolean).join(" ");
  }
  if (!phasing) {
    phasing = byMonth.map((m) => `${monthName(m.month)}: ${cash(m.amount, cur)} (${pc(m.weight, 0)})${strs(m.events, 6).length ? ` — ${strs(m.events, 6).join(", ")}` : " — no listed event"}${str(m.comment) ? `. ${str(m.comment)}` : "."}`).join(" ")
      + ` Upper-funnel mediums are front-loaded and lower-funnel mediums back-loaded within these monthly totals.`;
  }
  if (!watch.length) watch = [...warnings.slice(0, 3), ...risks.slice(0, 2)];

  out.summary = summary;
  out.phasing = phasing;
  out.watchouts = watch;
  for (const p of byP) if (notes.get(str(p.platform))) p.strategist_note = notes.get(str(p.platform));

  const md = [
    `# Budget analysis — ${c.brand}`,
    `_${cash(out.total, cur)} · ${str(c.start_date)} to ${str(c.end_date)} · objective read as ${str(out.objective_type).replace("_", "-")}. The split is computed by a deterministic allocator; amounts add up exactly to the budget. Own-history inputs are observed, competitor inputs estimated, seasonal and fit factors assumed — each is labelled._`,
    `## Summary\n${summary}`,
    `## Platform split\n${tPlatform}`,
    `### Why each platform\n${bullets(byP.map((p) => `**${str(p.platform)} — ${cash(p.amount, cur)} (${pc(p.share, 0)}).** ${str(p.why)}${p.strategist_note ? ` ${str(p.strategist_note)}` : ""}`))}`,
    `## Medium split\n${mdTable(["Platform", "Medium", "Stage", "Budget", "Share", "Own CPL", "Min. viable"],
      byMed.map((r) => [str(r.platform), str(r.medium), str(r.stage), cash(r.amount, cur), pc(r.share, 1), isRec(r.own) ? cash(r.own.cpl, cur) : "no history", r.warning ? "below" : "ok"]))}\n\n_The reason for every medium's share (objective fit, own efficiency factor, competitor factor) is in the visual summary above._`,
    `## Months and seasonality\n${phasing}\n\n${mdTable(["Month", "Budget", "Share", "Season suggests", "Auction index"],
      byMonth.map((r) => [monthName(r.month), cash(r.amount, cur), pc(r.weight, 0), pc(r.suggested_weight, 0), num(r.cpm_index)?.toFixed(2) ?? "—"]))}`,
    tSeason ? `### Festivals and events in the period\n${mdTable(["When", "Event", "Relevance"], season.map((s) => [str(s.date_label), str(s.name), pc(s.relevance, 0)]))}\n\n_Uplifts are assumed planning factors scaled by relevance to the category. Lunar festivals and unannounced schedules are marked "date to confirm" — confirm them before flighting._` : `### Festivals and events in the period\nNo listed festival or retail event falls inside the campaign period.`,
    `## Platform × month\n${tMatrix}`,
    `## Funnel split\n${tFunnel}${funnel.some((f) => str(f.note)) ? `\n\n${bullets(funnel.filter((f) => str(f.note)).map((f) => `${str(f.stage)}: ${str(f.note)}`))}` : ""}`,
    `## Test-and-learn reserve\n${pc(reserve.share, 0)} of each platform's budget — ${cash(reserve.amount, cur)} in total — is reserved for new audiences, creative and placements, and released to the winners after the first three weeks (${str(reserve.rule)}).`,
    warnings.length ? `## Minimum-viable-budget and data warnings\n${bullets(warnings)}` : `## Minimum-viable-budget check\nEvery medium clears its minimum viable budget.`,
    mode === "llm" ? `## Watch in the first three weeks\n${bullets(watch)}` : "",
    `## Assumptions\n${bullets(assumptions)}`,
    `## Risks\n${bullets(risks) || "None flagged by the allocator."}`,
  ].filter(Boolean).join("\n\n");

  return { output: out, markdown: md, mode };
}
