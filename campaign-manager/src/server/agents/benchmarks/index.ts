import type { AgentCtx, AgentResult } from "../types";
import { planInput } from "../budget";
import { SYSTEM_RULES, briefHeader, bullets, cash, factsOf, groundedText, int, isRec, keepGrounded, mdTable, num, pc, recs, str, strs, type Rec } from "../../pastdata/shared";

/**
 * Agent 7 — Cost benchmarks and optimisation. python/pcm/benchmarks blends own measured history, competitor
 * pressure, the seasonal index and a documented house prior into a benchmark per medium, then computes the
 * least-cost path, the forecast and whether the stated target is achievable. The model explains and adds
 * optimisation judgement — its figures are checked against the computed ones.
 */

const STATUS: Record<string, string> = { achievable: "Achievable", tight: "Achievable but tight", stretch: "Stretch", not_achievable: "Not achievable at this budget", no_target: "No numeric target stated", unknown: "Cannot be tested" };

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const input = { ...planInput(ctx), budget: ctx.prior.budget?.output ?? null, algorithms: ctx.prior.algorithms?.output ?? null };
  const cur = input.currency;
  for (const [k, label] of [["past", "Past-campaign analysis"], ["competitors", "Competitor analysis"], ["budget", "Budget allocation"], ["algorithms", "Platform-algorithm directives"]] as const)
    if (!ctx.prior[k]) ctx.log(`${label} not available — the benchmarks say so and proceed without it`);
  const out = await ctx.py<Rec>("benchmarks_build", input, 120_000);

  const bm = recs(out.benchmarks), path = recs(out.least_cost_path);
  const fc = isRec(out.forecast) ? out.forecast : {};
  const lc = isRec(fc.least_cost) ? fc.least_cost : {};
  const feas = isRec(out.feasibility) ? out.feasibility : {};
  const cov = isRec(out.coverage) ? out.coverage : {};
  const seas = isRec(out.seasonal) ? out.seasonal : {};
  const method = isRec(out.method) ? out.method : {};
  const word = str(out.outcome) || "lead";
  const metric = str(out.cost_metric) || "cpl";
  const codeOpt = strs(out.optimisations, 40, 900), notes = strs(out.notes, 10, 600);
  const costName = metric === "cpl" ? `cost per ${word}` : metric.toUpperCase();
  const rng = (r: unknown) => (isRec(r) && num(r.low) != null ? `${cash(r.low, cur)}–${cash(r.high, cur)}` : "—");

  const tBench = mdTable(["Platform", "Medium", "CPM", "CPC", "CTR", "Click→lead", "CPL", "CPL range", "Confidence", "Basis"],
    bm.map((r) => [str(r.platform), str(r.medium), cash(r.cpm, cur), cash(r.cpc, cur), pc(r.ctr, 2), pc(r.cvr, 2), cash(r.cpl, cur), isRec(r.ranges) ? rng(r.ranges.cpl) : "—", str(r.confidence), str(r.basis_label)]));
  const tBasis = mdTable(["Medium", "Own history", "Own weight", "Own CPL", "House prior CPL (assumed)", "Competitors active", "Seasonal CPM factor"],
    bm.map((r) => {
      const b = isRec(r.basis) ? r.basis : {};
      const own = isRec(b.own_detail) ? b.own_detail : {};
      const prior = isRec(b.market_prior) ? b.market_prior : {};
      return [str(r.medium), b.own === "measured" ? `measured (${str(b.own_level)} level)` : "none", pc(b.own_weight, 0), cash(own.cpl, cur), cash(prior.cpl, cur), b.competitor === "estimated" ? int(b.competitors_active) : "not observed", num(b.seasonal_adj) != null ? `x${num(b.seasonal_adj)!.toFixed(2)}` : "—"];
    }));
  const tPath = mdTable(["Rank", "Platform", "Medium", `Expected ${costName}`, "Planned", "Least-cost", "Shift", `${word}s as planned`, `${word}s least-cost`],
    path.map((r) => [int(r.rank), str(r.platform), str(r.medium), cash(r.expected_cost, cur), cash(r.planned_amount, cur), cash(r.least_cost_amount, cur), r.protected ? "kept" : cash(r.shift, cur), int(r.expected_outcomes_planned), int(r.expected_outcomes_least_cost)]));
  const tForecast = mdTable(["", "Spend", `${word}s`, "Range", `Blended ${costName}`, "Cost range"], [
    ["As planned (budget agent)", cash(fc.spend, cur), int(fc.leads), `${int(fc.low)}–${int(fc.high)}`, cash(fc.cpl, cur), `${cash(fc.cpl_low, cur)}–${cash(fc.cpl_high, cur)}`],
    ["Least-cost path", cash(fc.spend, cur), int(lc.leads), "—", cash(lc.cpl, cur), "—"],
  ]);

  const prompt = [
    briefHeader(c),
    `BENCHMARKS (computed — final)\n${tBench}`,
    `WHAT EACH BENCHMARK RESTS ON\n${tBasis}`,
    `Coverage: ${int(cov.measured)} mediums led by measured own history, ${int(cov.estimated)} blended estimates, ${int(cov.assumed)} on house planning assumptions only. Seasonal index for the campaign months: CPM x${num(seas.cpm_index)?.toFixed(2) ?? "1.00"}, demand x${num(seas.demand_index)?.toFixed(2) ?? "1.00"} (assumed).`,
    `LEAST-COST PATH\n${tPath}`,
    `FORECAST\n${tForecast}`,
    `TARGET CHECK (computed): ${str(feas.statement, 2000)}`,
    codeOpt.length ? `OPTIMISATIONS ALREADY IDENTIFIED (from the numbers and from upstream agents)\n${bullets(codeOpt)}` : "",
    notes.length ? `DATA GAPS\n${bullets(notes)}` : "",
    `\nReturn JSON with exactly these keys:
{"summary": "110-160 words: how realistic these costs are for this brand, category and period, and where the confidence is weakest",
 "least_cost": "80-120 words: the least-cost approach in plain language — what to scale first, what to hold, what stays as a test",
 "medium_notes": [{"medium": "exact medium name", "note": "one or two sentences: the cost lever that matters most on this medium"}],
 "optimisations": ["4-8 further optimisations to factor into the campaign plan — bidding, structure, creative, landing page, measurement — each specific to a medium or figure above"],
 "target": "40-80 words: your reading of the target check for the client, without softening it"}`,
  ].filter(Boolean).join("\n\n");

  const res = await ctx.llm({
    json: true,
    system: `You are a performance-marketing cost and optimisation expert. The benchmarks, forecast and target check below were computed in code from the brand's own data, competitor observation, a seasonality calendar and labelled house assumptions. Explain them and add optimisation judgement.\n${SYSTEM_RULES}`,
    prompt,
  });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let summary = "", least = "", target = "";
  let extra: string[] = [];
  if (j) {
    summary = groundedText(ctx, str(j.summary, 2500), facts, "the summary");
    least = groundedText(ctx, str(j.least_cost, 2000), facts, "the least-cost paragraph");
    target = groundedText(ctx, str(j.target, 1200), facts, "the target reading");
    extra = keepGrounded(ctx, strs(j.optimisations, 10), facts, "optimisations");
    for (const n of recs(j.medium_notes)) {
      const row = bm.find((r) => str(r.medium).toLowerCase() === str(n.medium).toLowerCase());
      const t = groundedText(ctx, str(n.note, 600), facts, `the ${str(n.medium)} note`);
      if (row && t) row.strategist_note = t;
    }
    if (summary || extra.length) mode = "llm";
  }
  const ranked = path.filter((r) => num(r.expected_cost) != null);
  if (!summary) {
    summary = [
      `Benchmarks are set for ${bm.length} mediums: ${int(cov.measured)} rest mainly on the brand's own measured history, ${int(cov.estimated)} are blends of thinner own data with the house prior, and ${int(cov.assumed)} rest on house planning assumptions alone and are labelled as assumed.`,
      ranked.length ? `The cheapest expected ${costName} is ${str(ranked[0].medium)} at ${cash(ranked[0].expected_cost, cur)}; the dearest is ${str(ranked[ranked.length - 1].medium)} at ${cash(ranked[ranked.length - 1].expected_cost, cur)}.` : "",
      num(seas.cpm_index) != null && num(seas.cpm_index)! > 1.02 ? `The campaign months carry a seasonal auction factor of x${num(seas.cpm_index)!.toFixed(2)} on CPM (assumed), already included in every figure.` : `No material seasonal auction pressure applies to the campaign months.`,
      num(fc.leads) != null ? `On the planned allocation the forecast is ${int(fc.leads)} ${word}s (range ${int(fc.low)}–${int(fc.high)}) at a blended ${cash(fc.cpl, cur)}.` : `No ${word} forecast could be computed for the selected mediums.`,
      notes.length ? notes.join(" ") : "",
    ].filter(Boolean).join(" ");
  }
  if (!least) {
    const up = path.filter((r) => !r.protected && (num(r.shift) ?? 0) > 0).slice(0, 3), down = path.filter((r) => !r.protected && (num(r.shift) ?? 0) < 0).slice(0, 3), kept = path.filter((r) => r.protected);
    least = [
      up.length ? `Scale first: ${up.map((r) => `${str(r.medium)} (${cash(r.expected_cost, cur)} expected, to ${cash(r.least_cost_amount, cur)})`).join(", ")}.` : "The planned split is already close to the least-cost split.",
      down.length ? `Hold back: ${down.map((r) => `${str(r.medium)} (${cash(r.expected_cost, cur)} expected, down to ${cash(r.least_cost_amount, cur)} as a test cell)`).join(", ")}.` : "",
      kept.length ? `Kept at their planned amounts because they are bought for reach, not for last-touch ${word}s: ${kept.map((r) => str(r.medium)).join(", ")}.` : "",
      num(lc.gain) != null ? `The least-cost path forecasts ${int(lc.leads)} ${word}s at ${cash(lc.cpl, cur)} blended, ${pc(lc.gain, 0)} ${num(lc.gain)! >= 0 ? "more" : "fewer"} than the plan.` : "",
      str(lc.note),
    ].filter(Boolean).join(" ");
  }
  const optimisations = [...codeOpt, ...extra.filter((e) => !codeOpt.includes(e))];
  out.optimisations = optimisations;
  out.computed_optimisations = codeOpt;
  out.summary = summary;
  out.least_cost_summary = least;
  out.target_reading = target || str(feas.statement, 2000);

  const md = [
    `# Cost benchmarks and optimisation — ${c.brand}`,
    `_Benchmarks for ${str(c.start_date)} to ${str(c.end_date)} in ${cur}. Own-history figures are measured; competitor pressure is estimated; the seasonal factor and the market prior are assumed ("${str(method.market)}"). No figure here is a quote of a published benchmark._`,
    `## Summary\n${summary}`,
    `## Benchmarks by medium\n${tBench}`,
    bm.some((r) => str(r.role) || str(r.scale_note) || str(r.strategist_note)) ? `### Notes by medium\n${bullets(bm.filter((r) => str(r.role) || str(r.scale_note) || str(r.strategist_note)).map((r) => `**${str(r.medium)}** — ${[str(r.role), str(r.scale_note), str(r.strategist_note)].filter(Boolean).join(" ")}`))}` : "",
    `## What each benchmark rests on\n${tBasis}\n\n${bullets([`Blend: ${str(method.blend)}.`, `Competitor: ${str(method.competitor)}.`, `Season: ${str(method.seasonal)}.`, `Scale: ${str(method.curve)}.`])}`,
    `## Least-cost path\n${least}\n\n${tPath}`,
    `## Forecast\n${tForecast}\n\n_${str(fc.method)}._`,
    `## Is the stated target achievable?\n**${STATUS[str(feas.status)] ?? str(feas.status)}.** ${str(feas.statement, 2000)}${target ? `\n\n${target}` : ""}`,
    `## Optimisations to factor into the plan\n${bullets(optimisations) || "None identified."}`,
    notes.length ? `## Data gaps\n${bullets(notes)}` : "",
  ].filter(Boolean).join("\n\n");

  return { output: out, markdown: md, mode };
}
