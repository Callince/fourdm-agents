import { tx } from "../../db";
import type { AgentCtx, AgentResult } from "../types";
import { applyShares, extractPatterns, finishReview, matches, mergeRequirements, modelRequirements, proposeReview, requiredLeads, tilt, verify, type Requirement } from "../../review";
import { writePlanItems } from "../../plan";
import { STYLE, asArr, asNum, asStr, briefBlock, bullets, clip, mdTable, money, obj, strList } from "../shared";

const STAGES = ["Awareness", "Consideration", "Conversion", "Retention"] as const;
type Stage = (typeof STAGES)[number];

export type LineItem = {
  platform: string; medium: string; campaign_name: string; campaign_type: string; funnel_stage: Stage; funnel_outcome: string; audience: string; targeting: string; geo: string;
  narrative: string; formats: string; bidding: string; budget: number; share: number; monthly: { month: string; amount: number }[]; kpi: string; kpi_target: string; objective: string;
  est_impressions: number | null; est_clicks: number | null; est_leads: number | null; cpm: number | null; cpc: number | null; cpl: number | null; is_retargeting: boolean; rationale: string;
  in_selection: boolean; estimate_basis: string;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const tokens = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 2));
/** Loose platform/medium match between agents that name things slightly differently. */
function similar(a: string, b: string) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const t of A) if (B.has(t)) n++;
  return n / Math.min(A.size, B.size);
}
const platformKey = (p: string) => {
  const s = norm(p);
  if (/meta|facebook|instagram/.test(s)) return "meta";
  if (/google|youtube|search|pmax|performance max|display|gdn/.test(s)) return "google";
  if (/programmatic|dv360|ctv|ott|dooh|dsp/.test(s)) return "programmatic";
  if (/whatsapp|chatbot/.test(s)) return "whatsapp";
  if (/bing|microsoft|yahoo/.test(s)) return "microsoft";
  if (/linkedin/.test(s)) return "linkedin";
  return s.split(" ")[0] || s;
};

function stageOf(text: string): Stage {
  const s = text.toLowerCase();
  if (/retarget|remarket|cart|crm|customer list|existing|loyal|whatsapp broadcast/.test(s)) return /customer|loyal|existing|broadcast/.test(s) ? "Retention" : "Conversion";
  if (/search|lead form|instant form|shopping|call|maps|local|performance max|pmax|click-to-whatsapp|affiliate|marketplace|amazon|flipkart/.test(s)) return "Conversion";
  if (/ctv|ott|dooh|reach|in-stream|audio|podcast|in-game|display \(gdn\)|influencer|creator|native|sharechat/.test(s)) return "Awareness";
  return "Consideration";
}

type Bench = { platform: string; medium: string; cpm: number | null; cpc: number | null; cpl: number | null; basisNote: string };
function findBench(list: Bench[], platform: string, medium: string): Bench | null {
  let best: Bench | null = null, score = 0;
  for (const b of list) {
    if (platformKey(b.platform) !== platformKey(platform) && similar(b.platform, platform) < 0.5) continue;
    const sc = 0.2 + similar(b.medium, medium);
    if (sc > score) { best = b; score = sc; }
  }
  return best;
}

