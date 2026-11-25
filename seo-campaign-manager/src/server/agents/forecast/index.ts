import { campaignMonths } from "@/lib/seo";
import { tx } from "../../db";
import { gatherActions } from "../../plan/actions";
import { asArr, asNum, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE, strList } from "../shared";
import type { Action, AgentCtx, AgentResult, Evidence } from "../types";

/**
 * Agent 19 — Forecast and impact. The model (python/scm/forecast, scikit-learn) forecasts organic clicks, sessions and key
 * events by month for a baseline case and the campaign case, each with a range, and its error is MEASURED on hold-outs
 * and stored in ml_models. Every upstream action is ranked by impact per hour. A language model may only write the reading.
 */
type Row = { month: string; baseline: number; expected: number; low: number; high: number; baseline_low: number; baseline_high: number; uplift: number | null; actual_to_date: number | null; actual_days: number };
type Kpi = { kpi: string; unit: string | null; series: string | null; baseline_total: number | null; expected_total: number | null; low: number | null; high: number | null; target: number | null; gap: number | null; gap_pct: number | null; compare: string | null; verdict: string | null; note: string | null };
type Ranked = { rank: number; agent: string; action_id: string; title: string; workstream: string; owner: string; priority: number; impact: Action["impact"]; impact_basis: string; effort_hours: number; effort_basis: string; impact_per_hour: number | null; score: number | null };
type PyOut = {
  models: { win_probability: Record<string, unknown>; forecast: { status: string; metrics: Record<string, unknown> | null; method: string | null; algo: string | null; needed: { note: string; days_have: number; days_needed: number } | null; per_series: Record<string, Record<string, unknown>> } };
  monthly: Row[]; primary_series: string | null; series: Record<string, Row[]>; history: Record<string, unknown>[]; ratios: Record<string, unknown>; kpis: Kpi[]; ranked_actions: Ranked[];
  gap_to_objective: { kpi: string; compare: string; target: number; expected: number; low: number; high: number; baseline: number; gap: number; gap_pct: number | null; verdict: string; would_close: { lever: string; value: number | null; unit: string; basis: string; detail: string }[] } | null;
  uplift: { keywords_used: number; keywords_skipped: number; by_month: { month: string; clicks: number; sd: number }[] }; assumptions: { assumption: string; basis: string; check: string }[]; gaps: string[];
};

