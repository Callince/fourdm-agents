import { tx } from "../../db";
import type { Action, AgentCtx, AgentResult, Evidence } from "../types";
import { STYLE, briefBlock, bullets, clip, idGen, mdTable, periodFacts } from "../shared";
import { brandPattern } from "../past/data";
import { RULES, dec, factsOf, groundedText, int, isRec, keepGrounded, num, pc, rec, recs, spc, str, strs, words, type Rec } from "../past/util";

/**
 * Agent 3 — Objective. The objective as written + the brief's targets become an objective tree with a milestone for
 * every campaign month (technical first, content next, authority last), tested in code (python/scm/objective) against
 * the past baseline and the category universe. The model adds the strategist's reading; it never supplies a number.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const period = periodFacts(c);
  const past = rec(ctx.prior.past?.output), brand = rec(ctx.prior.brand?.output);
  const hasPast = !!past.has_data;
  ctx.log(hasPast ? "Baseline: taken from the past assessment (Search Console + GA4)" : ctx.prior.past ? "The past assessment has no data — targets cannot be tested against a baseline" : "The past assessment did not run — there is no baseline");
  ctx.log(num(rec(brand.universe).available_clicks) != null ? "Universe: taken from the brand and category agent" : "No category universe is available from the brand agent");

  // where the named keywords stand today (Search Console, latest 28 days)
  const named = (c.targets?.named_keywords ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 50);
  let namedPos: { keyword: string; position: number | null; clicks: number }[] = [];
  if (named.length && hasPast) {
    try {
      namedPos = await tx([ctx.tenantId], (q) => q.q(
        `select lower(query) keyword, (sum(position * impressions) / nullif(sum(impressions), 0))::float8 position, sum(clicks)::float8 clicks
           from gsc_rows where tenant_id = $1 and search_type = 'web' ${c.is_demo ? "" : "and source <> 'demo'"} and lower(query) = any($2::text[])
            and date > (select max(date) from gsc_rows where tenant_id = $1 and search_type = 'web') - 28 group by 1`, [ctx.tenantId, named]));
    } catch (e) {
      ctx.log(`Could not read the named keywords' positions: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  const season = recs(rec(brand.category).seasonality);
  const out = await ctx.py<Rec>("objective_plan", {
    objective: c.objective, targets: c.targets ?? {}, months: period.months, business_value: c.business_value ?? {}, brand_terms: c.brand_terms, scope: c.scope,
    past: hasPast ? { has_data: true, baseline: past.baseline, monthly: past.monthly, window: past.window, keywords: { striking: rec(past.keywords).striking, low_ctr: rec(past.keywords).low_ctr }, clusters: recs(past.clusters).map((r) => ({ cluster: r.cluster, cvr: r.cvr, clicks_90d: r.clicks_90d })) } : { has_data: false },
    universe: rec(brand.universe), seasonality: season, seasonality_source: season.length === 12 ? `category demand from the brand agent (${str(rec(brand.category).seasonality_basis) || "see its basis"})` : null, named: namedPos,
  }, 120_000);

  const kpis = recs(out.kpis), feas = rec(out.feasibility), prim = rec(out.primary), months = strs(out.months, 60), rampRows = recs(out.ramp);
  const cov = rec(out.coverage);
  const gaps = strs(cov.gaps, 12, 500);
  if (!ctx.prior.brand) gaps.push("The brand and category agent did not run — no universe size or category seasonality was available.");
  const verdict = str(feas.verdict) || "stretching";
  const tested = feas.tested === true;
  const fmtV = (k: Rec, v: unknown) => (num(v) == null ? "—" : k.key === "sov_pct" ? `${dec(v, 1)}%` : int(v));
  const codeReasons = strs(feas.reasons, 14, 700), codeNeed = strs(feas.would_need, 14, 700), codeSecondary = strs(out.secondary, 10, 400), codeGuard = strs(out.guardrails, 10, 400);

  const tTree = mdTable(["KPI", "Baseline", "Target", "Unit", "Target read as", "Basis of baseline", "Verdict"],
    kpis.map((k) => [str(k.kpi), fmtV(k, k.baseline), fmtV(k, k.target), str(k.unit), str(k.target_reading, 160), str(k.basis), str(k.verdict) || "not tested"]));
  const withMonths = kpis.filter((k) => recs(k.monthly).length);
  const tMonths = months.length && withMonths.length
    ? mdTable(["Month", "Uplift in place", ...withMonths.map((k) => str(k.kpi))], months.map((m, i) => [m, pc(rampRows[i]?.share, 0), ...withMonths.map((k) => fmtV(k, recs(k.monthly)[i]?.target))]))
    : "";

  const prompt = [
    `BRIEF\n${clip(briefBlock(c), 3500)}`,
    `PERIOD: ${period.start ?? "not set"} to ${period.end ?? "not set"} — ${months.length} campaign months.`,
    `OBJECTIVE TREE (computed)\n${tTree}`,
    tMonths && `MONTHLY MILESTONES (computed; ramp is a planning assumption: technical first, content next, authority last)\n${tMonths}`,
    `FEASIBILITY (computed): ${tested ? verdict : "NOT TESTED — no baseline"}\nReasons:\n${bullets(codeReasons)}\nWhat would have to be true:\n${bullets(codeNeed)}`,
    `SECONDARY\n${bullets(codeSecondary) || "none"}`,
    `GUARDRAILS\n${bullets(codeGuard)}`,
    `ASSUMPTIONS\n${bullets(strs(out.assumptions, 10, 500))}`,
    gaps.length ? `GAPS\n${bullets(gaps)}` : "",
    `Return JSON with exactly these keys:
{"context": "130-180 words: what this objective really asks for once it is read together with the campaign period, the baseline and the category — and what the campaign must therefore prioritise",
 "verdict_reading": "60-100 words explaining the computed verdict in plain language (do not change the verdict)",
 "would_need": ["3-6 conditions that would have to be true for the objective to be met, each tied to a figure above"],
 "risks": ["3-5 risks to the objective specific to this brand and period"],
 "guardrails": ["0-3 further guardrails specific to this brand (no numbers unless they are in the tables)"]}`,
  ].filter(Boolean).join("\n\n");

  ctx.log("Asking the model to read the computed objective tree (it writes context and conditions, never a number)");
  const res = await ctx.llm({ json: true, system: `${STYLE}\nYou are setting the objective of an SEO campaign. The targets, milestones and feasibility verdict are computed in code and are final.\n${RULES}`, prompt });
  const j = res && isRec(res.json) ? res.json : null;
  const facts = factsOf(prompt);
  let mode: "llm" | "rules" = "rules";
  let context = "", reading = "", risks: string[] = [], need = codeNeed, guard = codeGuard;
  if (j) {
    context = groundedText(ctx, typeof j.context === "string" ? str(j.context, 2400) : "", facts, "the context");
    if (words(context) < 40) context = "";
    reading = groundedText(ctx, typeof j.verdict_reading === "string" ? str(j.verdict_reading, 1400) : "", facts, "the verdict reading");
    if (words(reading) < 15 || /\b(achievable|stretching|not realistic)\b/i.test(reading) && !new RegExp(verdict, "i").test(reading)) reading = "";
    risks = keepGrounded(ctx, strs(j.risks, 6), facts, "risks");
    const wn = keepGrounded(ctx, strs(j.would_need, 8), facts, "conditions");
    if (wn.length >= 2) need = [...codeNeed.slice(0, 4), ...wn].slice(0, 9);
    guard = [...codeGuard, ...keepGrounded(ctx, strs(j.guardrails, 3), facts, "guardrails")];
    if (context || reading || risks.length >= 2) mode = "llm";
  }
  if (!context) {
    context = [
      `The brief asks: “${(c.objective || "no objective was written").replace(/\.$/, "")}”.`,
      months.length ? `The campaign runs ${months.length} months (${months[0]} to ${months[months.length - 1]}), which decides what is possible: technical fixes show within weeks, new and improved content needs two to four months to rank, and authority built through links shows last.` : "The brief has no campaign dates, so the objective cannot be read against a period.",
      prim.kpi ? `The primary measure is ${str(prim.kpi).toLowerCase()}: ${num(prim.baseline) != null ? `${int(prim.baseline)} ${str(prim.unit)} today` : "no baseline is available"}${num(prim.target) != null ? `, with a target of ${int(prim.target)} (${str(prim.target_reading, 160)})` : ", with no numeric target"}.` : "",
      tested ? `Tested against the baseline${num(rec(feas.checks).universe_available_clicks) != null ? " and the category universe" : ""}, the objective is ${verdict}.` : "It has not been tested, because there is no baseline to test it against.",
      kpis.length > 1 ? `${kpis.length - 1} further KPI${kpis.length > 2 ? "s are" : " is"} tracked alongside it, and the guardrails below protect what the brand already earns.` : "",
    ].filter(Boolean).join(" ");
  }
  if (!reading) reading = tested ? (verdict === "achievable" ? "The targets sit within what the brand's own history and its striking-distance keywords can supply in the period." : verdict === "stretching" ? "The targets are beyond what the current trajectory delivers but within reach if the conditions below hold; they should be treated as the upper case, with the milestones reviewed monthly." : "On the stored data the targets cannot be reached in the period: the growth required is several times anything the brand has achieved before and more than its quick wins can supply. The target or the period should be re-based before the plan is signed off.") : "No verdict can be given without a baseline; ‘stretching’ is recorded only because the field needs a value.";
  if (!risks.length) {
    risks = [
      "Rankings depend on competitors and on algorithm updates during the period — milestones are targets, not promises.",
      c.platform?.content_per_month != null || c.platform?.dev_hours_per_month != null ? `Capacity: the brief allows ${int(c.platform?.content_per_month)} content pieces and ${int(c.platform?.dev_hours_per_month)} developer hours a month; if the plan needs more, the milestones slip.` : "The brief states no content or developer capacity, so the milestones assume the work is done on time.",
      "Search Console data arrives two to three days late and hides some queries, so month-end figures settle a few days into the next month.",
    ];
  }
  feas.would_need = need;
  feas.verdict_reading = reading;
  out.feasibility = feas;
  out.guardrails = guard;
  out.context = context;
  out.risks = risks;
  out.narrative_mode = mode;

  // ───────────── actions + evidence ─────────────
  const eid = idGen("OE"), aid = idGen("O");
  const evidence: Evidence[] = [];
  const ev = (kind: Evidence["kind"], ref: string, note: string) => { const id = eid(); evidence.push({ id, kind, ref, note }); return id; };
  const eBrief = ev("doc", "campaign brief: objective, targets, period", `Objective as written; targets ${JSON.stringify(c.targets ?? {}).slice(0, 200)}`);
  const eBase = hasPast ? ev("computed", "past agent → baseline (average of the last complete months)", `Months ${strs(rec(past.baseline).months).join(", ")}`) : null;
  const eUni = num(rec(brand.universe).available_clicks) != null ? ev("keyword", "brand agent → universe", `Available clicks ${int(rec(brand.universe).available_clicks)} a month (${str(rec(brand.universe).basis)})`) : null;
  const eNamed = namedPos.length ? ev("gsc", "gsc_rows, latest 28 days, named keywords", namedPos.map((n) => `${n.keyword}: position ${dec(n.position)}`).join("; ").slice(0, 300)) : null;
  const ids = (...x: (string | null)[]) => x.filter((v): v is string => !!v);
  const actions: Action[] = [];
  const bp = brandPattern(c.brand_terms);
  const regex = c.brand_terms.length ? c.brand_terms.map((t) => t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") : null;
  void bp;
  actions.push({
    id: aid(), title: "Set up the monthly milestone review for the objective's KPIs",
    detail: `The objective is tracked on ${kpis.map((k) => str(k.kpi).toLowerCase()).join(", ") || "its KPIs"} with a milestone for each of the ${months.length} campaign months. Each must be read the same way every month, from the same source.`,
    how_to: [
      regex ? `1. Search Console → Performance → Search results → + New → Query → Custom (regex) → “Doesn't match regex” → paste: ${regex} — this is the non-brand view; note clicks for the calendar month.` : "1. Add the brand-name variants to the brief so non-brand clicks can be separated; until then all clicks are counted as non-brand.",
      "2. GA4 → Reports → Acquisition → Traffic acquisition → filter ‘Session default channel group’ exactly matches ‘Organic Search’ → note sessions and key events for the calendar month.",
      "3. Enter the month's actuals beside the milestone table in this document (the live dashboard does this automatically once the campaign is live).",
      "4. Wait until the 4th of the following month before closing a month: Search Console data arrives two to three days late.",
      "5. If a KPI is more than 15% under its milestone two months running, raise it with the campaign lead and re-run the objective agent.",
    ].join("\n"),
    workstream: "tracking", owner: "seo", effort_hours: 2, impact: null, priority: 1, evidence_ids: ids(eBrief, eBase),
  });
  if (tested && verdict !== "achievable") {
    const p = kpis.find((k) => k.key === prim.key) ?? {};
    const sup = num(p.quick_win_supply_per_month), bau = num(p.final_month_bau);
    actions.push({
      id: aid(), title: verdict === "not realistic" ? "Re-base the target or extend the period before the plan is signed off" : "Agree the stretch target and its conditions with the client",
      detail: `${str(prim.kpi)}: the target needs ${int(p.final_month_target)} in the final month against ${int(bau)} business-as-usual (${spc(p.required_growth)}).${sup != null ? ` Keywords already in positions 4-20 and under-clicked page-one keywords can supply about ${int(sup)} a month at most (estimated).` : ""} Verdict: ${verdict}.`,
      how_to: [
        "1. Share the feasibility section of this document with the client: the computed reasons and the list of what would have to be true.",
        sup != null && bau != null ? `2. Offer a reference case built from the brand's own data: business-as-usual plus 60% of the quick-win supply = about ${int(bau + 0.6 * sup)} ${str(p.unit)} by the final month (an estimate, not a promise).` : "2. Offer a reference case based on the brand's best past change over a span of the same length.",
        "3. Agree one of: a lower target for this period, a longer period for the same target, or more capacity (content pieces and developer hours per month) — and record which.",
        "4. Update the targets or dates in the brief and re-run this agent so every downstream agent plans against the agreed figure.",
      ].join("\n"),
      workstream: "tracking", owner: "seo", effort_hours: 2,
      impact: sup != null && bau != null ? { metric: `${str(p.unit)} — reference case by the final month`, value: Math.round(bau + 0.6 * sup), low: Math.round(bau), high: Math.round(bau + sup), basis: "estimated" } : null,
      priority: 1, evidence_ids: ids(eBrief, eBase, eUni, eNamed),
    });
  }
  if (!tested) {
    actions.push({
      id: aid(), title: "Connect Search Console and GA4 so the objective can be tested",
      detail: "There is no baseline: the targets in the brief are restated here but cannot be compared with current performance, broken into realistic monthly steps or judged achievable.",
      how_to: "1. Open Connect accounts and connect Google Search Console and GA4 for the brand site (windsor.ai or a direct Google login).\n2. Pull the data — Search Console returns up to 16 months.\n3. Re-run the past assessment, then this agent: baselines, milestones and the feasibility verdict will fill in.",
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 1, evidence_ids: ids(eBrief),
    });
  }
  if (!kpis.some((k) => num(k.target) != null)) {
    actions.push({
      id: aid(), title: "Put a number on the objective",
      detail: "The brief carries no numeric target and the objective names no percentage, so success cannot be measured.",
      how_to: "1. With the client, choose the primary KPI (non-brand clicks, organic sessions, leads, sales or revenue).\n2. Enter its target in the brief (Targets) and say whether it is a monthly figure by the end of the campaign or a total for the period.\n3. Re-run this agent.",
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 1, evidence_ids: ids(eBrief),
    });
  }
  out.actions = actions;
  out.evidence = evidence;
  out.coverage = { sources: [...strs(cov.sources, 8, 300), "campaign brief"], gaps };

  const md = [
    `# Objective of the SEO campaign — ${c.brand}`,
    `> ${c.objective || "No objective was written in the brief."}`,
    `_Period: ${period.start ?? "not set"} to ${period.end ?? "not set"} (${months.length} campaign months). Baselines are observed (Search Console / GA4, from the past assessment); the monthly ramp is a planning assumption; share-of-voice figures are third-party estimates._`,
    `## What the objective asks for\n${context}`,
    `## Objective tree\n${tTree}\n${bullets(kpis.map((k) => `**${str(k.kpi)}** is measured as: ${str(k.measure, 300)}.${k.target_source ? ` Target from: ${str(k.target_source, 120)}.` : ""}`))}`,
    tMonths ? `## Monthly milestones\n${tMonths}\n_“Uplift in place” is the share of the planned gain assumed to have landed by that month: technical fixes first (months 1–${Math.max(1, Math.round(months.length * 0.34))}), content next, authority last. Seasonality: ${recs(out.seasonality_used).length ? "applied by calendar month" : "not applied"}._` : "## Monthly milestones\nNot available — the brief has no campaign dates or no target to break down.",
    `## Is it achievable in the period?\n**Verdict: ${tested ? verdict : "not tested"}.** ${reading}\n\n${bullets(codeReasons.slice(0, 8))}`,
    `## What would have to be true\n${bullets(need.slice(0, 7))}`,
    `## Primary, secondary and guardrails\n**Primary:** ${prim.kpi ? `${str(prim.kpi)} — baseline ${num(prim.baseline) != null ? `${int(prim.baseline)} ${str(prim.unit)}` : "not available"} → target ${num(prim.target) != null ? `${int(prim.target)} (${str(prim.target_reading, 160)})` : "not set"}` : "not set"}.\n\n**Secondary**\n\n${bullets(codeSecondary) || "None."}\n\n**Guardrails**\n\n${bullets(guard.slice(0, 7))}`,
    `## Risks\n${bullets(risks.slice(0, 5))}`,
    `## Assumptions\n${bullets(strs(out.assumptions, 8, 500))}`,
    gaps.length ? `## What could not be tested\n${bullets(gaps.slice(0, 5))}` : "",
  ].filter(Boolean).join("\n\n");
  return { output: out, markdown: md, mode };
}
