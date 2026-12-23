import type { AgentCtx, AgentResult } from "../types";
import { STYLE, asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, money, obj, periodFacts, strList } from "../shared";

type Target = { metric: string; value: number | null; unit: string; by: string; basis: "stated" | "derived" | "proposed" };

/** Numbers the brief actually states, found in code so a model cannot misquote them. */
export function statedTargets(text: string): Target[] {
  const out: Target[] = [];
  const num = (s: string) => {
    const m = s.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(cr|crore|lakh|lac|l|k|m|mn|million)?\b/i);
    if (!m) return null;
    const u = (m[2] ?? "").toLowerCase();
    return parseFloat(m[1]) * (u.startsWith("cr") ? 1e7 : u.startsWith("l") ? 1e5 : u === "k" ? 1e3 : u.startsWith("m") ? 1e6 : 1);
  };
  const push = (metric: string, value: number | null, unit: string) => {
    if (value != null && !out.some((t) => t.metric === metric)) out.push({ metric, value, unit, by: "end of period", basis: "stated" });
  };
  let m: RegExpMatchArray | null;
  if ((m = text.match(/([\d,.]+\s*(?:k|lakh|lac|cr|crore|m|mn|million)?)\s+(?:qualified\s+|new\s+|test[- ]ride\s+|sales\s+|marketing\s+)*(leads|enquiries|inquiries|bookings|registrations|sign[- ]?ups|orders|purchases|installs|downloads|app installs|store visits|walk[- ]?ins|test[- ]rides|demos|appointments)/i))) push(m[2].toLowerCase(), num(m[1]), "count");
  if ((m = text.match(/(?:cpl|cost per lead)[^\d₹$]{0,25}[₹$]?\s*([\d,.]+\s*(?:k)?)/i))) push("CPL ceiling", num(m[1]), "currency");
  if ((m = text.match(/(?:cpa|cost per acquisition|cost per order|cac)[^\d₹$]{0,25}[₹$]?\s*([\d,.]+\s*(?:k)?)/i))) push("CPA ceiling", num(m[1]), "currency");
  if ((m = text.match(/(?:roas)[^\d]{0,15}([\d.]+)\s*x?/i))) push("ROAS", num(m[1]), "x");
  if ((m = text.match(/(?:revenue|sales|gmv)[^\d₹$]{0,20}[₹$]\s*([\d,.]+\s*(?:k|lakh|lac|cr|crore|m|mn|million)?)/i))) push("revenue", num(m[1]), "currency");
  for (const mm of text.matchAll(/(?:lift|increase|grow|raise|improve)\s+([a-z][a-z \-]{2,40}?)\s+by\s+([\d.]+)\s*%/gi)) push(`${mm[1].trim()} lift`, parseFloat(mm[2]), "%");
  for (const mm of text.matchAll(/([\d.]+)\s*%\s+(?:lift|increase|growth|rise|uplift)\s+in\s+([a-z][a-z \-]{2,40})/gi)) push(`${mm[2].trim()} lift`, parseFloat(mm[1]), "%");
  if ((m = text.match(/(?:reach)[^\d]{0,15}([\d,.]+\s*(?:k|lakh|lac|cr|crore|m|mn|million)?)/i))) push("reach", num(m[1]), "people");
  return out;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.budget?.currency || "INR";
  const p = periodFacts(c);
  const past = obj(ctx.prior.past?.output);
  const pastTotals = obj(past.totals);
  const stated = statedTargets(c.objective);
  const outcome = stated.find((t) => t.unit === "count");
  const cap = stated.find((t) => /CPL|CPA/.test(t.metric));
  const total = c.budget?.total || 0;

  // Arithmetic the whole plan hangs on — done here, not by the model.
  const math = {
    budget_total: total || null,
    days: p.days,
    budget_per_day: total && p.days ? total / p.days : null,
    outcome_target: outcome?.value ?? null,
    outcome_name: outcome?.metric ?? null,
    outcomes_per_day_needed: outcome?.value && p.days ? outcome.value / p.days : null,
    implied_cost_per_outcome: outcome?.value && total ? total / outcome.value : null,
    stated_cost_ceiling: cap?.value ?? null,
    budget_needed_at_ceiling: outcome?.value && cap?.value ? outcome.value * cap.value : null,
    past_cpl: past.has_data ? asNum(pastTotals.cpl) : null,
    past_leads_per_day: null as number | null,
    outcomes_at_past_cpl: null as number | null,
  };
  if (math.past_cpl && total) math.outcomes_at_past_cpl = total / math.past_cpl;
  const win = obj(past.window);
  if (past.has_data && win.from && win.to && asNum(pastTotals.leads)) {
    const d = Math.max(1, Math.round((+new Date(String(win.to)) - +new Date(String(win.from))) / 864e5) + 1);
    math.past_leads_per_day = (asNum(pastTotals.leads) as number) / d;
  }
  const checks: string[] = [];
  if (math.implied_cost_per_outcome != null) checks.push(`The budget of ${money(total, cur)} against ${math.outcome_target?.toLocaleString("en-IN")} ${math.outcome_name} allows ${money(math.implied_cost_per_outcome, cur)} per ${math.outcome_name?.replace(/s$/, "")}.`);
  if (math.stated_cost_ceiling != null && math.implied_cost_per_outcome != null)
    checks.push(math.implied_cost_per_outcome <= math.stated_cost_ceiling
      ? `That is within the stated ceiling of ${money(math.stated_cost_ceiling, cur)} — the two numbers in the objective agree, leaving ${money(total - (math.budget_needed_at_ceiling ?? 0), cur)} of headroom at the ceiling.`
      : `That is ABOVE the stated ceiling of ${money(math.stated_cost_ceiling, cur)}: at the ceiling the volume target needs only ${money(math.budget_needed_at_ceiling, cur)}, so the budget exceeds what the ceiling requires — or the volume target is conservative.`);
  if (math.past_cpl != null && math.implied_cost_per_outcome != null)
    checks.push(math.past_cpl <= math.implied_cost_per_outcome
      ? `Measured past cost per lead is ${money(math.past_cpl, cur)}, below the ${money(math.implied_cost_per_outcome, cur)} the plan can afford — at past efficiency the budget buys about ${Math.round(math.outcomes_at_past_cpl ?? 0).toLocaleString("en-IN")}.`
      : `Measured past cost per lead is ${money(math.past_cpl, cur)}, ABOVE the ${money(math.implied_cost_per_outcome, cur)} this target allows: at past efficiency the budget buys about ${Math.round(math.outcomes_at_past_cpl ?? 0).toLocaleString("en-IN")}, ${Math.round((1 - (math.outcomes_at_past_cpl ?? 0) / (math.outcome_target ?? 1)) * 100)}% short. The plan must be ${Math.round((1 - math.implied_cost_per_outcome / math.past_cpl) * 100)}% more efficient than history.`);
  if (math.outcomes_per_day_needed != null) checks.push(`Pace needed: ${math.outcomes_per_day_needed.toFixed(1)} ${math.outcome_name} a day for ${p.days} days${math.past_leads_per_day != null ? ` (history ran at ${math.past_leads_per_day.toFixed(1)} a day)` : ""}.`);
  if (!stated.length) checks.push("The objective states no number. Targets below are proposals to be confirmed, not commitments.");
  ctx.log(`Found ${stated.length} stated target(s); ${checks.length} arithmetic check(s)`);

  const r = await ctx.llm({
    json: true,
    system:
      `${STYLE}\nYou are assessing the campaign objective. It must be read TOGETHER with the campaign period — never separately: pacing, ramp-up/learning time, seasonality inside these exact dates and how much of the period is usable all change what the objective means. ` +
      "The stated targets and the arithmetic have been computed for you — treat them as fixed and do not change any stated number. Where the brief gives no number for something the plan needs, you may PROPOSE one, marked basis 'proposed', only if it follows from the supplied figures; otherwise leave value null. " +
      'Return JSON: {"restated":string (the objective in one precise sentence),"type":"lead_generation"|"sales"|"awareness"|"traffic"|"app"|"local"|"mixed","primary_kpi":string,"secondary_kpis":string[],' +
      '"targets":[{"metric":string,"value":number|null,"unit":string,"by":string,"basis":"stated"|"derived"|"proposed"}],' +
      '"what_success_means":string (2-3 sentences),"success_criteria":string[],"funnel_requirements":[{"stage":"Awareness"|"Consideration"|"Conversion"|"Retention","role":string,"needs":string}],' +
      '"period_reading":{"usable_days_note":string,"phases":[{"name":string,"from":string,"to":string,"focus":string}],"pacing":string},' +
      '"feasibility":{"verdict":"achievable"|"stretch"|"at_risk"|"not_enough_information","reasoning":string},"constraints":string[],"risks":string[],"open_questions":string[],"guidance_for_other_agents":string[]}',
    prompt: clip({
      brief: briefBlock(c), stated_targets_found_in_code: stated, arithmetic: math, arithmetic_checks: checks,
      brand_summary: asStr(obj(ctx.prior.brand?.output).summary, 1500) || "not available",
      category: obj(ctx.prior.brand?.output).category ?? "not available",
      brand_strategy: obj(ctx.prior.brand?.output).strategy ?? "not available",
      past_campaign_totals: past.has_data ? { window: past.window, totals: pastTotals, by_platform: asArr(past.by_platform).slice(0, 8) } : "no past campaign data connected",
      uploaded_documents: ctx.documents.map((d) => ({ file: d.filename, summary: asStr(obj(d.analysis).summary, 900), objectives: obj(d.analysis).objectives, constraints: obj(d.analysis).constraints })),
    }, 30000),
  });

  const j = obj(r?.json);
  const type = ["lead_generation", "sales", "awareness", "traffic", "app", "local", "mixed"].includes(asStr(j.type)) ? asStr(j.type)
    : /lead|enquir|test.?ride|booking|registration|sign.?up/i.test(c.objective) ? "lead_generation" : /sale|revenue|roas|order|purchase/i.test(c.objective) ? "sales" : /aware|reach|recall/i.test(c.objective) ? "awareness" : "mixed";
  // Stated targets always win over anything the model returned for the same metric.
  const modelTargets = asArr(j.targets).map((t) => obj(t)).map((t) => ({ metric: asStr(t.metric, 80), value: asNum(t.value), unit: asStr(t.unit, 20), by: asStr(t.by, 60) || "end of period", basis: (t.basis === "derived" || t.basis === "proposed" ? t.basis : "proposed") as Target["basis"] })).filter((t) => t.metric && !stated.some((s) => s.metric.toLowerCase() === t.metric.toLowerCase()));
  const derived: Target[] = [];
  if (math.implied_cost_per_outcome != null && !cap) derived.push({ metric: `cost per ${math.outcome_name?.replace(/s$/, "")} the budget allows`, value: Math.round(math.implied_cost_per_outcome), unit: "currency", by: "blended, whole period", basis: "derived" });
  if (math.outcomes_per_day_needed != null) derived.push({ metric: `${math.outcome_name} per day`, value: Math.round(math.outcomes_per_day_needed * 10) / 10, unit: "count/day", by: "average", basis: "derived" });
  const targets = [...stated, ...derived, ...modelTargets.filter((t) => !derived.some((d) => d.metric === t.metric))].slice(0, 14);
  const feas = obj(j.feasibility);
  const verdict = ["achievable", "stretch", "at_risk", "not_enough_information"].includes(asStr(feas.verdict)) ? asStr(feas.verdict)
    : math.past_cpl != null && math.implied_cost_per_outcome != null ? (math.past_cpl <= math.implied_cost_per_outcome ? "achievable" : math.past_cpl <= math.implied_cost_per_outcome * 1.3 ? "stretch" : "at_risk") : "not_enough_information";

  const output = {
    restated: asStr(j.restated, 500) || c.objective, type, primary_kpi: asStr(j.primary_kpi, 120) || (outcome ? outcome.metric : type === "awareness" ? "reach" : "conversions"),
    secondary_kpis: strList(j.secondary_kpis, 8), targets, stated_targets: stated, math, checks,
    what_success_means: asStr(j.what_success_means, 900), success_criteria: strList(j.success_criteria, 10),
    funnel_requirements: asArr(j.funnel_requirements).map((x) => obj(x)).map((x) => ({ stage: asStr(x.stage, 20), role: asStr(x.role, 300), needs: asStr(x.needs, 300) })).filter((x) => x.stage).slice(0, 4),
    period_reading: { usable_days_note: asStr(obj(j.period_reading).usable_days_note, 500), pacing: asStr(obj(j.period_reading).pacing, 600),
      phases: asArr(obj(j.period_reading).phases).map((x) => obj(x)).map((x) => ({ name: asStr(x.name, 60), from: asStr(x.from, 12), to: asStr(x.to, 12), focus: asStr(x.focus, 300) })).filter((x) => x.name).slice(0, 6) },
    feasibility: { verdict, reasoning: asStr(feas.reasoning, 900) || checks.join(" ") },
    constraints: strList(j.constraints, 10), risks: strList(j.risks, 10), open_questions: strList(j.open_questions, 10), guidance_for_other_agents: strList(j.guidance_for_other_agents, 10),
    period: p, currency: cur,
  };

  const fmtT = (t: Target) => (t.value == null ? "to be set" : t.unit === "currency" ? money(t.value, cur) : t.unit === "%" ? `${t.value}%` : t.unit === "x" ? `${t.value}x` : `${t.value.toLocaleString("en-IN")}${t.unit.includes("/day") ? " a day" : ""}`);
  const md = [
    `## The objective, precisely\n${output.restated}`,
    output.what_success_means && `**What success means.** ${output.what_success_means}`,
    `## Targets for ${p.start ?? "?"} → ${p.end ?? "?"}${p.days ? ` (${p.days} days)` : ""}\n${mdTable(["Target", "Value", "By", "Basis"], targets.map((t) => [t.metric, fmtT(t), t.by, t.basis]))}`,
    `## The arithmetic\n${bullets(checks)}`,
    `## Feasibility: ${verdict.replace(/_/g, " ")}\n${output.feasibility.reasoning}`,
    output.period_reading.phases.length ? `## Reading the period\n${output.period_reading.usable_days_note}\n\n${mdTable(["Phase", "From", "To", "Focus"], output.period_reading.phases.map((x) => [x.name, x.from, x.to, x.focus]))}\n${output.period_reading.pacing}` : "",
    output.funnel_requirements.length ? `## What each funnel stage must do\n${mdTable(["Stage", "Role in this objective", "What it needs"], output.funnel_requirements.map((x) => [x.stage, x.role, x.needs]))}` : "",
    output.success_criteria.length ? `## Success criteria\n${bullets(output.success_criteria)}` : "",
    output.constraints.length ? `## Constraints\n${bullets(output.constraints)}` : "",
    output.risks.length ? `## Risks\n${bullets(output.risks)}` : "",
    output.open_questions.length ? `## Open questions for the client\n${bullets(output.open_questions)}` : "",
    output.guidance_for_other_agents.length ? `## Guidance to the other agents\n${bullets(output.guidance_for_other_agents)}` : "",
    !r ? "\n> Written from the brief and the computed arithmetic only — no model was available for the strategic reading." : "",
  ].filter(Boolean).join("\n\n");
  return { output, markdown: md, mode: r ? "llm" : "rules" };
}