export const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : Math.round(v).toLocaleString("en-IN"));
export const p1 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`);
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const months = campaignMonths(c);
  const portfolio = asArr(obj(ctx.prior.keywords?.output).portfolio).map(obj).filter((r) => asStr(r.keyword)).slice(0, 3000);
  const brandRe = c.brand_terms.filter((t) => t.trim()).length ? `\\m(${c.brand_terms.filter((t) => t.trim()).map((t) => reEsc(t.trim())).join("|")})\\M` : "$^";

  ctx.log("Reading Search Console and GA4 daily organic totals");
  const [gsc, ga4, kw] = await Promise.all([
    ctx.csv(`select to_char(date,'YYYY-MM-DD') date, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(case when query ~* $2 then clicks else 0 end)::float8 brand_clicks
             from gsc_rows where tenant_id = $1 and search_type = 'web' group by 1 order by 1`, [ctx.tenantId, brandRe]),
    ctx.csv(`select to_char(date,'YYYY-MM-DD') date, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
             from ga4_rows where tenant_id = $1 and channel = 'Organic Search' group by 1 order by 1`, [ctx.tenantId]),
    portfolio.length
      ? tx([ctx.tenantId], (q) => q.q<{ k: string; c: number }>(
          `select lower(query) k, (sum(clicks) * 30.0 / 28)::float8 c from gsc_rows
           where tenant_id = $1 and search_type = 'web' and date > (select max(date) from gsc_rows where tenant_id = $1) - 28
             and lower(query) in (select lower(jsonb_array_elements_text($2::jsonb))) group by 1`, [ctx.tenantId, JSON.stringify(portfolio.map((r) => asStr(r.keyword)))]))
      : Promise.resolve([]),
  ]);
  ctx.log(`${gsc.rows} day(s) of Search Console and ${ga4.rows} day(s) of GA4 organic data; ${portfolio.length} portfolio keyword(s); ${months.length} campaign month(s)`);

  const actions = gatherActions(ctx.prior, ["forecast", "architect", "tracking", "auditor"]);
  ctx.log(`${actions.length} action(s) gathered from ${new Set(actions.map((a) => a.agent)).size} upstream agent(s)`);
  const objective = obj(ctx.prior.objective?.output);
  const out = await ctx.py<PyOut>("forecast_run", {
    gsc_path: gsc.path, ga4_path: ga4.path, months, portfolio, kw_clicks: Object.fromEntries(kw.map((r) => [r.k, r.c])),
    kpis: asArr(objective.kpis), primary: asStr(obj(objective.primary).kpi), brief_targets: c.targets ?? {},
    actions: actions.map((a) => ({ agent: a.agent, id: a.id, title: a.title, workstream: a.workstream, owner: a.owner, effort_hours: a.effort_hours, impact: a.impact, priority: a.priority, keywords: a.keywords, cluster: a.cluster })),
    win_model: ctx.prior.keywords ? obj(obj(ctx.prior.keywords.output).model) : null,
  }, 240_000);

  const f = out.models.forecast;
  await tx([ctx.tenantId], (q) => q.q(
    `insert into ml_models (tenant_id, campaign_id, kind, status, algo, metrics, features, error) values ($1,$2,'forecast',$3,$4,$5::jsonb,$6::jsonb,$7)`,
    [ctx.tenantId, c.id, f.status === "ready" ? "ready" : f.status === "insufficient_data" ? "insufficient_data" : "error", f.algo, JSON.stringify({ ...(f.metrics ?? {}), per_series: f.per_series }),
      JSON.stringify(["damped trend", "weekday", "annual seasonality (2 harmonics)", "portfolio win probability × incremental clicks (campaign case)"]), f.status === "ready" ? null : f.needed?.note ?? "No history to model"]));
  ctx.log(f.status === "ready" ? `Forecast model validated on hold-outs: MAPE ${p1(asNum(f.metrics?.mape))} on ${asNum(f.metrics?.blocks) ?? 0} 30-day block(s)` : `Forecast model: ${f.status} — ${f.needed?.note ?? "no usable history"}`);

  // ── evidence + this agent's own actions ──
  const ev = idGen("FE"), ac = idGen("F");
  const evidence: Evidence[] = [];
  const eGsc = ev(), eGa4 = ev(), eModel = ev(), ePort = ev();
  evidence.push({ id: eGsc, kind: "gsc", ref: "gsc_rows: search_type = web, summed by day", note: `${gsc.rows} day(s) of clicks and impressions` });
  evidence.push({ id: eGa4, kind: "ga4", ref: "ga4_rows: channel = 'Organic Search', summed by day", note: `${ga4.rows} day(s) of sessions, engaged sessions and key events` });
  evidence.push({ id: eModel, kind: "model", ref: "ml_models: kind = forecast (latest row)", note: f.status === "ready" ? `Hold-out MAPE ${p1(asNum(f.metrics?.mape))}; ${asStr(f.metrics?.validation, 200)}` : `Status ${f.status}` });
  evidence.push({ id: ePort, kind: "keyword", ref: "keywords agent: output.portfolio", note: `${out.uplift.keywords_used} keyword(s) counted in the campaign case, ${out.uplift.keywords_skipped} left out` });
  const own: Action[] = [{
    id: ac(), title: "Check forecast against actuals at each month end and retrain the model", detail: f.status === "ready" ? `The forecast's measured hold-out error is ${p1(asNum(f.metrics?.mape))} on 30-day sums. It drifts as the site changes.` : `The forecast is a simple projection (${f.needed?.note ?? "too little history"}).`,
    how_to: "On the live dashboard open the ML panel at each month end. Compare actual clicks, sessions and key events with the low–high band for the month. If the actual falls outside the band two months running, re-run the Forecast agent from the builder so it refits on the newest data, and note the cause in the assumption log.",
    workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 3, journey_stage: "retention", evidence_ids: [eModel],
  }];
  if (f.status !== "ready")
    own.push({ id: ac(), title: "Keep Search Console and GA4 connected so the history needed for a validated forecast builds up", detail: f.needed?.note ?? "No stored history.", how_to: "On Connect accounts confirm Search Console and GA4 show as connected and that the daily pull is running. Do not disconnect: every pull is stored, so history beyond Search Console's 16 months accumulates. Re-run the Forecast agent once enough days are stored.", workstream: "tracking", owner: "seo", effort_hours: 0.5, impact: null, priority: 2, journey_stage: "retention", evidence_ids: [eGsc, eGa4] });

  const sources = [gsc.rows ? "Search Console (gsc_rows)" : "", ga4.rows ? "GA4 organic (ga4_rows)" : "", portfolio.length ? "keyword portfolio" : "", ctx.prior.objective ? "objective KPI tree" : "", actions.length ? `${actions.length} upstream actions` : ""].filter(Boolean);
  const gaps = [...out.gaps, ...(ctx.prior.objective ? [] : ["The objective agent has no finished run — targets come from the brief, if any."]), ...(f.status === "ready" ? [] : [f.needed?.note ?? "The forecast model could not be validated."])];
  const unq = out.ranked_actions.filter((r) => r.impact_per_hour == null).length;
  const totals = (rows: Row[] | undefined) => rows?.length ? { baseline: rows.reduce((s, r) => s + r.baseline, 0), expected: rows.reduce((s, r) => s + r.expected, 0), low: rows.reduce((s, r) => s + r.low, 0), high: rows.reduce((s, r) => s + r.high, 0) } : null;
  const period = Object.fromEntries(Object.entries(out.series).map(([k, rows]) => [k, totals(rows)]));

  const output = {
    models: out.models, monthly: out.monthly, kpis: out.kpis, ranked_actions: out.ranked_actions, gap_to_objective: out.gap_to_objective, assumptions: out.assumptions,
    primary_series: out.primary_series, series: out.series, period_totals: period, history: out.history, ratios: out.ratios, uplift: out.uplift,
    counts: { actions: out.ranked_actions.length, actions_not_quantified: unq, months: months.length },
    actions: own, evidence, coverage: { sources, gaps },
  };

  // ── document ──
  const g = out.gap_to_objective;
  const facts = {
    model: { status: f.status, method: f.method, measured: f.metrics, needed: f.needed?.note ?? null }, monthly_clicks: out.monthly, period_totals: period, kpis_vs_objective: out.kpis, gap: g,
    top_actions: out.ranked_actions.slice(0, 20).map((r) => ({ agent: r.agent, id: r.action_id, title: r.title, impact: r.impact, effort_hours: r.effort_hours, score: r.score })), assumptions: out.assumptions.map((a) => a.assumption),
  };
  const llm = await ctx.llm({
    system: `${STYLE}\nYou are reading a machine-learning forecast for the client. Reply with JSON: {"headline": string, "reading": string[] (3-5 short paragraphs: what the baseline says, what the campaign adds, how sure we are, what the gap means), "watch": string[] (3-5 things to check monthly)}. Quote only figures present in the input; always give ranges, never one promised number.`,
    prompt: `Brief:\n${clip(briefBlock(c), 3000)}\n\nComputed forecast (every number is computed in code):\n${clip(facts, 14000, 30)}`, json: true,
  });
  let headline = "", reading: string[] = [], watch: string[] = [];
  if (llm) {
    try {
      const j = obj(JSON.parse(llm.text.replace(/^```(?:json)?|```$/g, "").trim()));
      headline = asStr(j.headline, 400);
      reading = strList(j.reading, 6, 1200);
      watch = strList(j.watch, 6, 400);
    } catch {
      ctx.log("The model's reply was not usable JSON — the reading is written from the computed numbers.");
    }
  }
  const mode: "llm" | "rules" = llm && reading.length ? "llm" : "rules";
  const pt = period[out.primary_series ?? ""] ?? null;
  const label = (out.primary_series ?? "clicks").replace(/_/g, " ");
  if (!headline)
    headline = pt
      ? `Over the ${months.length} campaign month(s) the baseline projects ${n0(pt.baseline)} organic ${label}; with the campaign the expected figure is ${n0(pt.expected)}, within a range of ${n0(pt.low)} to ${n0(pt.high)}.`
      : "There is not enough stored Search Console or GA4 history to forecast this campaign.";
  if (!reading.length) {
    reading = [
      f.status === "ready"
        ? `The baseline is the brand's own history continued — ${f.method}. On hold-out data the model was off by ${p1(asNum(f.metrics?.mape))} on 30-day sums (${asNum(f.metrics?.blocks) ?? 0} blocks across ${asNum(f.metrics?.folds) ?? 0} time-based folds); a carry-forward of the last 28 days was off by ${p1(asNum(f.metrics?.naive_mape))}.`
        : `The forecast is a labelled simple projection, not a validated model. ${f.needed?.note ?? ""}`,
      out.uplift.keywords_used
        ? `The campaign case adds the keyword portfolio: ${out.uplift.keywords_used} keyword(s), each counted at its win probability and ramped to its target month. ${out.uplift.keywords_skipped ? `${out.uplift.keywords_skipped} keyword(s) carry no probability or expected clicks and add nothing.` : ""}`
        : "No keyword portfolio was available, so the campaign case equals the baseline.",
      g ? (g.gap > 0
        ? `Against the objective “${g.kpi}” the expected figure is ${n0(g.expected)} (range ${n0(g.low)}–${n0(g.high)}) against a target of ${n0(g.target)} — a gap of ${n0(g.gap)}${g.verdict === "within range" ? "; the target sits inside the forecast range, so it is reachable but not the central case" : "; the target sits above the top of the range"}.`
        : `Against the objective “${g.kpi}” the expected figure is ${n0(g.expected)} (range ${n0(g.low)}–${n0(g.high)}) against a target of ${n0(g.target)} — the central case meets it.`) : "No objective KPI could be compared with the forecast.",
      "Rankings and traffic depend on competitors and on search-engine updates. Every figure here is a range; none is a promise.",
    ].filter(Boolean);
  }
  if (!watch.length) watch = out.assumptions.slice(0, 5).map((a) => a.check);

  const md = [
    `# Forecast and impact — ${c.brand}`,
    `**${headline}**`,
    reading.join("\n\n"),
    `## The model and its measured error`,
    mdTable(["Series", "Status", "Method", "Hold-out error (30-day sums)", "Carry-forward error", "Days of history"],
      Object.entries(f.per_series).map(([k, v]) => [k.replace(/_/g, " "), asStr(v.status), asStr(v.algo, 80), p1(asNum(obj(v.metrics).mape)), p1(asNum(obj(v.metrics).naive_mape)), n0(asNum(v.history_days))])) || "_No series could be modelled._",
    f.status !== "ready" && f.needed ? `> ${f.needed.note}` : "",
    out.monthly.length ? `## Organic ${label} by month — baseline and campaign case` : "",
    mdTable(["Month", "Baseline (no campaign)", "Campaign uplift", "Campaign expected", "Low", "High"], out.monthly.map((r) => [r.month, n0(r.baseline), r.uplift == null ? "—" : n0(r.uplift), n0(r.expected), n0(r.low), n0(r.high)])),
    Object.keys(period).length > 1 ? `## Period totals by series` : "",
    Object.keys(period).length > 1 ? mdTable(["Series", "Baseline", "Campaign expected", "Low", "High"], Object.entries(period).filter(([, v]) => v).map(([k, v]) => [k.replace(/_/g, " "), n0(v!.baseline), n0(v!.expected), n0(v!.low), n0(v!.high)])) : "",
    `## Forecast against the objective`,
    mdTable(["KPI", "Compared on", "Baseline", "Expected", "Low", "High", "Target", "Gap", "Verdict"], out.kpis.map((k) => [k.kpi, k.compare === "period_total" ? "period total" : k.compare === "final_month" ? "final month" : "—", n0(k.baseline_total), n0(k.expected_total), n0(k.low), n0(k.high), n0(k.target), k.gap == null ? "—" : n0(k.gap), k.verdict ?? k.note ?? "—"])) || "_No objective KPI was available to compare._",
    g && g.gap > 0 && g.would_close.length ? `### What would close the gap\n${bullets(g.would_close.map((w) => `**${w.lever}**${w.value != null ? ` — ${Math.abs(w.value) >= 100 ? n0(w.value) : w.value} ${w.unit}` : ""} (${w.basis}). ${w.detail}`))}` : "",
    `## Actions ranked by impact for the effort`,
    `${out.ranked_actions.length} action(s) from the upstream agents are ranked — by priority, then by impact per hour within the same metric (score 100 = best in its metric). ${unq} carry no quantified impact and are ranked on priority alone.`,
    mdTable(["#", "Agent", "Action", "Workstream", "Impact", "Effort (h)", "Score"], out.ranked_actions.slice(0, 15).map((r) => [r.rank, r.agent, `${r.action_id} — ${r.title.slice(0, 80)}`, r.workstream, r.impact?.value != null ? `${Math.abs(r.impact.value) >= 100 ? n0(r.impact.value) : r.impact.value} ${r.impact.metric} (${r.impact.basis})` : "not quantified", r.effort_hours, r.score ?? "—"])),
    `## Assumption log`,
    mdTable(["Assumption", "Basis", "How it is checked"], out.assumptions.map((a) => [a.assumption, a.basis, a.check])),
    `## What to watch each month\n${bullets(watch)}`,
    gaps.length ? `## What this forecast could not use\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { output, markdown: md, mode };
}
