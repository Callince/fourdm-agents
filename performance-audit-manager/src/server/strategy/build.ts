import "server-only";
import fs from "node:fs";
import { tx } from "../db";
import { getCells, type Cell } from "../cells";
import { PLATFORMS, windowDays } from "@/lib/audit";
import { AGENT_META, type Action, type AgentCtx, type AgentResult, type Evidence, type Gate, type GateCheck } from "../agents/types";
import { asArr, asNum, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE, strList } from "../agents/shared";
import { guardText } from "../qa/guard";
import { Register, slug } from "../qa/register";
import * as D from "./data";

/**
 * S9 · Strategy & next campaign. Everything here is computed: the lessons are picked by rules from the verdicts and
 * indices, the KPI targets come from baselines in the register, the budget split from fitted curves and a constrained
 * optimiser (python/pam/planner), the test sizes from a power analysis. The model only writes the reading of it —
 * and every figure it uses must come back as a {{cell}} token.
 */

type R = Record<string, unknown>;
const PL = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.label])) as Record<string, string>;
const platformLabel = (k: string) => PL[k] ?? k.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
const stageLabel = (s: string) => (s === "unclassified" ? "Unclassified" : s.charAt(0).toUpperCase() + s.slice(1));
const chLabel = (p: string, f: string) => `${platformLabel(p)} · ${stageLabel(f)}`;
const div = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || !isFinite(a) || !isFinite(b) || b === 0 ? null : a / b);
const quantile = (xs: number[], q: number) => {
  const s = xs.filter((x) => isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};
/** Keys written by taggers and parsers (price_offer, meta + google_ads) as words a reader expects. */
export const human = (v: string) => {
  const t = v.replace(/\b(meta|google_ads|linkedin|youtube|organic_social|search)\b/g, (m) => PL[m] ?? m);
  return /^[a-z0-9_]+$/.test(t) ? (t.charAt(0).toUpperCase() + t.slice(1)).replace(/_/g, " ") : t;
};
const addDays = (iso: string, d: number) => new Date(+new Date(iso + "T00:00:00Z") + d * 864e5).toISOString().slice(0, 10);

type PlanSplit = { channel: string; platform: string; funnel_stage: string; share: number; amount: number; weekly: number; was_share: number; change_pts: number; cpa_last: number | null; held: boolean; held_why?: string;
  expected_results: number | null; expected_low: number | null; expected_high: number | null; marginal_cpa: number | null; basis: "modelled" | "assumed" };
type PlanCurve = { channel: string; platform: string; funnel_stage: string; vmax: number; k: number; s: number; decay: number | null; r2: number | null; saturation_spend: number | null; identified: boolean | null; current_weekly: number; recommended_weekly: number; points: { spend: number; results: number }[] };
type PlanTest = { id: string; p1: number; mde_rel: number; daily_n: number; unit_cost: number | null; sample_per_arm: number | null; duration_days: number | null; budget: number | null; note?: string };
type Causal = { method: string; status: string; effect?: number; ci_low?: number | null; ci_high?: number | null; significant?: boolean; note?: string; pre_weeks?: number; post_weeks?: number; event_week?: string; control_corr?: number; minimum_rule?: string; series?: { week?: string; actual: number; expected: number; post: boolean }[] };
type Plan = { method: "mmm" | "response_curves" | "proportional" | "none"; why: string; minimum_note?: string; weeks_available?: number; weeks_next?: number; total: number; split: PlanSplit[]; curves: PlanCurve[];
  channels?: { channel: string; status: string; reason?: string | null; weeks?: number | null; r2?: number | null }[]; optimiser?: { success: boolean; message: string }; extrapolated?: boolean; functions?: string;
  expected_total?: { value: number; low: number; high: number } | null; same_split_expected?: number | null; uplift_pct?: number | null; mix?: R | null; tests?: PlanTest[]; causal?: Causal };

const METHOD_LABEL: Record<string, string> = {
  mmm: "Regression mix model (ridge, adstock and Hill saturation) — not a Bayesian marketing-mix model",
  response_curves: "Response curves only (adstock and Hill saturation per channel)",
  proportional: "Proportional split by cost per result",
  none: "No split could be computed",
};

export async function buildStrategy(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign, cur = ctx.currency, tenantId = ctx.tenantId;
  const today = new Date().toISOString().slice(0, 10);
  const stored = await getCells(tenantId, c.id);
  const reg = new Register(stored.filter((x) => x.stage !== "S9" && x.stage !== "S10"), cur, "S9", today);
  const P = (k: keyof typeof ctx.prior): R => obj(ctx.prior[k]?.output);
  const sources: string[] = [], gaps: string[] = [];
  const evId = idGen("E"), acId = idGen("N");
  const evidence: Evidence[] = [];
  const ev = (kind: Evidence["kind"], ref: string, note: string) => { const id = evId(); evidence.push({ id, kind, ref, note }); return id; };

  // ── the facts ──
  const col = await D.pickResultCol(tenantId, c.id, c.objective_type);
  const RL = D.RESULT_LABEL[col];
  const [tot, months, stages, formats, ga4, crm, prev, brandWeeks, segRows] = await Promise.all([
    D.windowTotals(tenantId, c.id, col), D.monthly(tenantId, c.id, col), D.byStage(tenantId, c.id, col), D.byFormat(tenantId, c.id, col).catch(() => []),
    D.ga4Totals(tenantId, c.id), D.crmTotals(tenantId, c).catch(() => ({ leads: 0, qualified: 0, won: 0, known: 0 })), D.previousAudit(tenantId, c.id).catch(() => null),
    D.brandSearchWeekly(tenantId, c).catch(() => []), D.storedSegments(tenantId, c.id).catch(() => []),
  ]);
  const gateName = AGENT_META.strategy.gate;
  if (tot.spend <= 0) {
    const reason = "S9 found no spend in the canonical facts for the audit window, so there is nothing to plan from. Check that S2 ingested a paid platform and S4 built the daily facts, then run the audit again from S4.";
    return { output: emptyOutput(c, reason), markdown: `## Strategy & next campaign\n\n${reason}`, mode: "rules", gate: { name: gateName, passed: false, hard: true, reason, checks: [{ check: "Spend facts exist for the audit window", passed: false, value: 0 }] } };
  }
  sources.push(`Daily facts (S4): ${tot.days} days, ${tot.campaigns} campaigns, ${tot.from} to ${tot.to}`);
  ctx.log(`Planning from ${tot.days} days of facts; the result column is "${col}".`);

  // ── the next campaign: window and budget ──
  const nc = c.next_campaign ?? {};
  const wDays = windowDays(c) ?? tot.days;
  const nStart = nc.start_date || (c.end_date ? addDays(c.end_date, 1) : today);
  const nEnd = nc.end_date || addDays(nStart, Math.max(27, Math.min(wDays, 91)) - 1);
  const nDays = Math.max(7, Math.round((+new Date(nEnd + "T00:00:00Z") - +new Date(nStart + "T00:00:00Z")) / 864e5) + 1);
  const weeksNext = nDays / 7;
  const budgetGiven = typeof nc.budget === "number" && nc.budget > 0;
  const budget = budgetGiven ? (nc.budget as number) : Math.round((tot.spend / Math.max(1, tot.days)) * nDays / 100) * 100;
  if (!budgetGiven) gaps.push("The brief gives no budget for the next campaign: the plan assumes the audit window's daily run-rate. Set the budget in the brief and run S9 again.");
  if (!nc.start_date || !nc.end_date) gaps.push("The brief gives no dates for the next campaign: the plan assumes it starts the day after the audit window.");

  // ── baselines (all computed here from the daily facts, and registered) ──
  const src = "fact_daily, audit window";
  const base = {
    spend: tot.spend, results: tot.results, cpa: div(tot.spend, tot.results), cpm: div(tot.spend * 1000, tot.impressions),
    ctr: div(tot.clicks * 100, tot.impressions), cvr: div(tot.results * 100, tot.clicks), cpc: div(tot.spend, tot.clicks),
    qual: crm.known >= 30 ? div(crm.qualified * 100, crm.known) : null, s2k: ga4.sessions > 0 ? div(ga4.key_events * 100, ga4.sessions) : null,
  };
  const T = {
    spend: reg.put({ id: "S9.base.spend", label: "Spend in the audit window", value: base.spend, unit: "currency", source: src }),
    results: reg.put({ id: "S9.base.results", label: `${RL.many} in the audit window`, value: base.results, unit: "count", source: src }),
    cpa: reg.put({ id: "S9.base.cpa", label: `${RL.cost} in the audit window`, value: base.cpa, unit: "currency", source: src }),
    cpm: reg.put({ id: "S9.base.cpm", label: "CPM in the audit window", value: base.cpm, unit: "currency", source: src }),
    ctr: reg.put({ id: "S9.base.ctr", label: "CTR in the audit window", value: base.ctr, unit: "pct", display: base.ctr == null ? undefined : `${base.ctr.toFixed(2)}%`, source: src }),
    cvr: reg.put({ id: "S9.base.cvr", label: `Click-to-${RL.one} rate in the audit window`, value: base.cvr, unit: "pct", display: base.cvr == null ? undefined : `${base.cvr.toFixed(2)}%`, source: src }),
    budget: reg.put({ id: "S9.next.budget", label: "Budget of the next campaign", value: budget, unit: "currency", basis: budgetGiven ? "observed" : "assumed", source: budgetGiven ? "brief" : "audit-window run-rate" }),
    days: reg.put({ id: "S9.next.days", label: "Length of the next campaign", value: nDays, unit: "days", source: "brief" }),
  };
  const qualTok = base.qual != null ? reg.put({ id: "S9.base.qualified_rate", label: "Qualified-lead rate (lead sheet)", value: base.qual, unit: "pct", source: "crm_leads" }) : null;
  if (crm.leads === 0) gaps.push("No lead sheet or CRM rows: lead quality cannot be planned for, only lead volume and cost.");
  else sources.push(`Lead sheet: ${crm.leads} leads, ${crm.known} with a qualified flag`);

  // ── test plan inputs (sized by the power analysis in Python) ──
  const conv = stages.filter((s) => s.funnel_stage === "conversion" || s.funnel_stage === "retargeting");
  const cs = conv.reduce((a, s) => ({ spend: a.spend + s.spend, impressions: a.impressions + s.impressions, clicks: a.clicks + s.clicks, results: a.results + s.results }), { spend: 0, impressions: 0, clicks: 0, results: 0 });
  const useConv = cs.clicks > 0 && cs.results > 0;
  const tb = useConv ? cs : { spend: tot.spend, impressions: tot.impressions, clicks: tot.clicks, results: tot.results };
  const aud = P("audience"), funnel = obj(aud.funnel);
  const worstKey = asStr(funnel.worst_stage);
  const worst = asArr(funnel.stages).map(obj).find((s) => asStr(s.stage) === worstKey) ?? null;
  const worstLabel = worst ? asStr(worst.label) || worstKey : "";
  const testsIn: { id: string; p1: number; mde_rel: number; daily_n: number; unit_cost: number | null }[] = [];
  const testMeta: Record<string, { hypothesis: string; metric: string; unit: string; kind: Action["kind"]; what: string }> = {};
  const addTest = (id: string, p1: number | null, mde: number, daily: number | null, unitCost: number | null, m: (typeof testMeta)[string]) => {
    if (p1 == null || !(p1 > 0 && p1 < 1) || !daily || daily <= 0) return;
    testsIn.push({ id, p1, mde_rel: mde, daily_n: daily, unit_cost: unitCost });
    testMeta[id] = m;
  };
  const fc = asArr(P("forensics").campaigns).map(obj);
  const scale = fc.filter((x) => x.verdict === "scale").sort((a, b) => (asNum(a.rank) ?? 99) - (asNum(b.rank) ?? 99));
  const stop = fc.filter((x) => x.verdict === "stop").sort((a, b) => (asNum(b.spend) ?? 0) - (asNum(a.spend) ?? 0));
  const fix = fc.filter((x) => x.verdict === "fix").sort((a, b) => (asNum(b.could_save) ?? 0) - (asNum(a.could_save) ?? 0));
  const bestName = scale[0] ? asStr(scale[0].campaign) : "";
  addTest("T1", div(tb.results, tb.clicks), 0.2, tb.clicks / Math.max(1, tot.days), div(tb.spend, tb.clicks), {
    hypothesis: bestName ? `A new creative built on the approach of the best campaign (${bestName}) converts more clicks into ${RL.many} than the current control.` : `A new creative angle converts more clicks into ${RL.many} than the current control.`,
    metric: `Click-to-${RL.one} rate`, unit: "clicks", kind: "creative", what: `${useConv ? "conversion-stage" : "all"} campaigns` });
  addTest("T2", ga4.sessions > 0 ? div(ga4.key_events, ga4.sessions) : null, 0.15, ga4.sessions / Math.max(1, ga4.days), div(tot.spend, ga4.sessions), {
    hypothesis: worstLabel ? `A shorter landing page that removes the step where most people leave (${worstLabel}) lifts the share of paid sessions that reach a key event.` : "A shorter landing page lifts the share of paid sessions that reach a key event.",
    metric: "Paid session to key-event rate", unit: "sessions", kind: "landing_page", what: "paid sessions (GA4)" });
  addTest("T3", div(tot.clicks, tot.impressions), 0.15, tot.impressions / Math.max(1, tot.days), div(tot.spend, tot.impressions), {
    hypothesis: "A lookalike audience seeded from qualified leads earns a higher click-through rate than the broad audience at the same budget.",
    metric: "Click-through rate", unit: "impressions", kind: "audience", what: "prospecting campaigns" });

  // ── the planner (Python): curves or mix model, the optimiser, test sizes, the causal read ──
  const csv = await ctx.csv(D.weeklySql(col), [c.id]);
  ctx.log(`Weekly facts for the planner: ${csv.rows} channel-weeks.`);
  let plan: Plan;
  try {
    plan = await ctx.py<Plan>("planner_plan", { path: csv.path, budget, weeks_next: weeksNext, tests: testsIn, causal: brandWeeks.length ? { weeks: brandWeeks, post_weeks: 8 } : undefined }, 240_000);
  } finally {
    fs.rm(csv.path, { force: true }, () => {});   // Python removes it after reading; this covers a run that never got that far
  }
  if (ctx.stopped()) throw new Error("stopped");
  ctx.log(`Budget method: ${METHOD_LABEL[plan.method] ?? plan.method}. ${plan.why}`);
  const total = plan.split.reduce((s, x) => s + x.amount, 0);

  // ── cells for the split, the curves and the targets ──
  const modelled = plan.method === "mmm" || plan.method === "response_curves";
  const splitOut = plan.split.map((s) => {
    const k = `S9.split.${s.channel}`;
    const lab = chLabel(s.platform, s.funnel_stage);
    const cells = {
      amount: reg.put({ id: `${k}.amount`, label: `Recommended budget — ${lab}`, value: s.amount, unit: "currency", basis: "modelled", source: plan.method }),
      share: reg.put({ id: `${k}.share`, label: `Recommended share — ${lab}`, value: s.share * 100, unit: "pct", basis: "modelled", source: plan.method }),
      was: reg.put({ id: `${k}.was`, label: `Share in the audit window — ${lab}`, value: s.was_share * 100, unit: "pct", source: src }),
      expected: s.expected_results != null ? reg.put({ id: `${k}.expected`, label: `Expected ${RL.many} — ${lab}`, value: s.expected_results, unit: "count", basis: s.basis, low: s.expected_low, high: s.expected_high, source: plan.method }) : null,
      expected_low: s.expected_low != null ? reg.put({ id: `${k}.expected.low`, label: `Expected ${RL.many}, low — ${lab}`, value: s.expected_low, unit: "count", basis: "modelled", source: plan.method }) : null,
      expected_high: s.expected_high != null ? reg.put({ id: `${k}.expected.high`, label: `Expected ${RL.many}, high — ${lab}`, value: s.expected_high, unit: "count", basis: "modelled", source: plan.method }) : null,
      mcpa: s.marginal_cpa != null ? reg.put({ id: `${k}.mcpa`, label: `Marginal ${RL.cost.toLowerCase()} — ${lab}`, value: s.marginal_cpa, unit: "currency", basis: s.basis, source: plan.method }) : null,
      cpa_last: s.cpa_last != null ? reg.put({ id: `${k}.cpa_last`, label: `${RL.cost} in the audit window — ${lab}`, value: s.cpa_last, unit: "currency", source: src }) : null,
    };
    return { ...s, label: lab, cells };
  });
  const curvesOut = plan.curves.map((v) => {
    const k = `S9.curve.${v.channel}`;
    const lab = chLabel(v.platform, v.funnel_stage);
    return { ...v, label: lab, cells: {
      r2: v.r2 != null ? reg.put({ id: `${k}.r2`, label: `Curve fit R² — ${lab}`, value: v.r2, unit: "ratio", basis: "modelled", source: plan.method }) : null,
      saturation: v.saturation_spend != null ? reg.put({ id: `${k}.saturation`, label: `Weekly spend at 80% of the curve's ceiling — ${lab}`, value: v.saturation_spend, unit: "currency", basis: "modelled", source: plan.method }) : null,
      current: reg.put({ id: `${k}.current`, label: `Weekly spend at last period's share — ${lab}`, value: v.current_weekly, unit: "currency", source: src }),
      recommended: reg.put({ id: `${k}.recommended`, label: `Recommended weekly spend — ${lab}`, value: v.recommended_weekly, unit: "currency", basis: "modelled", source: plan.method }),
    } };
  });
  const byPlat = new Map<string, { was: number; now: number }>();
  for (const s of plan.split) { const p = byPlat.get(s.platform) ?? { was: 0, now: 0 }; p.was += s.was_share; p.now += s.share; byPlat.set(s.platform, p); }
  const vsLast = [...byPlat].map(([platform, v]) => ({ platform, label: platformLabel(platform), was: v.was, now: v.now,
    cells: { was: reg.put({ id: `S9.platform.${platform}.was`, label: `${platformLabel(platform)} share, audit window`, value: v.was * 100, unit: "pct", source: src }), now: reg.put({ id: `S9.platform.${platform}.now`, label: `${platformLabel(platform)} share, recommended`, value: v.now * 100, unit: "pct", basis: "modelled", source: plan.method }) } }));
  const weeksTok = reg.put({ id: "S9.plan.weeks", label: "Complete weeks of data behind the plan", value: plan.weeks_available ?? null, unit: "count", source: "fact_daily" });
  const mmmWeeks = reg.put({ id: "S9.rule.mmm_weeks", label: "Complete weeks a mix model needs", value: 52, unit: "count", basis: "assumed", source: "minimum-data rule" });
  const mixErr = asNum(obj(plan.mix).mape_holdout) != null ? reg.put({ id: "S9.plan.mix_error", label: "Mix model: average error on the held-out weeks", value: asNum(obj(plan.mix).mape_holdout)! * 100, unit: "pct", basis: "modelled", source: "time-ordered hold-out" }) : null;
  const mixTried = !!plan.mix && plan.method !== "mmm";
  // The method sentences are written here, from the planner's facts, so every figure in them is a cell.
  const why = plan.method === "mmm" ? `${weeksTok} complete weeks of spend and results are available, enough for one mix model across all channels.${mixErr ? ` On the last 8 weeks, held out of the fit, its average error was ${mixErr}.` : ""}`
    : plan.method === "response_curves" ? `${weeksTok} complete weeks of data are available${mixTried ? "; a mix model was tried and set aside because it did not validate on the held-out weeks" : `, fewer than the ${mmmWeeks} a mix model needs`}, so each channel has its own response curve (adstock and Hill saturation).`
    : "No channel's weekly spend moved enough for a response curve to be fitted, so the split starts from last period's proportions and leans towards the channels with the lower cost per result.";
  const minimumNote = plan.method === "mmm" ? "Regularised regression mix model (ridge, non-negative coefficients) with adstock and Hill saturation. It is not a Bayesian marketing-mix model and its figures are modelled."
    : plan.method === "response_curves" ? `Response curves only: a full marketing-mix model needs about ${mmmWeeks} weeks of weekly spend and results${mixTried ? ", and the one tried on this account did not validate" : `; ${weeksTok} complete weeks were available`}.`
    : "Proportional split by cost per result: the weekly data had too little variation for curves (each channel needs 8 weeks with spend and visible movement in spend).";

  const et = plan.expected_total ?? null;
  const tgtResults = et ? reg.put({ id: "S9.target.results", label: `Expected ${RL.many} from the recommended split`, value: et.value, unit: "count", basis: modelled ? "modelled" : "assumed", low: et.low, high: et.high, source: plan.method }) : null;
  const tgtLow = et && modelled ? reg.put({ id: "S9.target.results.low", label: `Expected ${RL.many}, low end`, value: et.low, unit: "count", basis: "modelled", source: plan.method }) : null;
  const tgtHigh = et && modelled ? reg.put({ id: "S9.target.results.high", label: `Expected ${RL.many}, high end`, value: et.high, unit: "count", basis: "modelled", source: plan.method }) : null;
  const sameSplit = plan.same_split_expected != null ? reg.put({ id: "S9.plan.same_split", label: `Expected ${RL.many} at last period's proportions`, value: plan.same_split_expected, unit: "count", basis: modelled ? "modelled" : "assumed", source: plan.method }) : null;
  const upliftTok = plan.uplift_pct != null && modelled ? reg.put({ id: "S9.plan.uplift", label: "Gain of the recommended split over last period's proportions", value: plan.uplift_pct, unit: "pct", basis: "modelled", source: plan.method }) : null;
  const targetCpa = et && et.value > 0 ? budget / et.value : base.cpa;
  const tgtCpa = reg.put({ id: "S9.target.cpa", label: `Target ${RL.cost.toLowerCase()}`, value: targetCpa, unit: "currency", basis: et ? (modelled ? "modelled" : "assumed") : "observed", source: et ? "budget ÷ expected results" : "held at the baseline" });

  // ── KPI tree: every target is a rule applied to a registered baseline ──
  const mv = (f: (m: D.Monthly) => number | null) => months.map(f).filter((x): x is number => x != null && isFinite(x));
  const ctrQ = quantile(mv((m) => div(m.clicks * 100, m.impressions)), 0.75), cvrQ = quantile(mv((m) => div(m.results * 100, m.clicks)), 0.75);
  const ctrT = base.ctr != null ? Math.max(base.ctr, ctrQ ?? base.ctr) : null, cvrT = base.cvr != null ? Math.max(base.cvr, cvrQ ?? base.cvr) : null;
  type Branch = { kpi: string; baseline: number | null; target: number | null; unit: string; driver_of: string; basis: string; cells: { baseline: string | null; target: string | null } };
  const tokId = (t: string | null) => (t && t.startsWith("{{") ? t.slice(2, -2) : null);
  const branches: Branch[] = [];
  const branch = (kpi: string, baselineTok: string | null, baseline: number | null, target: number | null, unit: string, targetCell: Cell | null, existingTarget: string | null, driver_of: string, basis: string) => {
    const tt = existingTarget ?? (targetCell ? reg.put(targetCell) : null);
    branches.push({ kpi, baseline, target, unit, driver_of, basis, cells: { baseline: tokId(baselineTok), target: tokId(tt) } });
  };
  branch(`${RL.many[0].toUpperCase()}${RL.many.slice(1)} from the next campaign's budget`, sameSplit, plan.same_split_expected ?? null, et?.value ?? null, "count", null, tgtResults, RL.cost,
    et ? `Baseline: what the next budget would return at last period's proportions. Target: the recommended split on the ${plan.method === "mmm" ? "mix model" : plan.method === "response_curves" ? "fitted response curves" : "audit-window cost per result"} (${modelled ? "modelled" : "assumed constant returns"}).` : "No expected volume could be computed.");
  branch("CPM", T.cpm, base.cpm, base.cpm, "currency", { id: "S9.target.cpm", label: "Target CPM", value: base.cpm, unit: "currency", source: "held at the baseline" }, null, RL.cost, "Held at the audit-window level: media price is set by the auction, not by the plan.");
  branch("CTR", T.ctr, base.ctr, ctrT, "pct", { id: "S9.target.ctr", label: "Target CTR", value: ctrT, unit: "pct", display: ctrT == null ? undefined : `${ctrT.toFixed(2)}%`, source: "upper-quartile month of the audit window" }, null, RL.cost, "The brand's own upper-quartile month in the audit window — a level it has already reached.");
  branch(`Click-to-${RL.one} rate`, T.cvr, base.cvr, cvrT, "pct", { id: "S9.target.cvr", label: `Target click-to-${RL.one} rate`, value: cvrT, unit: "pct", display: cvrT == null ? undefined : `${cvrT.toFixed(2)}%`, source: "upper-quartile month of the audit window" }, null, RL.cost, "The brand's own upper-quartile month in the audit window — a level it has already reached.");
  if (qualTok && base.qual != null) {
    const promised = c.kpis_promised.find((k) => /qualif/i.test(k.kpi) && typeof k.target === "number");
    const t = promised?.target != null ? Math.max(base.qual, promised.target) : base.qual;
    branch("Qualified-lead rate", qualTok, base.qual, t, "pct", { id: "S9.target.qualified_rate", label: "Target qualified-lead rate", value: t, unit: "pct", basis: promised ? "assumed" : "observed", source: promised ? "the rate promised in the brief" : "held at the baseline" }, null, "Cost per qualified lead",
      promised ? "The rate promised to the client in the brief, measured against the lead-sheet baseline." : "Held at the lead-sheet baseline.");
  }
  const northStar = { kpi: RL.cost, baseline: base.cpa, target: targetCpa, unit: "currency", cells: { baseline: tokId(T.cpa), target: tokId(tgtCpa) },
    basis: et ? `The next budget divided by the ${RL.many} the recommended split is expected to return.` : "Held at the audit-window baseline: no expected volume could be computed." };
  const promisedOut = c.kpis_promised.map((k, i) => ({ kpi: k.kpi, target: k.target, unit: k.unit ?? "",
    cell: k.target != null ? tokId(reg.put({ id: `S9.promised.${i + 1}`, label: `Promised in the brief — ${k.kpi}`, value: k.target, unit: /inr|rs|₹|usd|\$/i.test(k.unit ?? "") ? "currency" : k.unit === "%" ? "pct" : "count", basis: "assumed", source: "brief" })) : null }));

  // ── tests ──
  const tests = (plan.tests ?? []).map((t) => {
    const m = testMeta[t.id];
    const k = `S9.test.${t.id}`;
    const cells = {
      baseline: tokId(reg.put({ id: `${k}.baseline`, label: `${m.metric} — baseline`, value: t.p1 * 100, unit: "pct", display: `${(t.p1 * 100).toFixed(2)}%`, source: src })),
      mde: tokId(reg.put({ id: `${k}.mde`, label: `${t.id} — smallest relative change the test is sized to detect`, value: t.mde_rel * 100, unit: "pct", basis: "assumed", source: "test design" })),
      n: t.sample_per_arm != null ? tokId(reg.put({ id: `${k}.n`, label: `${t.id} — ${m.unit} needed per arm`, value: t.sample_per_arm, unit: "count", basis: "modelled", source: "two-proportion power analysis" })) : null,
      days: t.duration_days != null ? tokId(reg.put({ id: `${k}.days`, label: `${t.id} — duration at current volume`, value: t.duration_days, unit: "days", basis: "modelled", source: "sample size ÷ daily volume" })) : null,
      budget: t.budget != null ? tokId(reg.put({ id: `${k}.budget`, label: `${t.id} — media needed`, value: t.budget, unit: "currency", basis: "modelled", source: "sample size × unit cost" })) : null,
    };
    return { id: t.id, hypothesis: m.hypothesis, metric: m.metric, sample_unit: m.unit, applies_to: m.what, kind: m.kind, baseline: t.p1, mde_rel: t.mde_rel, sample_per_arm: t.sample_per_arm, duration_days: t.duration_days, budget: t.budget, note: t.note ?? null, cells };
  });

  // ── causal read ──
  const cz: Causal = plan.causal ?? { method: "Pre/post regression against a control series", status: "not_available", note: "No Search Console queries are stored for this brand, so there is no brand-search series to read a lift from." };
  if (cz.status !== "ready") gaps.push(`Causal read not run: ${cz.note ?? "the minimum data was not there"}`);
  const causalCells = cz.status === "ready" && cz.effect != null ? {
    effect: tokId(reg.put({ id: "S9.causal.effect", label: `Brand-search ${cz.effect >= 0 ? "lift" : "fall"} during the awareness flight, against the counterfactual`, value: Math.abs(cz.effect) * 100, unit: "pct", basis: "modelled", low: cz.ci_low != null ? cz.ci_low * 100 : null, high: cz.ci_high != null ? cz.ci_high * 100 : null, source: cz.method })),
    low: cz.ci_low != null ? tokId(reg.put({ id: "S9.causal.low", label: "Brand-search lift, low end of the interval", value: cz.ci_low * 100, unit: "pct", basis: "modelled", source: cz.method })) : null,
    high: cz.ci_high != null ? tokId(reg.put({ id: "S9.causal.high", label: "Brand-search lift, high end of the interval", value: cz.ci_high * 100, unit: "pct", basis: "modelled", source: cz.method })) : null,
  } : null;

  // ── lessons carried forward (rules over the verdicts and indices; each tied to evidence cells) ──
  const allow = new Set<string>([c.objective, c.audit_question, c.name].filter(Boolean));   // the brief's own words are quoted, not computed
  for (const x of fc) { const nme = asStr(x.campaign); if (nme) allow.add(nme); }
  const lessons: { lesson: string; evidence_cells: string[]; kind: string }[] = [];
  const lesson = (kind: string, text: string) => {
    const ids = [...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1].trim()).filter((id) => reg.has(id));
    if (ids.length) lessons.push({ lesson: text, evidence_cells: [...new Set(ids)], kind });
  };
  const cCell = (x: R, what: "cpa" | "spend" | "results", unit: Cell["unit"], label: string) =>
    reg.ref(asStr(obj(x.cells)[what]), { id: `S9.c.${slug(asStr(x.entity_key) || asStr(x.campaign))}.${what}`, label: `${label} — ${asStr(x.campaign)}`, value: asNum(x[what]), unit, source: "S6 forensics" });
  for (const x of scale.slice(0, 2)) lesson("keep", `\`${asStr(x.campaign)}\` earned its budget: ${RL.cost.toLowerCase()} of ${cCell(x, "cpa", "currency", RL.cost)} against ${T.cpa} for the account. Carry its audience and creative approach into the next campaign and give it room to grow.`);
  for (const x of stop.slice(0, 2)) lesson("drop", `\`${asStr(x.campaign)}\` spent ${cCell(x, "spend", "currency", "Spend")} and no single fix closes its gap to the account's ${T.cpa} per ${RL.one}. Do not carry it forward in this form.`);
  for (const x of fix.slice(0, 2)) {
    const lever = asStr(x.lever), save = asStr(x.could_save_cell);
    const saveTok = reg.has(save) ? `{{${save}}}` : asNum(x.could_save) != null ? reg.put({ id: `S9.c.${slug(asStr(x.entity_key) || asStr(x.campaign))}.could_save`, label: `What fixing the main lever would have saved — ${asStr(x.campaign)}`, value: asNum(x.could_save), unit: "currency", basis: "modelled", source: "S6 forensics" }) : null;
    lesson("fix", `\`${asStr(x.campaign)}\` is worth keeping once its ${lever ? lever.toUpperCase() : "main"} problem is repaired${saveTok ? `: fixing it would have saved about ${saveTok} (modelled)` : ""}. Its ${RL.cost.toLowerCase()} was ${cCell(x, "cpa", "currency", RL.cost)}.`);
  }
  if (worst && asNum(worst.rate_from_prev) != null) {
    const r = asNum(worst.rate_from_prev)!;
    const rate = r <= 1 ? r * 100 : r;
    lesson("funnel", `The funnel loses most people at "${worstLabel}": only ${reg.put({ id: "S9.funnel.worst_rate", label: `Share who continue past the previous step to ${worstLabel}`, value: rate, unit: "pct", source: "S7 audience & funnel" })} of the people at the step before carry on. Fix that step before buying more traffic.`);
  }
  const acct = asArr(P("indices").account).map(obj);
  for (const x of acct.filter((r) => r.status === "poor" && asNum(r.value) != null).slice(0, 3)) {
    const tokn = reg.ref(asStr(x.cell_id), { id: `S9.index.${asStr(x.index_key)}`, label: asStr(x.label), value: asNum(x.value), unit: (asStr(x.unit) as Cell["unit"]) || "", display: asStr(x.display) || undefined, source: "S5 indices" });
    lesson("index", `${asStr(x.label)} was rated poor (${tokn})${asStr(x.tells) ? `; it shows ${asStr(x.tells).charAt(0).toLowerCase()}${asStr(x.tells).slice(1).replace(/\.$/, "")}` : ""}. Treat it as a launch condition for the next campaign, not a clean-up job afterwards.`);
  }
  const sat = curvesOut.filter((v) => v.saturation_spend != null && v.recommended_weekly > 0.85 * v.saturation_spend).sort((a, b) => b.recommended_weekly / (b.saturation_spend || 1) - a.recommended_weekly / (a.saturation_spend || 1))[0];
  if (sat && sat.cells.saturation) lesson("budget", `${sat.label} is close to the flat part of its response curve: the curve reaches four-fifths of its ceiling at about ${sat.cells.saturation} a week (modelled), and the plan puts ${sat.cells.recommended} a week there. More budget on this channel buys little.`);
  if (causalCells?.effect) lesson("awareness", `Brand search ${(cz.effect ?? 0) >= 0 ? "rose" : "fell"} by ${`{{${causalCells.effect}}}`} against its counterfactual during the awareness flight (modelled${causalCells.low && causalCells.high ? `, interval {{${causalCells.low}}} to {{${causalCells.high}}}` : ""})${cz.significant ? "" : " — not significant, so it cannot be told apart from normal movement"}.`);
  const prevLessons = prev ? strList(prev.lessons, 6, 500) : [];
  if (prev) sources.push(`The previous audit of this brand (finished ${prev.finished_at}): ${prevLessons.length} lessons read back`);
  if (!lessons.length) lesson("baseline", `The account spent ${T.spend} for ${T.results} ${RL.many} at ${T.cpa} each in the audit window. With no campaign verdicts available from S6, this baseline is the only lesson the plan can carry.`);
  if (!fc.length) gaps.push("S6 forensics has no campaign verdicts: the lessons rest on the indices and the baselines only.");

  // ── audiences and retargeting (slice C's segments, with their exclusions) ──
  let segs = asArr(aud.segments).map(obj);
  if (!segs.length && segRows.length) segs = segRows as unknown as R[];
  const overlap = asArr(aud.overlap).map(obj);
  const roleOf = (s: R) => {
    const t = `${asStr(s.key)} ${asStr(s.name)} ${asStr(s.definition)}`.toLowerCase();
    if (/bounce/.test(asStr(s.key) + asStr(s.name))) return "Exclude (bounced)";
    if (/convert|customer|won\b|purchas|lead(s)?\b.*(submitted|done)|existing/.test(asStr(s.key) + " " + asStr(s.name).toLowerCase())) return "Exclude from prospecting; seed for lookalikes";
    if (/abandon|high[\s_-]?intent|\bhot\b|form|cart|checkout|call|whatsapp|dealer/.test(t)) return "Retarget first (high intent)";
    if (/evaluat|product|price|spec|return/.test(t)) return "Retarget (evaluating)";
    if (/bounce/.test(t)) return "Exclude (bounced)";
    if (/brows/.test(t)) return "Nurture with proof, low frequency";
    return "Prospecting or test audience";
  };
  const audiences = segs.slice(0, 14).map((s) => {
    const key = asStr(s.key), name = asStr(s.name) || key;
    allow.add(name);
    const ex = new Set<string>();
    for (const o of overlap) {
      const a = asStr(o.a), b = asStr(o.b), rule = asStr(o.rule);
      if (a === key || b === key || a === name || b === name) ex.add(rule || `Exclude ${a === key || a === name ? b : a}`);
    }
    for (const o of asArr(s.overlap).map(obj)) if (asStr(o.rule)) ex.add(asStr(o.rule));
    const own = strList(s.exclusions, 6, 300);
    if (own.length) { ex.clear(); own.forEach((e) => ex.add(human(e))); }
    const size = asNum(s.size);
    return { segment: name, key, role: roleOf(s), platform: human(asStr(s.destination)) || "Meta Ads and Google Ads", exclusions: [...ex].slice(0, 5), definition: asStr(s.definition, 300), use_next: asStr(s.use_next, 300), size, size_basis: asStr(s.size_basis) || "observed", recency_days: asNum(s.recency_days),
      cell: size != null ? tokId(reg.put({ id: `S9.segment.${slug(key || name)}.size`, label: `Segment size — ${name}`, value: size, unit: "count", basis: asStr(s.size_basis) === "modelled" ? "modelled" : "observed", source: "S7 segments" })) : null };
  });
  if (!audiences.length) gaps.push("S7 produced no segments, so the audience plan lists none. Run S7 (GA4 connected) to get the retargeting pools.");

  // ── creative direction (fatigue index, format results, competitor themes) ──
  const comp = P("competitors");
  const themeShare = new Map<string, number[]>();
  for (const k of asArr(comp.competitors).map(obj)) for (const t of asArr(k.themes).map(obj)) { const nme = asStr(t.theme), sh = asNum(t.share); if (nme && sh != null) themeShare.set(nme, [...(themeShare.get(nme) ?? []), sh <= 1 ? sh * 100 : sh]); }
  const nComp = asArr(comp.competitors).length;
  const themes = [...themeShare].map(([theme, v]) => ({ theme, used_by: v.length, avg: v.reduce((a, b) => a + b, 0) / Math.max(1, nComp) })).sort((a, b) => b.avg - a.avg);
  const brandThemes = new Set(asArr(obj(comp.brand).themes).map((t) => asStr(obj(t).theme).toLowerCase()).filter(Boolean));
  const compPulled = asStr(obj(asArr(P("market").pulls)[0]).pulled_at) || today;
  const creative: { theme: string; why: string; formats: string[]; evidence: string }[] = [];
  const fmtRows = formats.filter((f) => f.results >= 30 && f.clicks > 0).map((f) => ({ ...f, cpa: f.spend / f.results })).sort((a, b) => a.cpa - b.cpa);
  const bestFmt = fmtRows.length > 1 ? fmtRows[0] : undefined, worstFmt = fmtRows.length > 1 ? fmtRows[fmtRows.length - 1] : null;
  if (bestFmt) {
    const a = reg.put({ id: `S9.format.${slug(bestFmt.format)}.cpa`, label: `${RL.cost} — ${bestFmt.format} ads`, value: bestFmt.cpa, unit: "currency", source: src });
    const b = worstFmt ? reg.put({ id: `S9.format.${slug(worstFmt.format)}.cpa`, label: `${RL.cost} — ${worstFmt.format} ads`, value: worstFmt.cpa, unit: "currency", source: src }) : null;
    creative.push({ theme: `Lead with ${human(bestFmt.format).toLowerCase()} creative`, why: `Among conversion-stage campaigns, ${human(bestFmt.format).toLowerCase()} ads returned ${RL.many} at ${a}${b ? `, against ${b} for ${human(worstFmt!.format).toLowerCase()}` : ""}. Build the first wave of the next campaign's conversion creative in this format.`, formats: [human(bestFmt.format)], evidence: "Daily facts by creative format, conversion-stage campaigns, audit window" });
  }
  const fat = acct.find((r) => asStr(r.index_key) === "fatigue");
  if (fat && asNum(fat.value) != null) {
    const tokn = reg.ref(asStr(fat.cell_id), { id: "S9.index.fatigue", label: asStr(fat.label) || "Creative Fatigue Index", value: asNum(fat.value), unit: (asStr(fat.unit) as Cell["unit"]) || "index", display: asStr(fat.display) || undefined, source: "S5 indices" });
    creative.push({ theme: fat.status === "poor" || fat.status === "watch" ? "Plan the refresh before the fatigue" : "Keep the current refresh rhythm", why: `The Creative Fatigue Index stands at ${tokn} (${asStr(fat.status) || "not rated"}). ${fat.status === "good" ? "Creatives held their click-through rate as frequency built, so the present rotation is enough." : "Click-through rate fell as cumulative frequency built: have the second set of creatives produced before launch and rotate on the alert threshold below, not on the calendar."}`,
      formats: bestFmt ? [bestFmt.format] : [], evidence: "S5 Creative Fatigue Index" });
  }
  const open = themes.filter((t) => !brandThemes.has(t.theme.toLowerCase())).slice(-1)[0], crowded = themes[0];
  if (crowded && nComp >= 2) {
    const tokn = reg.put({ id: `S9.theme.${slug(crowded.theme)}.share`, label: `Average share of competitor ads on the theme "${human(crowded.theme)}"`, value: crowded.avg, unit: "pct", basis: "observed", source: `public ad libraries, pulled ${compPulled}` });
    creative.push({ theme: `Do not fight on "${human(crowded.theme)}" alone`, why: `"${human(crowded.theme)}" is the most crowded theme in the category: it carries ${tokn} of competitor ads on average across the ${["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"][nComp] ?? "named"} competitors read. A message there has to be sharper or cheaper than theirs to be noticed.`, formats: [], evidence: `Competitor ad libraries (S8), pulled ${compPulled}` });
  }
  if (open && open !== crowded && nComp >= 2) {
    const tokn = reg.put({ id: `S9.theme.${slug(open.theme)}.share`, label: `Average share of competitor ads on the theme "${human(open.theme)}"`, value: open.avg, unit: "pct", basis: "observed", source: `public ad libraries, pulled ${compPulled}` });
    creative.push({ theme: `Test "${human(open.theme)}" as open ground`, why: `Only ${tokn} of competitor ads use "${human(open.theme)}", and the brand's own ads do not use it yet. It is the least contested theme seen; test it as one arm of the creative test.`, formats: [], evidence: `Competitor ad libraries (S8), pulled ${compPulled}` });
  }
  if (!nComp) gaps.push("S8 has no competitor themes, so the creative direction rests on the brand's own results only.");
  if (!creative.length) creative.push({ theme: "Hold the current creative approach", why: `No format, fatigue or competitor signal was available to argue for a change; keep the creatives behind the account's ${T.cpa} per ${RL.one} and use the creative test to find the next one.`, formats: [], evidence: "Baselines only" });

  // ── cadence: kill and scale rules, alert thresholds (all thresholds are registered) ──
  const rule = (id: string, label: string, value: number | null, unit: Cell["unit"], display?: string) => reg.put({ id: `S9.rule.${id}`, label, value, unit, basis: "assumed", source: "planning rule applied to the target", display });
  const freqRow = acct.find((r) => asStr(r.index_key) === "freq_sat");
  const killCpa = rule("kill_cpa", `Pause above this ${RL.cost.toLowerCase()} (1.5 × target)`, targetCpa != null ? targetCpa * 1.5 : null, "currency");
  const killSpend = rule("kill_spend", "Spend before the pause rule applies (3 × target cost per result)", targetCpa != null ? targetCpa * 3 : null, "currency");
  const scaleCpa = rule("scale_cpa", `Scale below this ${RL.cost.toLowerCase()} (0.85 × target)`, targetCpa != null ? targetCpa * 0.85 : null, "currency");
  const scaleStep = rule("scale_step", "Largest single budget increase", 20, "pct");
  const alertCpa = rule("alert_cpa", `Alert: ${RL.cost.toLowerCase()} above 1.25 × target`, targetCpa != null ? targetCpa * 1.25 : null, "currency");
  const alertCtr = rule("alert_ctr", "Alert: CTR below 0.75 × baseline", base.ctr != null ? base.ctr * 0.75 : null, "pct", base.ctr != null ? `${(base.ctr * 0.75).toFixed(2)}%` : undefined);
  const alertPace = rule("alert_pacing", "Alert: spend off plan by more than", 15, "pct");
  const freqTok = freqRow && asNum(freqRow.value) != null ? reg.ref(asStr(freqRow.cell_id), { id: "S9.index.freq_sat", label: asStr(freqRow.label) || "Frequency Saturation Point", value: asNum(freqRow.value), unit: "x", display: asStr(freqRow.display) || undefined, source: "S5 indices" }) : null;
  const cadence = {
    weekly: [
      "Monday: read the week against the plan — spend pacing, cost per result and volume by channel — and note every alert that fired.",
      "Tuesday: apply the kill rules to ad sets and creatives; move the freed budget inside the same funnel stage first.",
      "Wednesday: apply the scale rules; one increase per ad set per week so the platform's learning is not reset.",
      "Thursday: add negative keywords from the search-terms report and check the landing pages are up and fast.",
      "Friday: check the running test's sample against its target; do not read a test before it reaches its sample.",
      "Monthly: refresh the retargeting pools and their exclusions, and compare delivered split with the planned split.",
    ],
    kill_rules: [
      `Pause an ad set whose ${RL.cost.toLowerCase()} is above ${killCpa} (one and a half times the target) once it has spent ${killSpend} and has had 7 days of delivery.`,
      `Pause a creative whose CTR is below ${alertCtr} (three-quarters of the account baseline) after a full week in rotation, and replace it from the bench.`,
      "Stop a campaign that trips the pause rule in two reviews running; restart it only with a changed audience or offer.",
    ],
    scale_rules: [
      `Raise the budget of an ad set whose ${RL.cost.toLowerCase()} has held below ${scaleCpa} for 7 days, by no more than ${scaleStep} at a time.`,
      "Never scale a channel past its recommended weekly spend without re-fitting the curve on the new weeks.",
      "Scale the audience before the bid: widen a winning lookalike one step before raising its budget a second time.",
    ],
    alerts: [
      { metric: RL.cost, threshold: `above ${alertCpa} for 3 days running`, cell_id: "S9.rule.alert_cpa" },
      { metric: "CTR", threshold: `below ${alertCtr} for 3 days running`, cell_id: "S9.rule.alert_ctr" },
      { metric: "Budget pacing", threshold: `spend more than ${alertPace} off the weekly plan`, cell_id: "S9.rule.alert_pacing" },
      ...(freqTok ? [{ metric: "Frequency", threshold: `above the saturation point of ${freqTok}`, cell_id: tokId(freqTok) ?? "" }] : []),
    ],
  };

  // ── actions: the next campaign, plus the course corrections carried from S6 ──
  const actions: Action[] = [];
  const eSplit = ev("model", `ml_models: ${plan.method}`, METHOD_LABEL[plan.method]);
  const eFacts = ev("computed", "fact_daily (audit window)", `Baselines: spend, ${RL.many}, CPM, CTR and click-to-${RL.one} rate`);
  actions.push({ id: acId(), title: `Set the next campaign's budget split as planned (${METHOD_LABEL[plan.method].split(" (")[0].toLowerCase()})`,
    detail: `Split ${T.budget} across ${plan.split.length} channel${plan.split.length === 1 ? "" : "s"} as in the table${tgtResults ? `; expected ${tgtResults} ${RL.many} (${modelled ? "modelled" : "assumed"}${tgtLow && tgtHigh ? `, range ${tgtLow} to ${tgtHigh}` : ""})` : ""}.`,
    how_to: "In each platform, set campaign budgets so that the totals per platform and funnel stage match the split table. Hold the split for two full weeks before the first review.",
    kind: "budget", when: "next_campaign", effort: "hours", impact: et ? { metric: RL.many, value: et.value, low: et.low, high: et.high, unit: "count", basis: modelled ? "modelled" : "assumed", cell_id: "S9.target.results" } : null, priority: 1, evidence_ids: [eSplit, eFacts] });
  for (const s of splitOut.filter((x) => Math.abs(x.change_pts) >= 2 && !x.held).slice(0, 6))
    actions.push({ id: acId(), title: `${s.change_pts > 0 ? "Raise" : "Lower"} ${s.label} to ${reg.display(tokId(s.cells.share))} of the budget`,
      detail: `${s.label} moves from ${s.cells.was} of spend to ${s.cells.share} (${s.cells.amount})${s.cells.mcpa ? `; at that level the next ${RL.one} costs about ${s.cells.mcpa} (modelled)` : ""}.`,
      how_to: `Set the combined budget of the ${stageLabel(s.funnel_stage).toLowerCase()}-stage campaigns on ${platformLabel(s.platform)} to the amount in the split table, spread evenly across the flight.`,
      kind: "budget", platform: s.platform, when: "next_campaign", effort: "minutes", impact: s.expected_results != null ? { metric: RL.many, value: s.expected_results, low: s.expected_low, high: s.expected_high, unit: "count", basis: s.basis, cell_id: tokId(s.cells.expected) ?? undefined } : null, priority: 2, evidence_ids: [eSplit] });
  for (const t of tests.filter((x) => x.sample_per_arm != null))
    actions.push({ id: acId(), title: `Run test ${t.id}: ${t.metric.toLowerCase()}`, detail: `${t.hypothesis} Baseline {{${t.cells.baseline}}}; sized to detect a {{${t.cells.mde}}} relative change with {{${t.cells.n}}} ${t.sample_unit} per arm${t.cells.days ? `, about {{${t.cells.days}}} at current volume` : ""}.`,
      how_to: "Set it up as a split test in the platform (one variable changed, equal budgets, same audience). Do not read the result before both arms reach the sample size.",
      kind: t.kind, when: "next_campaign", effort: "days", impact: null, priority: 3, evidence_ids: [eFacts] });
  if (audiences.length)
    actions.push({ id: acId(), title: `Build the ${audiences.length <= 12 ? audiences.length : ""} audience segments and their exclusions before launch`.replace(/\s+/g, " "), detail: "Create each segment from S7 in its destination platform, with the exclusions listed in the audience plan, so retargeting and prospecting do not bid against each other.",
      how_to: "GA4: Admin → Audiences → New audience, using the definition given for each segment; link to Google Ads. Meta: create the matching custom audiences from the pixel and add the exclusions at ad-set level.",
      kind: "audience", when: "next_campaign", effort: "hours", impact: null, priority: 2, evidence_ids: [ev("ga4", "segments (S7)", `${audiences.length} segments with sizes and overlap rules`)] });
  const carried: Action[] = asArr(P("forensics").actions).map(obj).filter((a) => asStr(a.title)).slice(0, 40).map((a, i) => ({
    ...(a as unknown as Action), id: `CC-${String(i + 1).padStart(3, "0")}`, when: "now" as const, kind: (asStr(a.kind) as Action["kind"]) || "course_correction",
    evidence_ids: [], priority: ([1, 2, 3, 4].includes(a.priority as number) ? a.priority : 2) as Action["priority"], impact: (a.impact as Action["impact"]) ?? null, effort: (asStr(a.effort) as Action["effort"]) || "hours" }));
  actions.push(...carried);

  // ── the written reading: a model over the computed tables, or the templated text ──
  const tpl = {
    headline: `Put ${T.budget} to work over ${T.days}: ${tgtResults ? `the recommended split is expected to return ${tgtResults} ${RL.many} (${modelled ? "modelled" : "assumed"}${tgtLow && tgtHigh ? `, range ${tgtLow} to ${tgtHigh}` : ""}) at ${tgtCpa} each, against ${T.cpa} in the audit window.` : `hold ${RL.cost.toLowerCase()} at ${T.cpa} while the tests below find the next gain.`}`,
    budget_rationale: `${why} ${minimumNote}${upliftTok && plan.uplift_pct != null && plan.uplift_pct > 0.05 ? ` Against last period's proportions, the recommended split is expected to return ${upliftTok} more ${RL.many} from the same money (modelled).` : ""}${modelled && targetCpa != null && base.cpa != null && targetCpa > base.cpa * 1.02 ? ` The next campaign spends more per day than the audit window did, so the curves expect each extra ${RL.one} to cost more: the target of ${tgtCpa} sits above the baseline of ${T.cpa}, and that is the price of the extra volume.` : ""}${plan.extrapolated ? " The budget is beyond the range the curves were fitted on, so the expected results are an extrapolation." : ""}${splitOut.some((s) => s.held) ? " Channels with no fitted curve are held at last period's share: moving them is a judgement call the data cannot make." : ""}`.trim(),
    risks: [
      modelled ? `The expected ${RL.many} are modelled from ${weeksTok} complete weeks of this account's own history; a new creative, a price change or a competitor's burst can move the curves.` : `The expected ${RL.many} assume the audit window's cost per result holds at the new budget; no curve could be fitted to test that.`,
      "Platform-reported results are used as the outcome; where the lead sheet disagrees with the platform, the lead sheet is the truth and the plan should be re-read against it.",
      cz.status === "ready" ? `The brand-search read uses a ${cz.method.toLowerCase()}; it compares against a control series and cannot rule out other events in the same weeks.` : `No causal read was possible. ${(cz.note ?? "The minimum data was not there.").replace(/\.?$/, ".")} The contribution of awareness spend is therefore not proven by this audit.`,
    ],
    cannot_tell: [
      "Whether a channel that never had a larger budget would keep its efficiency at one: the curves only describe the spend range the account has actually visited.",
      "The effect of creative quality on next quarter's results: the plan assumes creatives as good as the audit window's.",
    ],
  };
  const system = `${STYLE}\nYou are writing the reading of a next-campaign plan that code has already computed. Return JSON only: {"headline": string (one sentence), "budget_rationale": string (2-4 sentences: why this split, which method, what it cannot claim), "risks": string[] (2-4), "cannot_tell": string[] (2-3)}. Use {{cell_id}} tokens for every figure; never type a number.`;
  const cellsForPrompt = Object.fromEntries(reg.own.filter((x) => !x.id.includes(".curve.") || x.id.endsWith(".saturation")).slice(0, 140).map((x) => [x.id, x.display]));
  const prompt = clip({
    brief: briefBlock(c), result: RL.many, method: METHOD_LABEL[plan.method], method_why: why, minimum_note: minimumNote, extrapolated: !!plan.extrapolated,
    baselines: { spend: T.spend, results: T.results, cost_per_result: T.cpa, cpm: T.cpm, ctr: T.ctr, click_to_result: T.cvr },
    targets: { budget: T.budget, days: T.days, expected_results: tgtResults, low: tgtLow, high: tgtHigh, cost_per_result: tgtCpa, uplift_vs_last_split: upliftTok },
    split: splitOut.map((s) => ({ channel: s.label, was_share: s.cells.was, share: s.cells.share, amount: s.cells.amount, expected: s.cells.expected, marginal_cost: s.cells.mcpa, held: s.held, held_why: s.held_why })),
    lessons: lessons.map((l) => l.lesson), tests: tests.map((t) => ({ id: t.id, hypothesis: t.hypothesis, n: t.cells.n ? `{{${t.cells.n}}}` : null, days: t.cells.days ? `{{${t.cells.days}}}` : null })),
    causal: { status: cz.status, method: cz.method, note: cz.note, effect: causalCells?.effect ? `{{${causalCells.effect}}}` : null }, previous_audit_lessons: prevLessons, cells: cellsForPrompt,
  }, 22000, 40);
  const res = await ctx.llm({ system, prompt, json: true, task: ctx.caps.planner === "opus" ? "strategy_deep" : "strategy" });
  const j = obj(res?.json);
  const gopts = { allow: [...allow] };
  let modelFields = 0;
  const rejected: string[] = [];
  const pick = (field: string, cand: unknown, fb: string) => {
    if (typeof cand === "string" && cand.trim().length > 30) {
      const g = guardText(cand.trim(), reg.guard, gopts);
      if (g.ok) { modelFields++; return cand.trim(); }
      rejected.push(`${field}: ${g.problems.map((p) => p.figure).slice(0, 4).join(", ")}`);
    }
    return fb;
  };
  const pickList = (field: string, cand: unknown, fb: string[]) => {
    const xs = strList(cand, 5, 600).filter((s) => s.length > 20);
    if (!xs.length) return fb;
    const ok = xs.filter((s) => guardText(s, reg.guard, gopts).ok);
    if (ok.length < xs.length) rejected.push(`${field}: ${xs.length - ok.length} item(s) carried a figure that is not in the register`);
    if (ok.length >= 2) { modelFields++; return ok; }
    return fb;
  };
  const narrative = { headline: pick("headline", j.headline, tpl.headline), budget_rationale: pick("budget_rationale", j.budget_rationale, tpl.budget_rationale), risks: pickList("risks", j.risks, tpl.risks), cannot_tell: pickList("cannot_tell", j.cannot_tell, tpl.cannot_tell) };
  if (res && rejected.length) ctx.log(`Model text rejected by the number guard and replaced with the templated text — ${rejected.join("; ").slice(0, 380)}`);
  const mode: "llm" | "rules" = res && modelFields > 0 ? "llm" : "rules";

  // ── gate (hard): the split sums to the budget; every target traces to a baseline cell ──
  const untraced = [northStar, ...branches].filter((b) => b.target != null && !(b.cells.baseline && reg.has(b.cells.baseline) && b.cells.target && reg.has(b.cells.target) && b.baseline != null));
  const sumOk = Math.abs(total - budget) <= 1;
  const checks: GateCheck[] = [
    { check: "The budget split sums to the next campaign's budget (±1)", passed: sumOk, value: Math.round(total), limit: Math.round(budget) },
    { check: "Every KPI target traces to a registered baseline", passed: untraced.length === 0, value: [northStar, ...branches].length - untraced.length, limit: [northStar, ...branches].length, note: untraced.map((u) => u.kpi).join("; ") || undefined },
    { check: "The planning method is named with its minimum-data rule", passed: !!minimumNote, note: METHOD_LABEL[plan.method] },
    { check: "The next campaign's budget comes from the brief", passed: budgetGiven, note: budgetGiven ? undefined : "assumed from the audit window's run-rate" },
    { check: "Every lesson is tied to evidence cells", passed: lessons.every((l) => l.evidence_cells.length > 0), value: lessons.length },
  ];
  const hardOk = sumOk && untraced.length === 0;
  const gate: Gate = { name: gateName, passed: hardOk && budgetGiven, hard: !hardOk,
    reason: !sumOk ? `The budget split adds up to ${Math.round(total)} but the next campaign's budget is ${Math.round(budget)}. The planner's rounding failed; run S9 again, and if it repeats report it — the split must not go into the report.`
      : untraced.length ? `These KPI targets do not trace to a computed baseline: ${untraced.map((u) => u.kpi).join(", ")}. A target without a baseline cannot be printed; check that S4 built the daily facts, then run S9 again.`
      : !budgetGiven ? "The brief has no budget for the next campaign, so the plan assumes the audit window's run-rate. Add the budget to the brief for a plan the client can sign off." : "",
    checks };

  // ── store: cells, the model card ──
  await ctx.cells(reg.own);
  await tx([tenantId], async (q) => {
    await q.q(`delete from ml_models where campaign_id = $1 and kind in ('response_curves','mmm','budget_split','causal_impact')`, [c.id]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [tenantId, c.id, plan.method === "mmm" ? "mmm" : "response_curves", modelled ? "ready" : "below_minimum", METHOD_LABEL[plan.method], "About 52 complete weeks for a mix model; 8 weeks with spend and visible variation per channel for a response curve",
        plan.method === "mmm" ? null : plan.method === "response_curves" ? "response curves only (below 52 weeks, or the mix model did not validate)" : "proportional split by cost per result",
        JSON.stringify({ weeks: plan.weeks_available, channels: plan.channels, mix: plan.mix, optimiser: plan.optimiser, functions: plan.functions })]);
    await q.q(`insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics) values ($1,$2,'causal_impact',$3,$4,$5,$6,$7::jsonb)`,
      [tenantId, c.id, cz.status === "ready" ? "ready" : "below_minimum", cz.method, cz.minimum_rule ?? "8 weeks before the event and a control series that tracked the outcome", cz.status === "ready" ? null : "no causal claim is made", JSON.stringify({ effect: cz.effect ?? null, ci_low: cz.ci_low ?? null, ci_high: cz.ci_high ?? null, significant: cz.significant ?? null, note: cz.note ?? null, pre_weeks: cz.pre_weeks ?? null, control_corr: cz.control_corr ?? null })]);
  });

  // ── the document ──
  const fill = (s: string) => guardText(s, reg.guard, gopts).text;
  const d = (id: string | null | undefined) => reg.display(id);
  const md = [
    `## Strategy & next campaign`,
    fill(narrative.headline),
    `### Lessons carried forward`,
    bullets(lessons.map((l) => fill(l.lesson))),
    prevLessons.length ? `**From the previous audit of this brand (${prev!.finished_at}):**\n${bullets(prevLessons.map((l) => fill(l)))}` : "",
    `### KPI tree`,
    `Objective: ${c.objective || c.objective_type}. Every target below is a rule applied to a baseline computed from this account's own data.`,
    mdTable(["KPI", "Baseline", "Target", "How the target is set"], [[`**${northStar.kpi}** (north star)`, d(northStar.cells.baseline), d(northStar.cells.target), northStar.basis], ...branches.map((b) => [b.kpi, d(b.cells.baseline), d(b.cells.target), b.basis])]),
    promisedOut.length ? `Promised in the brief: ${promisedOut.map((p) => `${p.kpi} ${d(p.cell)}`).join("; ")}.` : "",
    `### Budget split — ${METHOD_LABEL[plan.method]}`,
    fill(narrative.budget_rationale),
    mdTable(["Channel", "Share last period", "Recommended share", "Budget", `Expected ${RL.many}`, `Marginal ${RL.cost.toLowerCase()}`, "Basis"],
      splitOut.map((s) => [s.label, d(tokId(s.cells.was)), d(tokId(s.cells.share)), d(tokId(s.cells.amount)), s.cells.expected ? `${d(tokId(s.cells.expected))}${s.cells.expected_low ? ` (${d(tokId(s.cells.expected_low))}–${d(tokId(s.cells.expected_high))})` : ""}` : "—", d(tokId(s.cells.mcpa)), s.held ? `held — ${s.held_why ?? "no curve"}` : s.basis])),
    curvesOut.length ? `Fitted curves: ${curvesOut.map((v) => `${v.label} (R² ${d(tokId(v.cells.r2))}, four-fifths of its ceiling at ${d(tokId(v.cells.saturation))} a week)`).join("; ")}. All curve figures are modelled.` : "No response curve could be fitted; see the method note above.",
    `### Test plan`,
    tests.length ? mdTable(["Test", "Hypothesis", "Metric", "Baseline", "Detects", "Sample per arm", "Duration", "Media needed"], tests.map((t) => [t.id, t.hypothesis, t.metric, d(t.cells.baseline), `${d(t.cells.mde)} relative`, t.cells.n ? `${d(t.cells.n)} ${t.sample_unit}` : "—", d(t.cells.days), d(t.cells.budget)])) + "\nSample sizes come from a two-proportion power analysis (two-sided, at the usual five per cent significance level and eighty per cent power)." : "No test could be sized: the baseline rates are missing.",
    `### Audience and retargeting plan`,
    audiences.length ? mdTable(["Segment", "Role", "Where", "Size", "Exclusions"], audiences.map((a) => [a.segment, a.role, a.platform, a.cell ? `${d(a.cell)}${a.size_basis === "modelled" ? " (modelled)" : ""}` : "—", a.exclusions.join("; ") || "none needed"])) : "S7 produced no segments for this audit.",
    `### Creative direction`,
    bullets(creative.map((x) => `**${x.theme}.** ${fill(x.why)}`)),
    `### Weekly cadence`,
    bullets(cadence.weekly),
    `**Kill rules**\n${bullets(cadence.kill_rules.map(fill))}`,
    `**Scale rules**\n${bullets(cadence.scale_rules.map(fill))}`,
    `**Alerts**\n${bullets(cadence.alerts.map((a) => `${a.metric}: ${fill(a.threshold)}`))}`,
    `### Causal read`,
    cz.status === "ready" && causalCells ? `Method: ${cz.method}. Brand-search clicks during the awareness flight starting ${cz.event_week} were ${d(causalCells.effect)} ${(cz.effect ?? 0) >= 0 ? "above" : "below"} the counterfactual built from non-brand search (modelled; interval of the change ${d(causalCells.low)} to ${d(causalCells.high)}). ${cz.note ?? ""}` : `Not run. ${cz.note ?? ""} Method that would be used: ${cz.method}.`,
    `### Risks and what the data cannot tell us`,
    bullets([...narrative.risks, ...narrative.cannot_tell].map(fill)),
    gaps.length ? `### Gaps\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  const used = new Set<string>();
  const collect = (s: string) => { for (const m of s.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) used.add(m[1].trim()); };
  [narrative.headline, narrative.budget_rationale, why, minimumNote, ...narrative.risks, ...narrative.cannot_tell, ...lessons.map((l) => l.lesson), ...creative.map((x) => x.why), ...cadence.kill_rules, ...cadence.scale_rules, ...cadence.alerts.map((a) => a.threshold), ...actions.map((a) => `${a.title} ${a.detail}`)].forEach(collect);
  const output = {
    lessons, previous_lessons: prev ? { from: prev.finished_at, lessons: prevLessons } : null,
    kpi_tree: { objective: c.objective || c.objective_type, objective_type: c.objective_type, result: RL.many, north_star: northStar, branches, promised: promisedOut },
    budget: { total: budget, currency: cur, basis: budgetGiven ? "brief" : "assumed", method: plan.method === "none" ? "proportional" : plan.method, method_label: METHOD_LABEL[plan.method], why, minimum_note: minimumNote, weeks_available: plan.weeks_available ?? null,
      split: splitOut, curves: curvesOut, vs_last: vsLast, expected: et ? { value: et.value, low: et.low, high: et.high, basis: modelled ? "modelled" : "assumed", cell: "S9.target.results" } : null,
      same_split_expected: plan.same_split_expected ?? null, uplift_pct: plan.uplift_pct ?? null, optimiser: plan.optimiser ?? null, extrapolated: !!plan.extrapolated, mix: plan.mix ?? null, channels: plan.channels ?? [] },
    test_plan: tests, audiences, creative_direction: creative, cadence,
    causal: { method: cz.method, status: cz.status, effect: cz.effect ?? null, ci_low: cz.ci_low ?? null, ci_high: cz.ci_high ?? null, significant: cz.significant ?? null, note: cz.note ?? "", event_week: cz.event_week ?? null, pre_weeks: cz.pre_weeks ?? null, cells: causalCells, series: (cz.series ?? []).slice(0, 80) },
    next_window: { start: nStart, end: nEnd, days: nDays },
    narrative, baselines: { ...base, result: col, cells: { spend: "S9.base.spend", results: "S9.base.results", cpa: "S9.base.cpa", cpm: "S9.base.cpm", ctr: "S9.base.ctr", cvr: "S9.base.cvr" } },
    cells_used: Object.fromEntries([...used].filter((id) => reg.has(id)).map((id) => [id, reg.display(id)])),
    displays: Object.fromEntries([...reg.own.map((x) => x.id), ...used, ...lessons.flatMap((l) => l.evidence_cells)].filter((id) => reg.has(id)).map((id) => [id, reg.display(id)])), allow: [...allow].slice(0, 200),
    actions, evidence, coverage: { sources, gaps },
  };
  return { output, markdown: md, mode, gate };
}

function emptyOutput(c: AgentCtx["campaign"], gap: string) {
  return { lessons: [], kpi_tree: { objective: c.objective || c.objective_type, north_star: null, branches: [] }, budget: { total: c.next_campaign?.budget ?? null, currency: (c.budget?.currency ?? "INR"), method: "proportional", minimum_note: gap, split: [], curves: [], vs_last: [] },
    test_plan: [], audiences: [], creative_direction: [], cadence: { weekly: [], kill_rules: [], scale_rules: [], alerts: [] }, causal: { method: "", status: "not_available", effect: null, ci_low: null, ci_high: null, note: gap },
    next_window: { start: c.next_campaign?.start_date ?? null, end: c.next_campaign?.end_date ?? null }, actions: [], evidence: [], coverage: { sources: [], gaps: [gap] } };
}
