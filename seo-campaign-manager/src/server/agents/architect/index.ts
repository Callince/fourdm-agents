import { gatherActions } from "../../plan/actions";
import { capacityOf, planMonths, saveWorkItems } from "../../plan";
import { buildPlan, WS_KPI, WS_LABEL, WS_LAG, type Ranked } from "../../plan/sequence";
import { asArr, asNum, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE, strList } from "../shared";
import type { Action, AgentCtx, AgentResult, Evidence } from "../types";

/**
 * Agent 20 — SEO campaign architect. Gathers every upstream action, removes duplicates, organises them into workstreams,
 * sequences them by month and sizes the plan to the capacity in the brief. CODE owns the sequencing, the sums and the
 * capacity maths (src/server/plan/sequence.ts); a model may only word the strategy and the risks.
 */
const mon = (m: string) => (m ? new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const h1 = (v: number | null | undefined) => (v == null ? "—" : (Math.round(v * 10) / 10).toLocaleString("en-IN"));

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const { months, assumed } = planMonths(c);
  const capacity = capacityOf(c);
  const actions = gatherActions(ctx.prior, ["architect", "tracking", "auditor"]);
  const fc = obj(ctx.prior.forecast?.output);
  const ranked = asArr(fc.ranked_actions).map(obj).filter((r) => asStr(r.agent) && asStr(r.action_id)).map((r): Ranked => ({
    agent: asStr(r.agent), action_id: asStr(r.action_id), score: asNum(r.score), effort_hours: asNum(r.effort_hours) ?? 4,
    impact: r.impact && typeof r.impact === "object" && asStr(obj(r.impact).metric) ? { metric: asStr(obj(r.impact).metric, 80), value: asNum(obj(r.impact).value), low: asNum(obj(r.impact).low), high: asNum(obj(r.impact).high), basis: (asStr(obj(r.impact).basis) || "estimated") as "observed" | "estimated" | "assumed" } : null,
  }));
  const intents = new Map(asArr(obj(ctx.prior.keywords?.output).portfolio).map(obj).filter((r) => asStr(r.keyword)).map((r) => [asStr(r.keyword).toLowerCase(), asStr(r.intent).toLowerCase()]));
  const agents = [...new Set(actions.map((a) => a.agent))];
  ctx.log(`${actions.length} action(s) from ${agents.length} agent(s); capacity in the brief: ${capacity.content_per_month ?? "not given"} content piece(s) and ${capacity.dev_hours_per_month ?? "not given"} developer hour(s) a month; ${months.length} month(s)${assumed ? " (no period in the brief — six months from today assumed)" : ""}`);

  const plan = buildPlan({ actions, ranked, months, capacity, intents });
  await saveWorkItems(ctx.tenantId, c.id, plan.items);
  const fit = plan.items.filter((i) => i.fits_capacity), extra = plan.items.filter((i) => !i.fits_capacity);
  ctx.log(`${plan.merged.length} duplicate(s) merged; ${fit.length} item(s) fit the capacity, ${extra.length} do not; work plan saved (${plan.items.length} rows)`);

  // ── measurement plan: which metric proves each workstream, and when it should start to show ──
  const measurement = plan.workstreams.filter((w) => w.items).map((w) => {
    const first = fit.filter((i) => i.workstream === w.workstream).map((i) => months.indexOf(i.start_month)).filter((x) => x >= 0).sort((a, b) => a - b)[0] ?? 0;
    const at = first + WS_LAG[w.workstream];
    return { workstream: w.workstream, label: w.label, metric: WS_KPI[w.workstream], shows_by: at < months.length ? months[at] : `after the period (about ${at - months.length + 1} month(s) past ${months[months.length - 1] ?? "the end"})`, lag_months: WS_LAG[w.workstream], months_past_period: Math.max(0, at - months.length + 1), lag_basis: "assumed" as const,
      where: w.workstream === "tracking" ? "Live dashboard · data freshness and ML panel" : `Live dashboard · ${w.workstream === "authority" ? "backlink growth" : w.workstream === "ai" ? "AI visibility by engine" : w.workstream === "local" ? "location scorecard" : w.workstream === "technical" ? "technical health" : w.workstream === "conversion" ? "SEO to Sales" : "keyword status board and objective tracker"}` };
  });

  // ── risks (computed facts first; the model may add wording) ──
  const g = obj(fc.gap_to_objective);
  const redirects = plan.items.filter((i) => /redirect|migrat|url change/i.test(i.title)).length;
  const changelog = asArr(obj(ctx.prior.algorithms?.output).changelog).map(obj).slice(0, 1)[0];
  const risks = [
    extra.length ? `Capacity: ${extra.length} item(s) the objective needs do not fit the ${capacity.dev_hours_per_month ?? "unstated"} developer hours and ${capacity.content_per_month ?? "unstated"} content pieces a month. Fitting everything inside the period would need about ${plan.capacity.would_need.dev_hours_per_month} developer hours and ${plan.capacity.would_need.content_per_month} content pieces a month.` : "",
    plan.capacity.not_given.length ? `The brief gives no figure for ${plan.capacity.not_given.join(" or ")} — that part of the plan is not capacity-checked.` : "",
    asNum(g.gap) != null && (asNum(g.gap) as number) > 0 ? `Objective: the forecast's central case for “${asStr(g.kpi)}” is short of the target (${asStr(g.verdict)}); see the Forecast report for what would close it.` : "",
    redirects ? `${redirects} item(s) change URLs or add redirects — rankings can dip for two to four weeks after such changes. Guardrail: change one template at a time and watch the keyword status board before the next.` : "",
    `Algorithm updates: a core update during the period can move many keywords at once${changelog ? ` (latest on record: ${asStr(changelog.title, 120)}, ${asStr(changelog.date, 20)})` : ""}. Guardrail: the daily change log raises an alert; re-run the Keyword analyser after any confirmed update.`,
    "Loss of existing rankings while pages are rewritten. Guardrail: keep the URL, keep the passages that already rank (the past-performance report lists them), and compare positions in the 30-day window after each rewrite.",
    assumed ? "The brief has no campaign period, so a six-month plan from today is assumed." : "",
    !ctx.prior.forecast ? "The Forecast agent has no finished run — items are ordered by priority only, without impact-per-hour scores." : "",
  ].filter(Boolean);

  const ev = idGen("AE"), ac = idGen("A");
  const eCap = ev(), eAct = ev();
  const evidence: Evidence[] = [
    { id: eCap, kind: "doc", ref: "campaign brief: platform.content_per_month, platform.dev_hours_per_month", note: `${capacity.content_per_month ?? "not given"} content piece(s), ${capacity.dev_hours_per_month ?? "not given"} developer hour(s) a month` },
    { id: eAct, kind: "computed", ref: "agent_runs.output.actions of every finished agent", note: `${actions.length} action(s) from ${agents.join(", ") || "no agent"}` },
  ];
  const own: Action[] = [];
  if (extra.length)
    own.push({ id: ac(), title: "Decide how the work beyond capacity gets done", detail: `${extra.length} item(s) (${h1(plan.capacity.extra_dev_hours)} developer hours, ${plan.capacity.extra_content_items} content piece(s)) do not fit the capacity in the brief.`,
      how_to: `Open Work plan & reports → “Beyond capacity”. For each item choose one: add capacity (about ${plan.capacity.would_need.dev_hours_per_month} developer hours and ${plan.capacity.would_need.content_per_month} content pieces a month would fit everything), extend the period, or accept the smaller plan. Update the capacity in the brief and re-run the Campaign architect so the plan is re-sequenced.`,
      workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 2, journey_stage: "retention", evidence_ids: [eCap, eAct] });

  const output = {
    workstreams: plan.workstreams, months: plan.months, capacity: plan.capacity, measurement, risks, items: plan.items.length,
    merged: plan.merged, phases: (["unblock", "quick win", "long lead", "build"] as const).map((p) => ({ phase: p, items: fit.filter((i) => i.phase === p).length, effort_hours: Math.round(fit.filter((i) => i.phase === p).reduce((s, i) => s + i.effort_hours, 0) * 10) / 10 })),
    by_owner: ["developer", "writer", "seo", "pr", "designer"].map((o) => ({ owner: o, items: fit.filter((i) => i.owner === o).length, effort_hours: Math.round(fit.filter((i) => i.owner === o).reduce((s, i) => s + i.effort_hours, 0) * 10) / 10 })).filter((x) => x.items),
    by_stage: [...new Set(fit.map((i) => i.journey_stage))].map((st) => ({ stage: st, items: fit.filter((i) => i.journey_stage === st).length })),
    totals: { fit_items: fit.length, extra_items: extra.length, fit_hours: Math.round(fit.reduce((s, i) => s + i.effort_hours, 0) * 10) / 10, extra_hours: Math.round(extra.reduce((s, i) => s + i.effort_hours, 0) * 10) / 10, agents: agents.length, actions_in: actions.length },
    beyond_capacity: extra.slice(0, 60).map((i) => ({ agent: i.agent, action_id: i.action_id, title: i.title, owner: i.owner, effort_hours: i.effort_hours, priority: i.priority, why: i.why_not_fit ?? "" })),
    // The rows the document prints month by month (the full list is in work_items / the work plan page).
    first_by_month: months.slice(0, 12).map((m) => ({ month: m, items: fit.filter((i) => i.start_month === m).slice(0, 3).map((i) => ({ agent: i.agent, action_id: i.action_id, title: i.title, phase: i.phase, owner: i.owner, effort_hours: i.effort_hours, page: i.page, depends_on: i.depends_on, kpi_target: i.kpi_target })) })),
    months_assumed: assumed, strategy: "", actions: own, evidence,
    coverage: { sources: [`actions of ${agents.length} agent(s)`, ctx.prior.forecast ? "forecast ranking" : "", "campaign brief (period, capacity)"].filter(Boolean),
      gaps: [!actions.length ? "No upstream agent returned an action — the plan is empty." : "", !ctx.prior.forecast ? "No forecast ranking — ordered by priority only." : "", ...plan.capacity.not_given.map((x) => `The brief does not state ${x}.`)].filter(Boolean) },
  };

  const facts = {
    capacity: plan.capacity, workstreams: plan.workstreams, months: plan.months.map((m) => ({ month: m.month, items: m.items, hours: m.effort_hours, dev_hours: m.dev_hours, content_items: m.content_items })), phases: output.phases,
    first_items: fit.slice(0, 25).map((i) => ({ id: `${i.agent} ${i.action_id}`, title: i.title, phase: i.phase, month: i.start_month, owner: i.owner, hours: i.effort_hours })), beyond_capacity: output.beyond_capacity.slice(0, 15), risks, forecast_gap: fc.gap_to_objective ?? null,
  };
  const llm = actions.length ? await ctx.llm({
    system: `${STYLE}\nYou are the campaign architect explaining a plan that code has already sequenced and sized. Do NOT re-order, add or remove items and do not change any number. Reply with JSON: {"strategy": string (2-3 paragraphs: the logic of the sequence for this brand and objective), "workstream_notes": {<workstream>: string}, "extra_risks": string[] (0-3, specific to this brand)}.`,
    prompt: `Brief:\n${clip(briefBlock(c), 3000)}\n\nThe plan as computed:\n${clip(facts, 14000, 30)}`, json: true,
  }) : null;
  let strategy = "", notes: Record<string, string> = {};
  if (llm) {
    try {
      const j = obj(JSON.parse(llm.text.replace(/^```(?:json)?|```$/g, "").trim()));
      strategy = asStr(j.strategy, 3000);
      notes = Object.fromEntries(Object.entries(obj(j.workstream_notes)).map(([k, v]) => [k, asStr(v, 600)]).filter(([, v]) => v));
      for (const r of strList(j.extra_risks, 3, 500)) risks.push(r);
    } catch {
      ctx.log("The model's reply was not usable JSON — the strategy is written from the computed plan.");
    }
  }
  const mode: "llm" | "rules" = llm && strategy ? "llm" : "rules";
  if (!strategy) {
    const ph = Object.fromEntries(output.phases.map((p) => [p.phase, p]));
    strategy = actions.length
      ? `The plan runs over ${months.length} month(s), ${mon(months[0])} to ${mon(months[months.length - 1])}, and holds ${fit.length} item(s) (${h1(output.totals.fit_hours)} hours) inside the team's capacity. ` +
        `It opens with ${ph.unblock?.items ?? 0} fix(es) that unblock everything else — crawling, indexing, tracking and URL decisions — because no content or link work pays back on a page search engines cannot read properly. ` +
        `${ph["quick win"]?.items ?? 0} quick win(s) of three hours or less follow, so movement shows early. ${ph["long lead"]?.items ?? 0} long-lead item(s) — link earning, AI visibility, location work and new pages — start early because their effect arrives months after the work. The remaining ${ph.build?.items ?? 0} item(s) fill the capacity left in each month, in order of priority and impact per hour.` +
        (extra.length ? `\n\n${extra.length} further item(s) are needed for the objective but do not fit the capacity in the brief; they are listed separately rather than dropped.` : "\n\nEvery item fits the capacity in the brief.")
      : "No upstream agent returned an action, so there is nothing to sequence yet. Run the builder through the analysis agents first.";
  }
  output.strategy = strategy;
  output.risks = risks;

  const md = [
    `# SEO campaign plan — ${c.brand}`,
    strategy,
    `## Capacity`,
    mdTable(["", "In the brief", "Needed to fit everything"], [["Developer hours a month", capacity.dev_hours_per_month ?? "not given", plan.capacity.would_need.dev_hours_per_month], ["Content pieces a month", capacity.content_per_month ?? "not given", plan.capacity.would_need.content_per_month]]),
    `${fit.length} of ${plan.items.length} item(s) fit${extra.length ? `; ${extra.length} do not (${h1(plan.capacity.extra_dev_hours)} developer hours and ${plan.capacity.extra_content_items} content piece(s) over)` : ""}. ${plan.merged.length} duplicate recommendation(s) from different agents were merged. Seats the brief gives no capacity for (SEO, PR, design) are spread evenly across the months.`,
    `## Workstreams`,
    mdTable(["Workstream", "Items", "Hours", "Proves it is working", "Beyond capacity"], plan.workstreams.map((w) => [w.label, w.items, h1(w.effort_hours), w.kpi, w.extra_items || "—"])),
    Object.keys(notes).length ? bullets(Object.entries(notes).map(([k, v]) => `**${WS_LABEL[k as keyof typeof WS_LABEL] ?? k}** — ${v}`)) : "",
    `## Month by month`,
    mdTable(["Month", "Items starting", "Hours", "Developer hours", "of capacity", "Content pieces", "of capacity"], plan.months.map((m) => [mon(m.month), m.items, h1(m.effort_hours), h1(m.dev_hours), m.capacity_hours ?? "not given", m.content_items, m.content_capacity ?? "not given"])),
    ...output.first_by_month.map((m) => m.items.length
      ? `### ${mon(m.month)} — first ${m.items.length} of ${plan.months.find((x) => x.month === m.month)?.items ?? m.items.length}\n${mdTable(["Item", "Phase", "Owner", "Hours", "Depends on"], m.items.map((i) => [`${i.agent} ${i.action_id} — ${i.title.slice(0, 70)}`, i.phase, i.owner, h1(i.effort_hours), i.depends_on || "—"]))}`
      : ""),
    extra.length ? `## Needed for the objective, beyond capacity\n${mdTable(["Item", "Owner", "Hours", "Priority"], output.beyond_capacity.slice(0, 8).map((i) => [`${i.agent} ${i.action_id} — ${i.title.slice(0, 70)}`, i.owner, h1(i.effort_hours), i.priority]))}` : "",
    `## Measurement plan`,
    mdTable(["Workstream", "Metric", "Should start to show by", "Where"], measurement.map((m) => [m.label, m.metric, /^\d{4}-\d{2}$/.test(m.shows_by) ? mon(m.shows_by) : m.shows_by, m.where])),
    `The "shows by" months use assumed lags between the work and the metric moving (technical and architecture one month, content two, links three); they are checkpoints, not promises.`,
    `## Risks and guardrails\n${bullets(risks)}`,
    `The app only recommends. Every item is carried out by a person from the change document; marking an item done on the work plan records progress and changes nothing on the site.`,
  ].filter(Boolean).join("\n\n");

  return { output, markdown: md, mode };
}