function roundSplit(total: number, weights: number[], step = 100): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!sum || !total) return weights.map(() => 0);
  const raw = weights.map((w) => (w / sum) * total);
  const out = raw.map((v) => Math.floor(v / step) * step);
  let left = Math.round(total - out.reduce((s, v) => s + v, 0));
  // Hand the remainder to the largest lines so the plan sums EXACTLY to the budget.
  const order = raw.map((v, i) => [v - out[i], i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length) {
    const add = Math.min(step, left);
    out[order[k][1]] += add;
    left -= add;
  }
  return out;
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const cur = c.budget?.currency || "INR";
  const total = c.budget?.total || 0;
  const months = c.budget?.monthly ?? [];
  const P = ctx.prior;
  const objective = obj(P.objective?.output), budget = obj(P.budget?.output), bench = obj(P.benchmarks?.output), past = obj(P.past?.output), brand = obj(P.brand?.output), comp = obj(P.competitors?.output), algo = obj(P.algorithms?.output), fp = obj(P.firstparty?.output);
  const missing = (["brand", "past", "objective", "competitors", "budget", "algorithms", "benchmarks"] as const).filter((k) => !P[k]);
  if (missing.length) ctx.log(`Building without: ${missing.join(", ")} (those agents have no finished output)`);

  const benchList: Bench[] = asArr(bench.benchmarks).map((x) => obj(x)).map((x) => ({
    platform: asStr(x.platform, 80), medium: asStr(x.medium, 120), cpm: asNum(x.cpm), cpc: asNum(x.cpc), cpl: asNum(x.cpl),
    basisNote: Object.entries(obj(x.basis)).filter(([, v]) => v != null && v !== "" && v !== false).map(([k]) => k).join(" + ") || "benchmark",
  })).filter((b) => b.platform);
  const budgetPlatforms = asArr(budget.by_platform).map((x) => obj(x)).map((x) => ({ platform: asStr(x.platform, 80), amount: asNum(x.amount) ?? 0, why: asStr(x.why, 300) })).filter((x) => x.platform && x.amount > 0);
  const matrix = asArr(budget.by_platform_month).map((x) => obj(x)).map((x) => ({ platform: asStr(x.platform, 80), month: asStr(x.month, 7), amount: asNum(x.amount) ?? 0 }));

  // ── The client's review of the previous plan, if there is one ──
  const review = ctx.review ?? null;
  const conv = c.sales_conversion_pct;
  const leadBench = benchList.filter((b) => b.cpl && b.cpl > 0).sort((a, b) => a.cpl! - b.cpl!);
  if (review) ctx.log(`Rebuilding against the client's review (round ${review.round}) — same inputs, same calculations, requirements applied on top`);

  // The review goes first and whole: the rest of the context is what gets shortened when it is too long.
  const reviewBlock = review ? JSON.stringify({ client_review: {
    round: review.round, remarks_by_round: review.rounds, previous_plan: review.previous,
    limits: { budget: total, sales_conversion_pct_of_leads: conv ?? "not entered by the client", lowest_cost_per_lead_benchmark: leadBench[0] ? { platform: leadBench[0].platform, medium: leadBench[0].medium, cpl: leadBench[0].cpl } : "not available",
      most_leads_possible_if_all_budget_went_to_it: leadBench[0] ? Math.floor(total / leadBench[0].cpl!) : "not available", note: "No plan on this budget can project more leads, or a lower plan CPL, than these." },
  } }) : "";
  const context = clip({
    brief: briefBlock(c),
    objective: objective.restated ? { restated: objective.restated, type: objective.type, primary_kpi: objective.primary_kpi, targets: objective.targets, arithmetic_checks: objective.checks, feasibility: objective.feasibility, funnel_requirements: objective.funnel_requirements, phases: obj(objective.period_reading).phases, guidance: objective.guidance_for_other_agents } : "not available",
    brand: brand.summary ? { summary: brand.summary, strategy: brand.strategy, positioning: brand.positioning, usps: brand.usps, products: brand.products, audiences: brand.audiences, tone: brand.tone, tracking: obj(brand.site).tracking, landing_page: obj(brand.site).landing_page, performance_implications: brand.performance_implications } : "not available",
    past_campaigns: past.has_data ? { window: past.window, totals: past.totals, by_platform: past.by_platform, by_medium: past.by_medium, campaigns: asArr(past.campaigns).slice(0, 25), narratives: asArr(past.narratives).slice(0, 15), continue: past.continue, drop: past.drop, learnings: past.learnings, optimisations: past.optimisations, audiences_saved: past.audiences_saved } : "no past campaign data connected",
    competitors: comp.competitors ? { competitors: asArr(comp.competitors).slice(0, 8).map((x) => { const o = obj(x); return { name: o.name, mediums: o.mediums, narratives: o.narratives, takeaways: o.takeaways }; }), by_medium: comp.by_medium, learnings: comp.learnings, note: "competitor spend/cost figures are estimates" } : "not available",
    budget_agent: budgetPlatforms.length ? { by_platform: budget.by_platform, by_month: budget.by_month, seasonality: budget.seasonality, assumptions: budget.assumptions } : "not available",
    platform_directives: asArr(algo.platforms).map((x) => { const o = obj(x); return { platform: o.platform, medium: o.medium, budget_rules: o.budget_rules, structure: o.structure, directives: o.directives }; }),
    cross_platform: algo.cross_platform,
    cost_benchmarks: benchList.length ? { benchmarks: asArr(bench.benchmarks), least_cost_path: bench.least_cost_path, optimisations: bench.optimisations, forecast: bench.forecast } : "not available",
    first_party_audiences: fp.has_data ? { buckets: asArr(fp.buckets).slice(0, 12), activation: asArr(fp.activation).slice(0, 8) } : "not available yet",
    uploaded_documents: ctx.documents.map((d) => ({ file: d.filename, summary: asStr(obj(d.analysis).summary, 700), constraints: obj(d.analysis).constraints, brand_guidelines: obj(d.analysis).brand_guidelines })),
  }, Math.max(30000, 90000 - reviewBlock.length), 30);
  if (context.endsWith("…(truncated)")) ctx.log(`The planning context was too long and was shortened at the end${review ? " — the client's review was sent in full ahead of it" : ""}`);

  const r = await ctx.llm({
    json: true,
    system:
      `${STYLE}\nYou are the campaign architect: the most senior planner on the team. Using everything the other agents established, design the most effective, least-cost paid-media campaign structure that delivers the objective inside the period. ` +
      "Rules you must follow:\n" +
      "1. Every line item is one buildable campaign (or campaign + ad-set group) on one platform and one medium/placement. Use the client's selected mediums; you may add a line outside the selection ONLY when the objective clearly needs it (e.g. brand search, retargeting, Maps/local for outlet-led brands, Performance Max, Demand Gen) and you must say so in its rationale. You may leave a selected medium out if the budget cannot fund it meaningfully — say which and why in 'left_out'.\n" +
      "2. Respect the budget agent's platform split unless you state a reason; respect the platform-algorithm directives (consolidation, learning-phase minimums, signals) — do not create more lines than the budget can feed. Honour past-campaign verdicts: continue what worked, do not re-fund what was marked drop.\n" +
      "3. budget_share is each line's fraction of the TOTAL budget (all lines sum to 1). Do not output currency amounts, impressions, clicks or lead counts — those are computed in code from your shares and the cost benchmarks.\n" +
      "4. Every line names: the precise audience (who, built from what — interest/intent/lookalike/first-party list/retargeting pool with its window), the funnel stage it serves and what it produces at that stage (funnel_outcome, including where that audience flows next), the KPI it is judged on and a target stated in words tied to the supplied benchmarks (e.g. 'CPL at or below the Meta lead-form benchmark'), the bidding approach, formats, and the communication narrative — the specific message/hook/proof/offer for that audience at that stage, drawn from the brand's real USPs and from what past and competitor creative showed works.\n" +
      "5. Cover the whole funnel the objective needs, include every retargeting line required, and say how audiences saved from previous campaigns are reused.\n" +
      (review
        ? "6. THE CLIENT HAS REVIEWED THE PREVIOUS PLAN (client_review). Their remarks are requirements: where they conflict with rules 1-2 the client's requirement wins (never rule 3 — money and projections are still computed in code). Rework the previous plan rather than starting again: keep what they did not object to, change what they did. " +
          "client_review.limits gives what is arithmetically possible on this budget at the benchmark costs. When a requirement cannot be met within those limits, do NOT pretend: say so, and build the plan that gets nearest to it. " +
          'Also return "requirements": one entry per distinct requirement in the remarks — {"text":string (the requirement in the client\'s words),"kind":"cpl_max"|"cpa_max"|"leads_min"|"sales_min"|"share_min"|"share_max"|"exclude"|"other","value":number|null (currency amount, count, or percent 0-100 for share kinds),"scope":"platform"|"stage"|"medium"|null,"name":string (the platform, funnel stage or placement a share/exclude requirement is about, else ""),' +
          '"how_addressed":string (what you changed in the plan for it),"achievable":"yes"|"partly"|"no","why_not":string,"nearest":string (what the plan does instead, when not fully achievable)}. In "strategy", open with what changed from the previous plan and why.\n'
        : "") +
      'Return JSON: {"strategy":string (150-250 words: the plan\'s logic),"line_items":[{"platform":string,"medium":string,"campaign_name":string,"campaign_type":string,"funnel_stage":"Awareness"|"Consideration"|"Conversion"|"Retention",' +
      '"funnel_outcome":string,"audience":string,"targeting":string,"geo":string,"narrative":string,"formats":string,"bidding":string,"budget_share":number,"kpi":string,"kpi_target":string,"objective":string (this line\'s contribution to the campaign objective),"is_retargeting":boolean,"rationale":string}],' +
      '"audience_flow":string[] (step by step: how a person moves from first exposure to conversion across these lines),"saved_audiences":string[] (existing audiences to reuse and how),"retargeting_plan":string[],' +
      '"measurement":string[],"launch_sequence":string[] (what goes live when, inside the period),"left_out":string[],"assumptions":string[],"risks":string[]}',
    prompt: reviewBlock ? `${reviewBlock}\n${context}` : context,
  });

  const j = obj(r?.json);
  type Draft = Omit<LineItem, "budget" | "share" | "monthly" | "est_impressions" | "est_clicks" | "est_leads" | "cpm" | "cpc" | "cpl" | "estimate_basis"> & { w: number };
  const selected = (platform: string, medium: string) => c.mediums.some((m) => (platformKey(m.platform) === platformKey(platform) || similar(m.platform, platform) >= 0.5) && similar(m.sub, medium) >= 0.5);
  let drafts: Draft[] = asArr(j.line_items).map((x) => obj(x)).map((x) => {
    const platform = asStr(x.platform, 80), medium = asStr(x.medium, 160);
    const st = asStr(x.funnel_stage, 20);
    return {
      platform, medium, campaign_name: asStr(x.campaign_name, 200), campaign_type: asStr(x.campaign_type, 120),
      funnel_stage: (STAGES as readonly string[]).includes(st) ? (st as Stage) : stageOf(`${medium} ${asStr(x.campaign_type)}`),
      funnel_outcome: asStr(x.funnel_outcome, 500), audience: asStr(x.audience, 700), targeting: asStr(x.targeting, 700), geo: asStr(x.geo, 300) || c.geography, narrative: asStr(x.narrative, 900),
      formats: asStr(x.formats, 300), bidding: asStr(x.bidding, 300), kpi: asStr(x.kpi, 120), kpi_target: asStr(x.kpi_target, 300), objective: asStr(x.objective, 400),
      is_retargeting: x.is_retargeting === true || /retarget|remarket/i.test(`${asStr(x.campaign_type)} ${asStr(x.campaign_name)}`), rationale: asStr(x.rationale, 700),
      in_selection: selected(platform, medium), w: Math.max(0, asNum(x.budget_share) ?? 0),
    };
  }).filter((d) => d.platform && d.campaign_name && d.w > 0);
  const usedModel = drafts.length >= 2;

  if (!usedModel) {
    // No model: a structurally sound plan from the brief and the other agents' numbers. Narratives and
    // audiences stay generic and are labelled — a strategist (or a model key) must sharpen them.
    ctx.log("No usable plan from a model — generating the baseline structure from the selected mediums");
    const usps = strList(brand.usps, 3, 120);
    const hook = usps.length ? usps.join("; ") : `${c.brand}'s core proposition`;
    const by = new Map<string, typeof c.mediums>();
    for (const m of c.mediums) by.set(m.platform, [...(by.get(m.platform) ?? []), m]);
    drafts = [];
    for (const [platform, ms] of by) {
      const amt = budgetPlatforms.find((b) => platformKey(b.platform) === platformKey(platform) || similar(b.platform, platform) >= 0.5)?.amount ?? (total / Math.max(1, c.mediums.length)) * ms.length;
      for (const m of ms) {
        const stage = stageOf(m.sub);
        drafts.push({
          platform, medium: m.sub, campaign_name: `${c.brand} | ${m.sub} | ${stage}`, campaign_type: m.sub, funnel_stage: stage,
          funnel_outcome: stage === "Awareness" ? "Reach and video viewers, saved as a retargeting pool for consideration lines" : stage === "Consideration" ? "Engaged visitors and site traffic, saved for conversion retargeting" : stage === "Conversion" ? "Leads / conversions against the objective" : "Repeat action from existing customers",
          audience: stage === "Conversion" ? `In-market ${c.category || "category"} audience in ${c.geography || "the target geography"}` : `Broad ${c.category || "category"} audience in ${c.geography || "the target geography"}`,
          targeting: "To be specified — baseline plan", geo: c.geography, narrative: `Lead with ${hook}. (Baseline narrative — refine per audience.)`, formats: "", bidding: "",
          kpi: stage === "Awareness" ? "CPM / reach" : stage === "Consideration" ? "CPC / engaged sessions" : "CPL", kpi_target: "At or below the benchmark for this medium", objective: "Contribution to the campaign objective",
          is_retargeting: /retarget|remarket/i.test(m.sub), rationale: "Selected in the brief.", in_selection: true, w: amt / ms.length,
        });
      }
    }
    if (drafts.length && !drafts.some((d) => d.is_retargeting)) {
      const host = drafts.find((d) => platformKey(d.platform) === "meta") ?? drafts[0];
      const take = drafts.reduce((s, d) => s + d.w, 0) * 0.1;
      for (const d of drafts) d.w *= 0.9;
      drafts.push({ ...host, medium: "Retargeting (website & engagement audiences)", campaign_name: `${c.brand} | Retargeting | Conversion`, campaign_type: "Retargeting", funnel_stage: "Conversion", is_retargeting: true,
        audience: "Site visitors, video viewers and ad engagers from the last 30 days, excluding people who already converted", funnel_outcome: "Converts warm audiences built by the upper-funnel lines",
        narrative: "Answer the objection that stopped them; add proof and a reason to act now. (Baseline narrative — refine.)", kpi: "CPL", rationale: "Added: every plan needs a line that converts the audiences the other lines build.", in_selection: false, w: take });
    }
  }

  // ── Review requirements, enforced in code: exclusions first, then budget-share limits ──
  const reqs: Requirement[] = review ? mergeRequirements(usedModel ? modelRequirements(j.requirements) : [], extractPatterns(review.text)) : [];
  const removed = new Map<Requirement, number>();
  let locked = new Set<number>();
  if (review) {
    for (const q of reqs.filter((x) => x.kind === "exclude" && x.name)) {
      const hit = drafts.filter((d) => matches(d, q.scope, q.name));
      if (!hit.length || hit.length === drafts.length) continue;
      drafts = drafts.filter((d) => !hit.includes(d));
      removed.set(q, hit.length);
      ctx.log(`Review: removed ${hit.length} line(s) on ${q.name}`);
    }
    const sh = applyShares(drafts.map((d) => d.w), drafts, reqs);
    drafts.forEach((d, i) => (d.w = sh.weights[i]));
    locked = sh.locked;
    if (locked.size) ctx.log(`Review: budget-share requirements applied to ${locked.size} line(s)`);
    ctx.log(`Review: ${reqs.length} requirement(s) read — ${reqs.filter((x) => x.source === "model").length} by the model, ${reqs.filter((x) => x.source === "pattern").length} by pattern`);
  }

  // ── Money, in code. Shares → amounts that sum exactly to the budget. ──
  const pk = (d: Draft) => platformKey(d.platform);
  const planPlatforms = [...new Set(drafts.map(pk))];
  const envelope = new Map<string, number>();
  for (const b of budgetPlatforms) envelope.set(platformKey(b.platform), (envelope.get(platformKey(b.platform)) ?? 0) + b.amount);
  const useEnvelope = !locked.size && !removed.size && usedModel && budgetPlatforms.length > 0 && planPlatforms.every((p) => envelope.has(p)) && Math.abs([...envelope.values()].reduce((s, v) => s + v, 0) - total) / Math.max(1, total) < 0.02 && [...envelope.keys()].every((p) => planPlatforms.includes(p));
  let amounts: number[];
  if (useEnvelope) {
    amounts = drafts.map(() => 0);
    for (const p of planPlatforms) {
      const idx = drafts.map((d, i) => (pk(d) === p ? i : -1)).filter((i) => i >= 0);
      const split = roundSplit(envelope.get(p)!, idx.map((i) => drafts[i].w));
      idx.forEach((i, k) => (amounts[i] = split[k]));
    }
    ctx.log("Line budgets fitted inside the budget agent's platform split");
  } else {
    amounts = roundSplit(total, drafts.map((d) => d.w));
    if (usedModel && budgetPlatforms.length) ctx.log("The plan's platforms differ from the budget agent's split — using the architect's shares; the difference is listed in the document");
  }

  // Numeric targets from the review (CPL, CPA, leads, sales): if the designed split falls short, move budget
  // towards the lower-cost lead lines — as far as a working funnel allows, and no further.
  const benchOf = drafts.map((d) => findBench(benchList, d.platform, d.medium));
  const need = review ? requiredLeads(reqs, total, conv) : null;
  let tilted = false;
  if (need) {
    const cpls = drafts.map((d, i) => (d.funnel_stage !== "Awareness" && benchOf[i]?.cpl ? benchOf[i]!.cpl : null));
    const have = amounts.reduce((s, a, i) => s + (cpls[i] ? a / cpls[i]! : 0), 0);
    if (have < need) {
      const t = tilt(amounts, cpls, need, locked);
      if (t.moves.length) {
        amounts = t.amounts;
        tilted = true;
        ctx.log(`Review: projected ${Math.round(have).toLocaleString("en-IN")} leads against ${Math.round(need).toLocaleString("en-IN")} required — moved budget on ${t.moves.length} line(s) towards the lower-cost lead lines${t.reached ? "" : "; the target is still out of reach (see the review verdicts)"}`);
      }
    }
  }

  const monthShare = (platform: string): number[] => {
    const rows = matrix.filter((m) => platformKey(m.platform) === platformKey(platform));
    const v = months.map((m) => rows.filter((r) => r.month === m.month).reduce((s, r) => s + r.amount, 0));
    return v.some((x) => x > 0) ? v : months.map((m) => m.amount);
  };
  const items: LineItem[] = drafts.map((d, i) => {
    const b = benchOf[i];
    const amt = amounts[i];
    const split = months.length ? roundSplit(amt, monthShare(d.platform)) : [];
    const leadsLine = d.funnel_stage !== "Awareness" && b?.cpl;
    const { w, ...rest } = d;
    void w;
    return {
      ...rest, budget: amt, share: total ? amt / total : 0, monthly: months.map((m, k) => ({ month: m.month, amount: split[k] ?? 0 })),
      cpm: b?.cpm ?? null, cpc: b?.cpc ?? null, cpl: leadsLine ? b!.cpl : null,
      est_impressions: b?.cpm ? Math.round((amt / b.cpm) * 1000) : null, est_clicks: b?.cpc ? Math.round(amt / b.cpc) : null, est_leads: leadsLine ? Math.round(amt / b!.cpl!) : null,
      estimate_basis: b ? `budget ÷ ${b.platform} · ${b.medium} benchmark (${b.basisNote})` : "no benchmark for this medium — not estimated",
    };
  }).sort((a, b) => STAGES.indexOf(a.funnel_stage) - STAGES.indexOf(b.funnel_stage) || b.budget - a.budget);

  const rows = items.map((it, i) => ({ ...it, sort: i, rationale: `${it.rationale}${it.in_selection ? "" : " [Added by the architect — not among the mediums selected in the brief.]"}` }));
  // A rebuild for a new review round is only a proposal: the plan stays as it is until the user applies it.
  if (!review?.pending) await tx([ctx.tenantId], (q) => writePlanItems(q, ctx.tenantId, c.id, rows));
  ctx.log(`${review?.pending ? "Proposed" : "Saved"} ${items.length} line items totalling ${money(items.reduce((s, i) => s + i.budget, 0), cur)}`);

  // ── Roll-ups (code) ──
  const sum = (f: (i: LineItem) => number | null) => items.reduce((s, i) => s + (f(i) ?? 0), 0);
  const byStage = STAGES.map((s) => ({ stage: s, budget: sum((i) => (i.funnel_stage === s ? i.budget : 0)), lines: items.filter((i) => i.funnel_stage === s).length })).filter((x) => x.lines);
  const platNames = [...new Set(items.map((i) => i.platform))];
  const byPlatform = platNames.map((p) => ({ platform: p, budget: sum((i) => (i.platform === p ? i.budget : 0)), lines: items.filter((i) => i.platform === p).length, est_leads: sum((i) => (i.platform === p ? i.est_leads : 0)) || null })).sort((a, b) => b.budget - a.budget);
  const estLeads = sum((i) => i.est_leads) || null;
  const estBudgetWithLeads = sum((i) => (i.est_leads ? i.budget : 0));
  const outcomeTarget = asNum(obj(objective.math).outcome_target);
  const totals = {
    budget: sum((i) => i.budget), lines: items.length, est_impressions: sum((i) => i.est_impressions) || null, est_clicks: sum((i) => i.est_clicks) || null, est_leads: estLeads,
    blended_cpl_on_lead_lines: estLeads ? estBudgetWithLeads / estLeads : null, blended_cpl_all_spend: estLeads ? sum((i) => i.budget) / estLeads : null,
    target: outcomeTarget, target_name: asStr(obj(objective.math).outcome_name, 40) || null, vs_target: estLeads && outcomeTarget ? estLeads / outcomeTarget : null,
    lines_without_estimate: items.filter((i) => i.est_impressions == null && i.est_clicks == null).length,
    plan_cpl: estLeads ? sum((i) => i.budget) / estLeads : null, sales_conversion_pct: conv && conv > 0 ? conv : null,
    est_sales: estLeads && conv && conv > 0 ? (estLeads * conv) / 100 : null, plan_cpa: estLeads && conv && conv > 0 ? sum((i) => i.budget) / ((estLeads * conv) / 100) : null,
  };
  // ── Review verdicts: what was met, what was not achievable, and how near the rework got ──
  const verdicts = review ? verify(reqs, items, { cur, convPct: conv, tilted, removed, usedModel }) : [];
  const reviewOut = review ? {
    round: review.round, requirements: verdicts, tilted, after: totals, mode: usedModel ? "llm" : "rules",
    counts: { met: verdicts.filter((v) => v.status === "met" || v.status === "addressed").length, nearest: verdicts.filter((v) => v.status === "nearest").length, not_achievable: verdicts.filter((v) => v.status === "not_achievable").length, open: verdicts.filter((v) => v.status === "needs_input" || v.status === "recorded").length },
    note: usedModel ? "" : "No model was available, so only the requirements that can be read as numbers or rules (CPL, CPA, leads, sales, budget shares, removals) were applied. Remarks about audiences, messaging or structure are recorded and will be acted on when the plan is rebuilt with a model key.",
  } : null;
  if (review && reviewOut && !review.pending) await finishReview(ctx.tenantId, review.id, reviewOut);
  const vsBudget = budgetPlatforms.map((b) => ({ platform: b.platform, budget_agent: b.amount, plan: sum((i) => (platformKey(i.platform) === platformKey(b.platform) ? i.budget : 0)) })).filter((x) => Math.abs(x.plan - x.budget_agent) > Math.max(1000, x.budget_agent * 0.02));

  const output = {
    strategy: asStr(j.strategy, 2500), line_items: items, by_stage: byStage, by_platform: byPlatform, totals, currency: cur,
    audience_flow: strList(j.audience_flow, 12, 500), saved_audiences: strList(j.saved_audiences, 10, 500), retargeting_plan: strList(j.retargeting_plan, 10, 500), measurement: strList(j.measurement, 10, 500),
    launch_sequence: strList(j.launch_sequence, 10, 500), left_out: strList(j.left_out, 12, 400), assumptions: strList(j.assumptions, 12, 500), risks: strList(j.risks, 12, 500),
    differs_from_budget_agent: vsBudget, built_without: missing, review: reviewOut,
    estimates_note: "Impressions, clicks and leads are projections: each line's budget divided by the cost benchmark for its medium. They are as reliable as those benchmarks — see the Cost benchmarks agent for which are measured, estimated or assumed.",
  };

  const verdict = totals.vs_target == null ? "" : totals.vs_target >= 1
    ? `Projected ${Math.round(totals.est_leads!).toLocaleString("en-IN")} ${totals.target_name} against a target of ${totals.target!.toLocaleString("en-IN")} — ${Math.round((totals.vs_target - 1) * 100)}% above target at the benchmark costs.`
    : `Projected ${Math.round(totals.est_leads!).toLocaleString("en-IN")} ${totals.target_name} against a target of ${totals.target!.toLocaleString("en-IN")} — **${Math.round((1 - totals.vs_target) * 100)}% short** at the benchmark costs. The target needs lower costs than the benchmarks, more budget, or a longer period.`;
  const md = [
    !usedModel ? "> **Baseline plan.** No model was available to design the architecture, so this is a structurally sound starting plan built from the selected mediums, the budget split and the cost benchmarks. Audiences and narratives are generic and need a strategist's pass." : "",
    reviewOut ? `## Client review — round ${reviewOut.round}\n${reviewOut.note ? `> ${reviewOut.note}\n\n` : ""}${mdTable(["Requirement", "Verdict", "Target", "Achieved", "What was done"], verdicts.map((v) => [v.text, ({ met: "Met", addressed: "Addressed", nearest: "Nearest possible", not_achievable: "Not achievable", needs_input: "Needs your input", recorded: "Recorded" } as Record<string, string>)[v.status], v.target, v.achieved, v.explanation]))}` : "",
    output.strategy && `## Strategy\n${output.strategy}`,
    `## The plan at a glance\n${mdTable(["Funnel stage", "Lines", "Budget", "Share"], byStage.map((s) => [s.stage, s.lines, money(s.budget, cur), total ? `${((s.budget / total) * 100).toFixed(1)}%` : "—"]))}\n${mdTable(["Platform", "Lines", "Budget", "Share", "Projected leads"], byPlatform.map((p) => [p.platform, p.lines, money(p.budget, cur), total ? `${((p.budget / total) * 100).toFixed(1)}%` : "—", p.est_leads ? Math.round(p.est_leads).toLocaleString("en-IN") : "—"]))}`,
    verdict && `## Against the objective\n${verdict}\n\n${output.estimates_note}`,
    `## Campaign architecture\n${mdTable(["#", "Platform · medium", "Campaign", "Stage", "Audience", "Budget", "KPI → target"], items.map((i, n) => [n + 1, `${i.platform} · ${i.medium}`, i.campaign_name, i.funnel_stage, i.audience, money(i.budget, cur), `${i.kpi} → ${i.kpi_target}`]))}`,
    `## Communication narrative by line\n${items.map((i, n) => `**${n + 1}. ${i.campaign_name}** (${i.funnel_stage})\n${i.narrative}${i.funnel_outcome ? `\n*Funnel outcome:* ${i.funnel_outcome}` : ""}`).join("\n\n")}`,
    output.audience_flow.length ? `## How the audience flows\n${output.audience_flow.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    output.saved_audiences.length ? `## Reusing audiences from previous campaigns\n${bullets(output.saved_audiences)}` : "",
    output.retargeting_plan.length ? `## Retargeting\n${bullets(output.retargeting_plan)}` : "",
    output.launch_sequence.length ? `## Launch sequence\n${bullets(output.launch_sequence)}` : "",
    output.measurement.length ? `## Measurement\n${bullets(output.measurement)}` : "",
    output.left_out.length ? `## Left out, and why\n${bullets(output.left_out)}` : "",
    vsBudget.length ? `## Where this differs from the budget agent\n${mdTable(["Platform", "Budget agent", "This plan"], vsBudget.map((v) => [v.platform, money(v.budget_agent, cur), money(v.plan, cur)]))}` : "",
    output.assumptions.length ? `## Assumptions\n${bullets(output.assumptions)}` : "",
    output.risks.length ? `## Risks\n${bullets(output.risks)}` : "",
    missing.length ? `> Built without the ${missing.join(", ")} agent output${missing.length > 1 ? "s" : ""} — re-run the architect once ${missing.length > 1 ? "they have" : "it has"} finished for a fuller plan.` : "",
  ].filter(Boolean).join("\n\n");
  const mode = usedModel ? "llm" : "rules";
  if (review?.pending && reviewOut) {
    await proposeReview(ctx.tenantId, review.id, { ...reviewOut, by_platform: byPlatform, proposal: { items: rows, output, markdown: md, mode } });
    ctx.log("Review: the rebuilt plan is waiting for your decision — the current plan is unchanged until you apply it");
    // Hand back the plan document as it was, so the pipeline keeps it.
    const kept = await tx([ctx.tenantId], (q) => q.one<{ output: Record<string, unknown> | null; markdown: string | null }>(`select output, markdown from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id]));
    return { output: kept?.output ?? {}, markdown: kept?.markdown ?? "", mode: obj(review.previous).mode === "rules" ? "rules" : "llm" };
  }
  return { output, markdown: md, mode };
}
