import { OBJECTIVES, windowDays } from "@/lib/audit";
import { parseJson } from "../../llm";
import type { Cell } from "../../cells";
import { asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE, strList } from "../shared";
import { AGENT_META, type AgentCtx, type AgentResult, type Action, type Evidence, type Gate, type GateCheck } from "../types";

/**
 * S0 · Brief and brand understanding.
 * The intake is validated first (hard gate: nothing downstream can be judged without an objective and a window).
 * Then a LIGHT brand excavation — product truth, price tier, audience, brand tension, category dynamics — read from
 * the brief and the uploaded documents by the model; when no model is available the same five fields are filled from
 * the brief alone and say so (`basis: "brief"`). Finally: what the brief is missing, and what each gap costs the measurement.
 */
const MIN_DAYS = 14;
type Understanding = { product_truth: string; price_tier: string; audience: string; tension: string; category_dynamics: string[]; basis: "model" | "brief" };

/** A model sentence may only carry digits that are already in the brief (a model name like "S2", a year the client wrote). */
function digitsOk(text: string, allowed: string): boolean {
  const nums = text.match(/\d[\d,.]*\d|\d/g) ?? [];
  return nums.every((n) => allowed.includes(n));
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, cur = ctx.currency;
  const days = windowDays(c);
  const today = new Date().toISOString().slice(0, 10);
  const objective = OBJECTIVES.find((o) => o.key === c.objective_type);

  // ── the gate ──
  const checks: GateCheck[] = [
    { check: "Objective type is set", passed: !!objective, value: c.objective_type || null },
    { check: "Measurement window has a start and an end", passed: !!c.start_date && !!c.end_date, value: c.start_date && c.end_date ? `${c.start_date} → ${c.end_date}` : null },
    { check: "The window ends on or after it starts", passed: !!c.start_date && !!c.end_date && c.end_date >= c.start_date },
    { check: `The window is at least ${MIN_DAYS} days`, passed: days != null && days >= MIN_DAYS, value: days, limit: MIN_DAYS },
    { check: "The window is not in the future", passed: !!c.end_date && c.end_date <= today, value: c.end_date, limit: today },
  ];
  const failed = checks.find((k) => !k.passed);
  const reason = !failed ? "" :
    !objective ? "The brief has no objective type. Open the brief, choose what the campaigns were for (leads, sales, awareness or app installs) and run the brief again — every index is weighted by it."
    : !c.start_date || !c.end_date ? "The measurement window is not set. Open the brief, enter the first and last day of the period to measure, and run the brief again."
    : c.end_date < c.start_date ? `The measurement window ends (${c.end_date}) before it starts (${c.start_date}). Correct the dates on the brief and run the brief again.`
    : days != null && days < MIN_DAYS ? `The measurement window is ${days} day${days === 1 ? "" : "s"} long. A brief needs at least ${MIN_DAYS} days of delivery to judge anything; widen the window on the brief and run again.`
    : `The measurement window ends on ${c.end_date}, which is in the future. Set the end date to a day that has already passed (today is ${today}) and run the brief again.`;
  const gate: Gate = { name: AGENT_META.brief.gate, passed: !failed, hard: true, reason, checks };

  // ── the intake, exactly as the brief has it ──
  const competitors = c.competitors.map((x) => ({ name: x.name, url: x.url ?? "", url_basis: x.url_basis ?? (x.url ? "given" : "not_given") }));
  const intake = {
    brand: c.brand, category: c.category, geography: c.geography, objective_type: c.objective_type, objective: c.objective,
    window: { start: c.start_date, end: c.end_date, days }, budget: { text: c.budget_text, total: c.budget?.total ?? null, currency: cur, monthly: c.budget?.monthly ?? [] },
    competitors, kpis_promised: c.kpis_promised ?? [], audit_question: c.audit_question,
    brand_url: c.brand_url, landing_pages: c.landing_urls ?? [], platforms: c.platforms ?? [], business_value: c.business_value ?? {}, next_campaign: c.next_campaign ?? {}, depth: c.depth, modelled_ok: c.modelled_ok,
  };

  // ── the numbers register ──
  const cells: Cell[] = [];
  if (days != null) cells.push({ id: "S0.window.days", label: "Measurement window length", value: days, unit: "days", source: "brief" });
  if (c.budget?.total != null) cells.push({ id: "S0.budget.total", label: "Planned spend in the window", value: c.budget.total, unit: "currency", source: "brief" });
  if (c.business_value?.aov != null) cells.push({ id: "S0.value.aov", label: "Average order value", value: c.business_value.aov, unit: "currency", source: "brief" });
  if (c.business_value?.lead_value != null) cells.push({ id: "S0.value.lead", label: "Value of a lead", value: c.business_value.lead_value, unit: "currency", source: "brief" });
  if (c.business_value?.lead_to_sale_pct != null) cells.push({ id: "S0.value.lead_to_sale", label: "Lead-to-sale rate", value: c.business_value.lead_to_sale_pct, unit: "pct", source: "brief" });
  if (c.next_campaign?.budget != null) cells.push({ id: "S0.next.budget", label: "Next campaign's budget", value: c.next_campaign.budget, unit: "currency", source: "brief" });
  // The client's own words carry figures ("under ₹1,400"): they are registered as text cells and quoted by token, never retyped.
  if (c.objective?.trim()) cells.push({ id: "S0.text.objective", label: "Objective, as written in the brief", text: c.objective.trim(), display: c.objective.trim(), source: "brief" });
  if (c.audit_question?.trim()) cells.push({ id: "S0.text.audit_question", label: "The measurement question", text: c.audit_question.trim(), display: c.audit_question.trim(), source: "brief" });
  if (c.budget_text?.trim()) cells.push({ id: "S0.text.budget", label: "Planned spend, as typed", text: c.budget_text.trim(), display: c.budget_text.trim(), source: "brief" });
  cells.push({ id: "S0.competitors.count", label: "Competitors named in the brief", value: competitors.length, unit: "count", source: "brief" });
  (c.kpis_promised ?? []).forEach((k, i) => {
    if (k.target != null) cells.push({ id: `S0.kpi.${i + 1}.target`, label: `Promised: ${k.kpi}`, value: k.target, unit: /inr|₹|rs|usd|\$|eur|gbp/i.test(k.unit ?? "") ? "currency" : k.unit === "%" ? "pct" : "count", source: "brief" });
  });
  await ctx.cells(cells);
  const has = (id: string) => cells.some((x) => x.id === id);
  const tok = (id: string, fallback = "not stated") => (has(id) ? `{{${id}}}` : fallback);

  // ── what is missing, and what it costs the brief ──
  const missing: string[] = [];
  const questions: string[] = [];
  const miss = (cond: boolean, what: string, q?: string) => { if (cond) { missing.push(what); if (q) questions.push(q); } };
  miss(c.budget?.total == null, "Planned spend for the window is not stated — budget pacing cannot be judged, and under- or over-delivery will not show.", "What was planned to be spent in the measurement window, in total and by month?");
  miss(!(c.kpis_promised ?? []).some((k) => k.target != null), "No KPI targets promised to the client are recorded — results can be benchmarked against history and the category, but not against what was promised.", "Which KPIs and targets were promised to the client for this period?");
  miss(!c.competitors.length, "No competitors are named — share of voice and the competitor pillar of the score will be empty.", "Which three to five competitors should the brand be measured against?");
  miss(c.competitors.some((x) => !x.url), `${c.competitors.filter((x) => !x.url).map((x) => x.name).join(", ")}: no website given — the Google ads and search-presence pulls key off the domain, so these are matched by name only and may be incomplete.`);
  miss(!c.brand_url, "The brand's website is not given — its own public footprint and search presence cannot be pulled, and landing-page health cannot be measured.", "What is the brand's website?");
  miss(!(c.landing_urls ?? []).length, "No landing pages are listed — landing-page health runs on the pages found in the ads data only.");
  miss(!c.audit_question?.trim(), "There is no measurement question — the summary will follow the objective rather than a specific decision the client needs to make.", "What decision should this brief help the client make?");
  miss(c.objective_type === "leads" && c.business_value?.lead_value == null, "The value of a lead is not stated — cost per lead can be judged, return on spend cannot.", "What is a qualified lead worth, and what share of leads becomes a sale?");
  miss(c.objective_type === "sales" && c.business_value?.aov == null, "Average order value is not stated — it will be taken from the ads and analytics data only.");
  miss(c.objective_type === "leads" && !ctx.leadSheet, "No lead or CRM sheet is uploaded — the Lead Quality Index cannot be computed, so cheap leads cannot be told from good ones.", "Can the lead sheet (with qualified / won flags and the campaign each lead came from) be uploaded?");
  miss(!(c.brand_terms ?? []).length, "No brand search terms are listed — Brand Search Lift and the brand / non-brand split of search will use the brand name alone.");
  miss(!c.naming_hint?.trim(), "No naming convention is described — campaign names are parsed by general rules, and more of them may need a model to classify.");
  miss(c.next_campaign?.budget == null || !c.next_campaign?.start_date, "The next campaign's dates and budget are not set — the plan will split the same budget as this window over the same length of time.", "When does the next campaign run, and with what budget?");
  miss(c.modelled_ok !== true, "Nobody has confirmed that modelled competitor figures may be used — competitor spend ranges and traffic estimates will be computed but not shown.", "May the brief show modelled competitor figures (ranges, labelled as modelled)?");
  miss(!ctx.documents.length, "No brief documents were uploaded — the brand reading below rests on the form alone.");

  // ── the light excavation ──
  const docs = ctx.documents.map((d) => ({ filename: d.filename, analysis: d.analysis, excerpt: d.analysis ? null : (d.excerpt ?? "").slice(0, 2500) }));
  const docFacts = ctx.documents.flatMap((d) => [...strList(obj(d.analysis).key_facts, 6, 240), ...strList(obj(d.analysis).audiences, 4, 240)]);
  const fallback: Understanding = {
    product_truth: `${c.brand} sells in ${c.category || "a category the brief does not name"}${c.brand_url ? ` (${c.brand_url})` : ""}. The brief states the objective as: “${tok("S0.text.objective", "not written")}”.${docFacts[0] ? ` From the uploaded documents: ${docFacts[0]}` : ""}`,
    price_tier: c.business_value?.aov != null ? `Not stated as a tier. The brief gives an average order value of ${tok("S0.value.aov")}; where that sits against competitors is not known from the brief.` : "Not stated in the brief, and no average order value is given to infer it from.",
    audience: (strList(ctx.documents.flatMap((d) => (Array.isArray(obj(d.analysis).audiences) ? (obj(d.analysis).audiences as unknown[]) : [])), 3, 240).join(" · ") || `Not described in the brief beyond the geography (${c.geography || "not stated"})${c.languages ? ` and language (${c.languages})` : ""}. The audience actually reached is read from the ad sets and GA4 in the later stages.`),
    tension: "Not available from the brief alone — a brand tension is a judgement that needs the model step or a person; none was made here.",
    category_dynamics: [
      competitors.length ? `The brief names ${tok("S0.competitors.count")} competitors: ${competitors.map((x) => x.name).join(", ")}.` : "No competitors are named in the brief.",
      ...(objective ? [`The objective type is ${objective.label.toLowerCase()} (${objective.what.toLowerCase()}), so the brief weights the indices for that outcome.`] : []),
      ...docFacts.slice(1, 3),
    ],
    basis: "brief",
  };
  let understanding = fallback;
  let mode: "llm" | "rules" = "rules";
  if (!failed) {
    const allowed = JSON.stringify([briefBlock(c), docs]);
    const r = await ctx.llm({
      json: true,
      system: `${STYLE}\nThis is a LIGHT brand excavation for a brand measurement: five short fields, each grounded in the brief or the uploaded documents. Do not use any figure at all — no numbers, prices, percentages or dates — except a product or model name that appears in the brief. Where the brief and documents do not support a field write exactly "not available from the brief". Reply as JSON: {"product_truth": string (what the product really is and does for the buyer, 1-2 sentences), "price_tier": string (entry / mid / premium and the evidence, or not available), "audience": string (who buys, 1-2 sentences), "tension": string (the brand tension: what the buyer wants versus what holds them back, 1-2 sentences), "category_dynamics": string[] (3-5 short points about how this category is bought and advertised in this geography)}.`,
      prompt: `BRIEF\n${clip(briefBlock(c), 5000)}\n\nUPLOADED DOCUMENTS (analysis or excerpt)\n${clip(docs, 9000, 12)}`,
    });
    if (r) {
      const j = obj(parseJson(r.text));
      const field = (k: keyof Understanding, max: number) => { const s = asStr(j[k], max); return s && digitsOk(s, allowed) ? s : ""; };
      const dyn = strList(j.category_dynamics, 6, 300).filter((s) => digitsOk(s, allowed));
      const got = { product_truth: field("product_truth", 600), price_tier: field("price_tier", 400), audience: field("audience", 600), tension: field("tension", 600) };
      const kept = Object.values(got).filter(Boolean).length;
      if (kept >= 2) {
        understanding = { product_truth: got.product_truth || fallback.product_truth, price_tier: got.price_tier || fallback.price_tier, audience: got.audience || fallback.audience, tension: got.tension || fallback.tension, category_dynamics: dyn.length ? dyn : fallback.category_dynamics, basis: "model" };
        mode = "llm";
        if (kept < 4) ctx.log(`The model's reading was used for ${kept} of 4 fields; the rest came back empty or carried a figure that is not in the brief and were written from the brief instead.`);
      } else ctx.log("The model's reply could not be used (missing fields, or figures that are not in the brief) — the brand reading is written from the brief alone.");
    }
  }
  if (understanding.basis === "brief") ctx.log("Brand reading written from the brief alone (no model step) — it is marked basis: brief.");

  // ── actions, evidence, document ──
  const aid = idGen("B");
  const actions: Action[] = questions.slice(0, 6).map((q, i) => ({
    id: aid(), title: `Complete the brief: ${q.replace(/\?$/, "")}`, detail: missing[i] ?? q, how_to: "Open Measurement brief, fill in the field, save, and run the brief again from the first stage it affects.",
    kind: "tracking" as const, when: "now" as const, effort: "minutes" as const, impact: null, priority: 3 as const, evidence_ids: ["E-001"],
  }));
  const evidence: Evidence[] = [{ id: "E-001", kind: "doc", ref: "campaigns (the measurement brief)", note: "The brief as saved in the app" },
    ...ctx.documents.map((d, i) => ({ id: `E-${String(i + 2).padStart(3, "0")}`, kind: "doc" as const, ref: d.filename, note: d.analysis ? "Uploaded brief document (analysed)" : "Uploaded brief document (text excerpt only)" }))];
  const kpiRows = (c.kpis_promised ?? []).map((k, i) => [k.kpi, k.target != null ? `{{S0.kpi.${i + 1}.target}}` : "not stated", k.unit ?? ""]);
  const markdown = [
    `## The brief`,
    mdTable(["", ""], [
      ["Brand", c.brand], ["Category", c.category || "not stated"], ["Geography", c.geography || "not stated"], ["Objective type", objective?.label ?? "not set"], ["Objective, as written", tok("S0.text.objective", "not written")],
      ["Measurement window", c.start_date && c.end_date ? `${c.start_date} to ${c.end_date} (${tok("S0.window.days")})` : "not set"], ["Planned spend", has("S0.budget.total") ? `{{S0.budget.total}}${has("S0.text.budget") ? " (as typed: {{S0.text.budget}})" : ""}` : tok("S0.text.budget")], ["Platforms in scope", (c.platforms ?? []).join(", ") || "not stated"],
      ["Competitors", competitors.map((x) => x.name).join(", ") || "none named"], ["Measurement question", tok("S0.text.audit_question", "not asked")], ["Run depth", c.depth],
    ]),
    kpiRows.length ? `### KPIs promised to the client\n${mdTable(["KPI", "Target", "Unit"], kpiRows)}` : `### KPIs promised to the client\nNone are recorded in the brief.`,
    `## Brand understanding`,
    understanding.basis === "model" ? "_A light reading by the model from the brief and the uploaded documents. It carries no figures; the numbers come from the stages that follow._" : "_Written from the brief alone — no model step ran. Treat it as a restatement of the brief, not a brand study._",
    `**Product truth.** ${understanding.product_truth}`, `**Price tier.** ${understanding.price_tier}`, `**Audience.** ${understanding.audience}`, `**Brand tension.** ${understanding.tension}`,
    `**Category dynamics**\n${bullets(understanding.category_dynamics)}`,
    `## What the brief is missing, and what that costs the brief`,
    missing.length ? bullets(missing) : "Nothing material is missing from the brief.",
    questions.length ? `### Questions for the client team\n${bullets(questions)}` : "",
    `## Gate`,
    failed ? `**The run stops here.** ${reason}` : `The objective and the measurement window are set (${tok("S0.window.days")}, ending ${c.end_date}). The run carries on.`,
  ].filter(Boolean).join("\n\n");

  return {
    output: { intake, understanding, missing, questions, actions, evidence, coverage: { sources: ["The measurement brief", ...ctx.documents.map((d) => `Uploaded document: ${d.filename}`)], gaps: missing } },
    markdown, mode, gate,
  };
}
