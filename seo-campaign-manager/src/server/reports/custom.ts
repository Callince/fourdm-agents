import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brandDomain, type Campaign } from "../campaigns";
import { tx } from "../db";
import { asArr, asNum, asStr, briefBlock, clip, mdTable, obj, STYLE, strList } from "../agents/shared";
import { AGENT_META, AGENT_ORDER, type AgentKey } from "../agents/types";
import { conflict, unprocessable } from "../http";
import { ANTHROPIC_MODELS, LLMUnavailable, runLLM, type LLMResult } from "../llm";
import { agentOutputs, workItems, type RunRow, type WorkItem } from "../plan";
import { runPy } from "../py";
import { liveDashboard } from "../tracking/live";

/**
 * Custom reports: the report the user asks for in their own words ("only the wins", "just what we must do next", or a mix).
 *   1. Read the request — the model (task custom_report, Anthropic by default) turns it into topics, the data that answers
 *      them and a section plan. The topics the user ticked always bring their own data.
 *   2. Write — the model writes the report from that data only, fitted to the brand, the brief and the reader.
 *   3. Check — every figure in the text is traced to the data it was written from (the auditor's matcher, python
 *      scm/reports/custom.py); figures that cannot be traced are listed with the report, never hidden.
 * With no model the report is assembled from the computed figures for the matched topics (mode "rules").
 * Stored in custom_reports, so a download never calls the model again.
 */

export type FocusKey = "summary" | "wins" | "actions" | "risks" | "competitors" | "keywords" | "progress" | "site" | "ai";
type SourceKey = AgentKey | "plan" | "live";
export const FOCUS: Record<FocusKey, { label: string; hint: string; sources: SourceKey[]; words: RegExp }> = {
  summary: { label: "Executive summary", hint: "The headline story in a few paragraphs", sources: ["objective", "past", "forecast", "live", "plan", "auditor"], words: /summary|overview|headline|snapshot|leadership|board|cxo|ceo|management/i },
  wins: { label: "Wins & positives", hint: "Everything that has gone well for the brand", sources: ["live", "past", "analyser", "competitors", "ai", "technical", "backlinks", "plan"], words: /\bwins?\b|positive|plus|good news|gain|improv|grew|growth|success|went well|highlight/i },
  actions: { label: "Course of action", hint: "What needs to be done next, by whom and when", sources: ["plan", "architect", "forecast", "objective", "analyser"], words: /action|next step|to.?do|what (should|must|needs?|to do)|recommend|course of|priorit|fix|plan/i },
  risks: { label: "Risks & declines", hint: "What has dropped, what is at risk and why", sources: ["live", "analyser", "past", "technical", "objective", "algorithms"], words: /risk|declin|drop|\blost\b|loss|\bfall|\bfell|problem|issue|concern|threat|negative|minus|worr|alert/i },
  competitors: { label: "Competitor watch", hint: "Share of voice, gaps and what rivals are doing", sources: ["competitors", "live", "backlinks", "ai"], words: /compet|rival|share of voice|\bsov\b|\bgap|versus|\bvs\b/i },
  keywords: { label: "Keywords & rankings", hint: "Positions won and lost, and the keyword portfolio", sources: ["analyser", "keywords", "live", "serp"], words: /keyword|rank|position|serp|quer(y|ies)/i },
  progress: { label: "Progress vs objective", hint: "Actuals against the targets and the forecast", sources: ["objective", "forecast", "live", "plan"], words: /target|objective|goal|kpi|forecast|on track|pace|progress|achiev/i },
  site: { label: "Site health", hint: "Technical, on-page and architecture issues", sources: ["technical", "onpage", "architecture", "live"], words: /technical|site health|crawl|speed|web vitals|schema|on.?page|architecture|internal link/i },
  ai: { label: "AI search visibility", hint: "Mentions and citations in AI answers", sources: ["ai", "live", "eeat"], words: /\bai\b|chatgpt|gemini|perplexity|copilot|llm|ai overview|citation|generative/i },
};
export const FOCUS_KEYS = Object.keys(FOCUS) as FocusKey[];

export type AudienceKey = "leadership" | "marketing" | "client" | "team";
export const AUDIENCES: Record<AudienceKey, { label: string; guide: string }> = {
  leadership: { label: "Leadership / CXO", guide: "senior decision-makers — lead with what it means for traffic, leads, revenue and risk, keep SEO jargon out, short paragraphs, and end each section with the decision or ask" },
  marketing: { label: "Marketing team", guide: "the brand's marketing team — clear and practical, light on jargon, with the figures that matter and what they should expect next" },
  client: { label: "Client (external)", guide: "the client, as an agency deliverable — polished and confident but honest about gaps and estimates; no internal tool names or process talk" },
  team: { label: "SEO & delivery team", guide: "the people doing the work — specific pages, keywords, owners, hours and steps; technical terms are fine" },
};
export type LengthKey = "brief" | "standard" | "detailed";
export const LENGTHS: Record<LengthKey, { label: string; words: string }> = {
  brief: { label: "Short (about a page)", words: "400 to 700" },
  standard: { label: "Standard (2–4 pages)", words: "900 to 1,600" },
  detailed: { label: "Detailed", words: "1,800 to 3,000" },
};
export const FORMATS = {
  docx: { label: "Word (.docx)", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  pdf: { label: "PDF (.pdf)", type: "application/pdf" },
  pptx: { label: "Presentation (.pptx)", type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  xlsx: { label: "Workbook (.xlsx)", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
} as const;
export type FormatKey = keyof typeof FORMATS;

export type CustomRequest = { prompt: string; focus: FocusKey[]; audience: AudienceKey; length: LengthKey };
export type ReportPlan = { title: string; understood_as: string; focus: FocusKey[]; sources: SourceKey[]; sections: { heading: string; purpose: string }[]; out_of_scope: string[] };
export type Checks = { numbers_checked: number; small_numbers_not_checked?: number; untraceable: { text: string; line: string; nearest: number | null }[]; untraceable_total: number; near: { text: string; line: string; nearest: number | null }[] };
export type Composed = { title: string; understood_as: string; plan: ReportPlan; markdown: string; sources: { key: string; label: string }[]; checks: Checks | null; mode: "llm" | "rules"; model: string | null; cost_usd: number | null };
/** One model call. Returns null when no model can be used — the caller then writes from the computed figures. */
export type Llm = (o: { system: string; prompt: string; json?: boolean; maxTokens?: number }) => Promise<LLMResult | null>;

const label = (k: SourceKey) => (k === "plan" ? "Work plan" : k === "live" ? "Live dashboard" : AGENT_META[k].label);
const what = (k: SourceKey) => (k === "plan" ? "Every recommended change sequenced by month — owner, hours, priority, KPI and whether it is done"
  : k === "live" ? "Latest readings during the campaign: KPIs against forecast and target, funnel, share of voice, keyword status board, technical health, backlinks, AI visibility, open alerts, work done and what followed"
  : AGENT_META[k].blurb);
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const isFocus = (x: string): x is FocusKey => x in FOCUS;

// ───────────────────────── data ─────────────────────────

type Live = Awaited<ReturnType<typeof liveDashboard>>;
type Gathered = { done: Map<AgentKey, RunRow>; items: WorkItem[]; live: Live | null; available: SourceKey[] };

async function gather(tenantId: string, c: Campaign): Promise<Gathered> {
  const [runs, items, live] = await Promise.all([
    agentOutputs(tenantId, c.id), workItems(tenantId, c.id),
    liveDashboard(tenantId, c).catch((e) => { console.error(`[custom report] live readings: ${(e as Error).message}`); return null; }),
  ]);
  const done = new Map(runs.filter((r) => r.status === "done").map((r) => [r.agent, r] as const));
  const planned = items.some((i) => i.status !== "dropped");
  const available: SourceKey[] = [...AGENT_ORDER.filter((a) => done.has(a)), ...(planned ? (["plan"] as const) : []), ...(live ? (["live"] as const) : [])];
  return { done, items, live, available };
}

const headline = (md: string | null) => (md ?? "").replace(/^\s*#\s+.*\n/, "").replace(/[#*_`>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);

function planData(g: Gathered) {
  const live = g.items.filter((i) => i.status !== "dropped");
  const hours = (xs: WorkItem[]) => Math.round(xs.reduce((s, i) => s + (i.effort_hours ?? 0), 0) * 10) / 10;
  return {
    progress: { items: live.length, done: live.filter((i) => i.status === "done").length, doing: live.filter((i) => i.status === "doing").length, todo: live.filter((i) => i.status === "todo").length,
      hours_total: hours(live), hours_done: hours(live.filter((i) => i.status === "done")), beyond_capacity: live.filter((i) => !i.fits_capacity).length },
    items: [...live].sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || a.priority - b.priority || (a.start_month ?? "").localeCompare(b.start_month ?? "")).slice(0, 45).map((i) => ({
      ref: `${i.agent} ${i.action_id}`, title: i.title, workstream: i.workstream, owner: i.owner, page: i.page || "site-wide / template", priority: i.priority, start_month: i.start_month, end_month: i.end_month,
      status: i.status, effort_hours: i.effort_hours, kpi: i.kpi, kpi_target: i.kpi_target, impact: i.impact, fits_capacity: i.fits_capacity, why: i.detail.slice(0, 220),
    })),
  };
}

function liveData(L: Live) {
  return {
    as_of: L.as_of, campaign_live: L.live,
    objective: { statement: L.objective.statement, primary: L.objective.primary, feasibility: L.objective.feasibility,
      kpis: L.objective.kpis.map((k) => ({ kpi: k.kpi, unit: k.unit, target: k.target, expected: k.expected, low: k.low, high: k.high, baseline: k.baseline, gap: k.gap, verdict: k.verdict, months_with_actuals: k.months.filter((m) => m.actual != null).slice(-4) })) },
    funnel: { stages: L.funnel.stages, rates: L.funnel.rates, window: L.funnel.window, prev: L.funnel.prev, note: L.funnel.note },
    share_of_voice: { basis: L.sov.basis, overall: L.sov.overall.slice(0, 10), by_cluster: L.sov.by_cluster.slice(0, 12) },
    keyword_status_board: L.status_board,
    ranks: Object.fromEntries(Object.entries(L.ranks).filter(([k]) => k !== "history")),
    ai: { engines: L.ai.engines, referrals: L.ai.referrals, note: L.ai.note },
    technical: { score: L.technical.score, open_issues: L.technical.open_issues, top_issues: L.technical.top_issues.slice(0, 8), priority_blocked: L.technical.priority_blocked, changed: L.technical.changed },
    backlinks: { brand: L.backlinks.brand, competitors: L.backlinks.competitors.slice(0, 6), velocity: L.backlinks.velocity, monthly: L.backlinks.monthly },
    open_alerts: L.alerts.slice(0, 20).map((a) => ({ severity: a.severity, title: a.title, detail: a.detail, reason: a.reason, action: a.action, raised: a.created_at })),
    work_done: L.work_plan,
    algorithm_updates: L.algorithm.updates.slice(0, 5).map((u) => ({ engine: u.engine, date: u.date, title: u.title })),
    audit: L.audit, freshness: L.freshness.map((f) => ({ source: f.source, latest: f.latest, note: f.note })),
  };
}

const OMIT = new Set(["evidence", "coverage", "actions"]);
/** One source as the model sees it: its written document and its computed figures, each well under 20k characters. */
function packSource(k: SourceKey, g: Gathered, budget: number): Record<string, string> {
  if (k === "plan") return { source: label(k), figures: clip(planData(g), budget, 45) };
  if (k === "live") return { source: label(k), figures: g.live ? clip(liveData(g.live), budget, 25) : "not available" };
  const r = g.done.get(k)!;
  const out = obj(r.output);
  const figures: Record<string, unknown> = Object.fromEntries(Object.entries(out).filter(([key]) => !OMIT.has(key)));
  // Without a work plan, the agent's own recommended actions are the course of action.
  if (!g.available.includes("plan"))
    figures.actions = asArr(out.actions).map(obj).sort((a, b) => (asNum(a.priority) ?? 9) - (asNum(b.priority) ?? 9)).slice(0, 10)
      .map((a) => ({ id: a.id, title: a.title, priority: a.priority, owner: a.owner, workstream: a.workstream, page: a.page, effort_hours: a.effort_hours, impact: a.impact }));
  const md = (r.markdown ?? "").replace(/^\s*#\s+.*\n/, "");
  const room = Math.round(budget * 0.45);
  return { source: label(k), document: md.length > room ? md.slice(0, room) + "…" : md, figures: clip(figures, budget - room, 20) };
}

// ───────────────────────── reading the request ─────────────────────────

const INTENT_SYSTEM = `You read a reporting request for one brand's SEO campaign and decide what the report must cover. The person asking is not technical — read their intent generously ("all the plus points" = wins and positives; "what do we do now" = course of action) and combine topics when they ask for more than one. Never widen the report beyond what they asked for. Choose data ONLY from the sources marked available.
Reply with JSON: {"title": string (at most 90 characters, specific to the brand and the request), "understood_as": string (one or two plain sentences to the person: what the report will cover and what it will leave out), "focus": [topic keys], "sources": [available source keys, most useful first, at most 10], "sections": [{"heading": string, "purpose": string}] (3 to 8 sections in the order the reader needs them), "out_of_scope": [anything asked for that the available data cannot answer]}`;

function intentPrompt(c: Campaign, req: CustomRequest, g: Gathered) {
  return JSON.stringify({
    request: { in_their_words: req.prompt || "(no words — use the ticked topics)", ticked_topics: req.focus.map((f) => FOCUS[f].label), audience: AUDIENCES[req.audience].label, length: LENGTHS[req.length].label },
    brief: briefBlock(c),
    topics: FOCUS_KEYS.map((k) => ({ key: k, label: FOCUS[k].label, covers: FOCUS[k].hint })),
    sources: [...AGENT_ORDER, "plan", "live"].map((k) => {
      const key = k as SourceKey;
      const ok = g.available.includes(key);
      return { key, label: label(key), holds: what(key), available: ok, ...(ok && key !== "plan" && key !== "live" ? { headline: headline(g.done.get(key as AgentKey)?.markdown ?? null) } : {}) };
    }),
  });
}

function readPlan(j: unknown, g: Gathered, ticked: FocusKey[], fallback: ReportPlan): ReportPlan | null {
  const o = obj(j);
  const focus = uniq([...ticked, ...asArr(o.focus).map((x) => asStr(x)).filter(isFocus)]);
  const sources = uniq(asArr(o.sources).map((x) => asStr(x)).filter((s): s is SourceKey => g.available.includes(s as SourceKey)));
  // What the user ticked always brings its own data, whatever the model chose.
  for (const f of ticked) for (const s of FOCUS[f].sources) if (g.available.includes(s) && !sources.includes(s)) sources.push(s);
  if (!sources.length) return null;
  const sections = asArr(o.sections).map(obj).map((s) => ({ heading: asStr(s.heading, 120), purpose: asStr(s.purpose, 400) })).filter((s) => s.heading).slice(0, 10);
  return { title: asStr(o.title, 120) || fallback.title, understood_as: asStr(o.understood_as, 900) || fallback.understood_as, focus: focus.length ? focus : fallback.focus, sources: sources.slice(0, 12), sections: sections.length ? sections : fallback.sections, out_of_scope: strList(o.out_of_scope, 8, 300) };
}

// ───────────────────────── writing ─────────────────────────

function writeSystem(req: CustomRequest) {
  return `${STYLE}
You write ONE custom report for this brand, exactly as the person asked — not the full campaign strategy. Follow the section plan. Keep it about this brand, its category, geography, period and objective as set in the brief. The reader is ${AUDIENCES[req.audience].guide}. Length: about ${LENGTHS[req.length].words} words.
Rules:
- Every number you write must appear in DATA. Do not do your own arithmetic (no new totals, differences, growth rates or averages); use the figures given. A 0–1 ratio may be written as a percentage.
- After each claim name its source in square brackets with the source's label, e.g. [Past organic performance] or [Live dashboard]; add the action reference (e.g. "technical T-004") when recommending a change from the work plan.
- If the person asked for something the data does not show, say plainly that it is not available and what would provide it. Do not fill gaps with general SEO advice.
- Search volumes, competitor traffic, share of voice and backlink counts are third-party estimates — say so where you use them. AI-answer results are rates over repeated runs.
- The app only recommends; it has changed nothing on the site.
Format: GitHub-flavoured markdown. Start with "# " and the title, then a short opening paragraph that answers the request directly, then one "## " section per planned section. Use a table where it helps (at most 12 rows). No preamble, no sign-off, no code fences around the whole report.`;
}

function writePrompt(c: Campaign, req: CustomRequest, plan: ReportPlan, pack: Record<string, Record<string, string>>) {
  const blocks = Object.entries(pack).map(([k, p]) => `### ${p.source} (${k})\n${p.document ? `Document:\n${p.document}\n` : ""}Figures (JSON):\n${p.figures}`);
  return [
    `REQUEST (in their words): ${req.prompt || "(none — use the topics)"}`,
    `Topics: ${plan.focus.map((f) => FOCUS[f].label).join(", ")}`,
    `How the request was read: ${plan.understood_as}`,
    plan.out_of_scope.length ? `Asked for but not in the data: ${plan.out_of_scope.join("; ")}` : "",
    `Title: ${plan.title}`,
    `SECTION PLAN:\n${plan.sections.map((s, i) => `${i + 1}. ${s.heading} — ${s.purpose}`).join("\n")}`,
    `BRIEF (JSON): ${JSON.stringify(briefBlock(c))}`,
    `DATA — one block per source; use nothing else:\n\n${blocks.join("\n\n")}`,
  ].filter(Boolean).join("\n\n");
}

/** The model's text as a report: no wrapping code fence, and always opening with its title. */
function tidy(text: string, title: string) {
  let t = text.trim().replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, "$1").trim();
  if (!/^#\s+\S/.test(t)) t = `# ${title}\n\n${t}`;
  return t;
}

// ───────────────────────── from the computed figures alone ─────────────────────────

const n = (v: unknown) => { const x = asNum(v); return x == null ? "—" : Math.abs(x) >= 100 ? Math.round(x).toLocaleString("en-IN") : String(Math.round(x * 100) / 100); };
const pc = (v: unknown) => { const x = asNum(v); return x == null ? "—" : `${Math.round((Math.abs(x) <= 1 ? x * 100 : x) * 10) / 10}%`; };
const pick = (o: Record<string, unknown>, ...ks: string[]) => { for (const k of ks) if (o[k] != null && o[k] !== "") return o[k]; return null; };
const rows = (v: unknown, max = 10) => asArr(v).map(obj).slice(0, max);

function rulesSections(c: Campaign, g: Gathered): Record<FocusKey, () => string> {
  const out = (a: AgentKey) => obj(g.done.get(a)?.output);
  const L = g.live;
  const win = (k: "30" | "60") => obj(obj(out("analyser").windows)[k]);
  const W = Object.keys(win("30")).length ? win("30") : win("60");
  const wk = (status: string) => rows(W.keywords, 400).filter((x) => x.status === status).sort((a, b) => (asNum(b.clicks) ?? 0) - (asNum(a.clicks) ?? 0));
  const p = planData(g);
  const kpiRows = () => (L?.objective.kpis ?? []).map((k) => {
    const last = [...k.months].reverse().find((m) => m.actual != null);
    return [k.kpi, last?.month ?? "no actuals yet", n(last?.actual), n(last?.expected), last ? `${n(last.low)} – ${n(last.high)}` : "—", n(last?.target ?? k.target)];
  });
  const kpiTable = () => { const r = kpiRows(); return r.length ? mdTable(["KPI", "Latest month", "Actual", "Forecast", "Forecast range", "Target"], r) : ""; };
  const todo = p.items.filter((i) => i.status !== "done");
  return {
    summary: () => [
      `${c.brand} · ${c.category || "category not set"} · ${c.geography || "geography not set"} · ${c.start_date ?? "start not set"} to ${c.end_date ?? "end not set"}.`,
      c.objective ? `Objective as written: ${c.objective}` : "",
      L?.objective.feasibility ? `Feasibility of the objective: **${L.objective.feasibility}** [Objective].` : "",
      kpiTable(),
      g.available.includes("plan") ? `Work plan: ${p.progress.done} of ${p.progress.items} items done, ${p.progress.doing} in progress (${n(p.progress.hours_done)} of ${n(p.progress.hours_total)} hours) [Work plan].` : "",
      L?.audit ? `Accuracy audit: ${n(obj(L.audit).passed)} report(s) passed, ${n(obj(L.audit).corrected)} corrected, ${n(obj(L.audit).flagged)} flagged [Evidence & accuracy auditor].` : "",
    ].filter(Boolean).join("\n\n"),
    wins: () => {
      const won = wk("winning").slice(0, 10);
      const gained = rows(obj(out("past").keywords).gained, 8);
      const doneW = asArr(L?.work_plan.recent_done).map(obj).filter((d) => asNum(d.clicks_after_14d) != null).slice(0, 8);
      const owned = rows(out("competitors").cluster_ownership, 40).filter((x) => !!brandDomain(c) && asStr(x.owner).includes(brandDomain(c))).slice(0, 8);
      const ahead = (L?.objective.kpis ?? []).flatMap((k) => k.months.filter((m) => m.complete && m.actual != null && m.expected != null && m.actual >= m.expected).map((m) => [k.kpi, m.month, n(m.actual), n(m.expected)]));
      const tw = strList(out("technical").wins, 6);
      return [
        ahead.length ? `**Months at or above the forecast** [Live dashboard]\n\n${mdTable(["KPI", "Month", "Actual", "Forecast"], ahead.slice(0, 10))}` : "",
        won.length ? `**Keywords marked winning** (in the top 3, or improving) — ${n(obj(W.counts).winning)} in the window ${asStr(W.from)} to ${asStr(W.to)} [Keyword analyser]\n\n${mdTable(["Keyword", "Was", "Now", "Clicks"], won.map((x) => [asStr(x.keyword), n(x.pos_prev), n(x.pos_now), n(x.clicks)]))}` : "",
        gained.length ? `**Queries that gained clicks** [Past organic performance]\n\n${mdTable(["Query", "Clicks", "Position"], gained.map((x) => [asStr(pick(x, "query", "keyword")), n(pick(x, "clicks", "delta", "change")), n(x.position)]))}` : "",
        doneW.length ? `**Finished work and what followed** (clicks to the page 14 days before and after — what followed, not proof of cause) [Live dashboard]\n\n${mdTable(["Item", "Page", "Before", "After"], doneW.map((d) => [asStr(d.title, 120), asStr(d.page, 100), n(d.clicks_before_14d), n(d.clicks_after_14d)]))}` : "",
        owned.length ? `**Topic clusters the brand leads** [Competitive intelligence]\n\n${mdTable(["Cluster", "Brand share of voice"], owned.map((x) => [asStr(x.cluster), pc(x.brand_sov)]))}` : "",
        tw.length ? `**Technical strengths** [Technical SEO]\n\n${tw.map((x) => `- ${x}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
    },
    actions: () => {
      if (todo.length) return `${n(todo.length)} item(s) are not done yet; the highest priority first [Work plan].\n\n${mdTable(["Priority", "What", "Owner", "Page", "Month", "Hours", "Ref"], todo.slice(0, 15).map((i) => [`P${i.priority}`, asStr(i.title, 140), i.owner, asStr(i.page, 80), i.start_month ?? "—", n(i.effort_hours), i.ref]))}${todo.length > 15 ? `\n${n(todo.length - 15)} more are in the work plan.` : ""}`;
      const acts = [...g.done.entries()].flatMap(([a, r]) => asArr(obj(r.output).actions).map(obj).map((x): Record<string, unknown> => ({ ...x, agent: a }))).sort((x, y) => (asNum(x.priority) ?? 9) - (asNum(y.priority) ?? 9)).slice(0, 15);
      return acts.length ? `No work plan has been built yet, so these are the agents' highest-priority recommendations.\n\n${mdTable(["Priority", "What", "Owner", "Page", "Hours", "From"], acts.map((x) => [`P${n(x.priority)}`, asStr(x.title, 140), asStr(x.owner), asStr(x.page, 80), n(x.effort_hours), `${label(x.agent as AgentKey)} ${asStr(x.id)}`]))}` : "";
    },
    risks: () => {
      const lost = wk("lost").slice(0, 10);
      const alerts = (L?.alerts ?? []).filter((a) => a.severity !== "info").slice(0, 10);
      const issues = rows(out("technical").issues, 200).filter((x) => x.severity === "critical" || x.severity === "high").slice(0, 8);
      const decayed = rows(obj(out("past").pages).decayed, 8);
      const reasons = strList(obj(out("objective").feasibility).reasons, 5);
      return [
        lost.length ? `**Keywords losing position** — ${n(obj(W.counts).lost)} in the window ${asStr(W.from)} to ${asStr(W.to)} [Keyword analyser]\n\n${mdTable(["Keyword", "Was", "Now", "Clicks", "Likely reason"], lost.map((x) => [asStr(x.keyword), n(x.pos_prev), n(x.pos_now), n(x.clicks), asStr(x.reason, 160)]))}` : "",
        alerts.length ? `**Open alerts** [Live dashboard]\n\n${alerts.map((a) => `- **${a.title}** (${a.severity}) — ${a.reason ?? a.detail ?? ""}${a.action ? ` Next: ${a.action}` : ""}`).join("\n")}` : "",
        issues.length ? `**Critical and high technical issues** [Technical SEO]\n\n${mdTable(["Issue", "Severity", "URLs affected", "Fix"], issues.map((x) => [asStr(x.check, 120), asStr(x.severity), n(x.urls_affected), asStr(x.fix, 110)]))}` : "",
        decayed.length ? `**Pages that have lost traffic** [Past organic performance]\n\n${mdTable(["Page", "Clicks", "Change"], decayed.map((x) => [asStr(pick(x, "page", "url"), 100), n(x.clicks), n(pick(x, "delta", "change", "trend_pct"))]))}` : "",
        reasons.length ? `**Why the objective is at risk** [Objective]\n\n${reasons.map((x) => `- ${x}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
    },
    competitors: () => {
      const sov = (L?.sov.overall ?? []).map(obj).slice(0, 10);
      const comps = rows(out("competitors").competitors, 10);
      const gap = rows(obj(out("competitors").keyword_gap).missing, 10);
      return [
        sov.length ? `**Share of voice** (third-party estimate) [Live dashboard]\n\n${mdTable(["Domain", "Share of voice"], sov.map((x) => [`${asStr(x.domain)}${x.is_brand ? " (brand)" : ""}`, pc(x.sov)]))}` : "",
        comps.length ? `**Competitors** (estimates) [Competitive intelligence]\n\n${mdTable(["Competitor", "Share of voice", "Est. traffic", "Top-10 keywords"], comps.map((x) => [asStr(pick(x, "name", "domain")), pc(x.sov), n(x.est_traffic), n(x.keywords_top10)]))}` : "",
        gap.length ? `**Keywords competitors rank for and the brand does not** [Competitive intelligence]\n\n${mdTable(["Keyword", "Volume (est.)", "Best competitor", "Their position"], gap.map((x) => [asStr(x.keyword), n(x.volume), asStr(x.best_competitor), n(x.position)]))}` : "",
      ].filter(Boolean).join("\n\n");
    },
    keywords: () => {
      const counts = (k: "30" | "60") => obj(win(k).counts);
      const mix = rows(out("keywords").mix, 10);
      const port = rows(out("keywords").portfolio, 400).sort((a, b) => (asNum(b.exp_clicks) ?? 0) - (asNum(a.exp_clicks) ?? 0)).slice(0, 10);
      const windows = (["30", "60"] as const).filter((k) => Object.keys(counts(k)).length);
      return [
        windows.length ? `**Keyword status** [Keyword analyser]\n\n${mdTable(["Window", "Winning", "Lost", "Holding"], windows.map((k) => [`${k} days`, n(counts(k).winning), n(counts(k).lost), n(counts(k).retention)]))}` : "",
        mix.length ? `**Portfolio mix** [Keyword selection]\n\n${mdTable(["Type", "Keywords", "Share"], mix.map((x) => [asStr(x.kw_type), n(x.count), pc(x.share)]))}` : "",
        port.length ? `**Keywords with the most expected clicks** [Keyword selection]\n\n${mdTable(["Keyword", "Now", "Target", "By", "Expected clicks"], port.map((x) => [asStr(x.keyword), n(x.position), n(x.target_position), asStr(x.target_month), n(x.exp_clicks)]))}` : "",
      ].filter(Boolean).join("\n\n");
    },
    progress: () => [
      L?.objective.statement ? `Objective: ${L.objective.statement}` : "",
      kpiTable(),
      L?.objective.feasibility ? `Feasibility: **${L.objective.feasibility}** [Objective].` : "",
      g.available.includes("plan") ? `Work plan: ${p.progress.done} of ${p.progress.items} items done (${n(p.progress.hours_done)} of ${n(p.progress.hours_total)} hours); ${p.progress.beyond_capacity} item(s) need more capacity than the brief gives [Work plan].` : "",
    ].filter(Boolean).join("\n\n"),
    site: () => {
      const t = out("technical");
      const areas = rows(t.areas, 12);
      const issues = rows(t.issues, 200).slice(0, 8);
      const meta = obj(obj(out("onpage").metadata).counts);
      return [
        asNum(t.score) != null ? `Technical health score: **${n(t.score)}** out of 100 [Technical SEO].` : "",
        areas.length ? mdTable(["Area", "Score", "Pass", "Warn", "Fail"], areas.map((x) => [asStr(x.area), n(x.score), n(x.pass), n(x.warn), n(x.fail)])) : "",
        issues.length ? `**Top issues** [Technical SEO]\n\n${mdTable(["Issue", "Severity", "URLs", "Fix"], issues.map((x) => [asStr(x.check, 120), asStr(x.severity), n(x.urls_affected), asStr(x.fix, 110)]))}` : "",
        Object.keys(meta).length ? `**Page titles and descriptions** [On-page content]\n\n${mdTable(["Check", "Pages"], Object.entries(meta).map(([k, v]) => [k.replace(/_/g, " "), n(v)]))}` : "",
      ].filter(Boolean).join("\n\n");
    },
    ai: () => {
      const eng = rows(out("ai").engines, 10);
      const fails = rows(out("ai").readiness, 40).filter((x) => x.status === "fail").slice(0, 6);
      return [
        eng.length ? `**AI engines** (rates over repeated runs) [AI visibility]\n\n${mdTable(["Engine", "Prompts", "Runs", "Mentioned", "Cited"], eng.map((x) => [asStr(x.engine), n(x.prompts), n(x.runs), pc(x.mention_rate), pc(x.citation_rate)]))}` : "",
        fails.length ? `**Readiness checks that fail** [AI visibility]\n\n${fails.map((x) => `- ${asStr(x.check)} — ${asStr(x.note, 200)}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
    },
  };
}

function rulesReport(c: Campaign, plan: ReportPlan, g: Gathered, req: CustomRequest) {
  const S = rulesSections(c, g);
  const parts = [`# ${plan.title}`,
    `_Written from the computed figures alone — no language model was available${req.prompt ? ", so your request was matched to topics by its words" : ""}. Topics: ${plan.focus.map((f) => FOCUS[f].label).join(", ")}._`];
  for (const f of plan.focus) {
    const body = S[f]();
    const missing = FOCUS[f].sources.filter((s) => s !== "live" && s !== "plan" && !g.done.has(s as AgentKey)).map((s) => label(s));
    parts.push(`## ${FOCUS[f].label}`, body || `Not available — nothing computed for this topic yet.${missing.length ? ` It needs a finished run of: ${missing.join(", ")}.` : ""}`);
  }
  return parts.join("\n\n");
}

// ───────────────────────── compose ─────────────────────────

const modelLabel = (m: string) => ANTHROPIC_MODELS.find((x) => x.id === m)?.label ?? m;
const briefNumbers = (c: Campaign) => {
  const t = c.targets ?? {};
  return [t.organic_sessions, t.non_brand_clicks, t.leads, t.sales, t.revenue, t.sov_pct, c.platform?.content_per_month, c.platform?.dev_hours_per_month, c.tracked_keywords, c.business_value?.aov, c.business_value?.lead_value, c.business_value?.lead_to_sale_pct, 14, 30, 60, 100]
    .filter((x): x is number => typeof x === "number");
};

function defaultLlm(tenantId: string, campaignId: string): Llm {
  return async (o) => {
    try {
      return await runLLM({ tenantId, campaignId, task: "custom_report", system: o.system, prompt: o.prompt, json: o.json, override: o.maxTokens ? { maxTokens: o.maxTokens } : undefined });
    } catch (e) {
      if (!(e instanceof LLMUnavailable)) console.error(`[custom report] model call failed: ${(e as Error).message}`);
      return null;
    }
  };
}

async function traceNumbers(markdown: string, data: unknown, c: Campaign): Promise<Checks | null> {
  const file = path.join(os.tmpdir(), `scm-custom-check-${crypto.randomUUID()}.json`);
  fs.writeFileSync(file, JSON.stringify(data));
  try {
    return await runPy<Checks>("reports_custom_check", { markdown, data_path: file, brief_numbers: briefNumbers(c) }, { timeoutMs: 120_000 });
  } catch (e) {
    console.error(`[custom report] number check: ${(e as Error).message}`);
    return null;
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export async function composeReport(tenantId: string, c: Campaign, req: CustomRequest, llm: Llm = defaultLlm(tenantId, c.id)): Promise<Composed> {
  const g = await gather(tenantId, c);
  if (!g.done.size) throw unprocessable("There is nothing to report on yet", "Run the campaign builder first — a custom report is written from the agents' finished results.");
  const ticked = uniq(req.focus.filter(isFocus));
  const matched = FOCUS_KEYS.filter((k) => FOCUS[k].words.test(req.prompt));
  const focus: FocusKey[] = ticked.length || matched.length ? uniq([...ticked, ...matched]) : ["summary", "wins", "actions"];
  const sourcesFor = (fs_: FocusKey[]) => uniq(fs_.flatMap((f) => FOCUS[f].sources)).filter((s) => g.available.includes(s)).slice(0, 12);
  let plan: ReportPlan = {
    title: `${c.brand} — ${focus.map((f) => FOCUS[f].label).join(" · ")}`.slice(0, 120),
    understood_as: `Covers: ${focus.map((f) => FOCUS[f].label.toLowerCase()).join(", ")}${matched.length && req.prompt ? " (matched from the words of your request and the topics you ticked)" : ""}.`,
    focus, sources: sourcesFor(focus), sections: focus.map((f) => ({ heading: FOCUS[f].label, purpose: FOCUS[f].hint })), out_of_scope: [],
  };
  let cost = 0;
  const r1 = await llm({ system: INTENT_SYSTEM, prompt: intentPrompt(c, req, g), json: true, maxTokens: 3000 });
  if (r1) {
    cost += r1.costUsd ?? 0;
    plan = readPlan(r1.json, g, ticked, plan) ?? plan;
  }
  const budget = Math.max(5000, Math.min(16000, Math.floor(170_000 / Math.max(1, plan.sources.length))));
  const pack = Object.fromEntries(plan.sources.map((k) => [k, packSource(k, g, budget)]));
  const r2 = await llm({ system: writeSystem(req), prompt: writePrompt(c, req, plan, pack) });
  const written = r2 && r2.text.trim().length > 200 ? tidy(r2.text, plan.title) : null;
  if (r2) cost += r2.costUsd ?? 0;
  const markdown = written ?? rulesReport(c, plan, g, req);
  // The figures are traced to exactly what the text was written from.
  const data = written ? { pack, request: req.prompt, brief: briefBlock(c) }
    : { agents: Object.fromEntries([...g.done.entries()].map(([a, r]) => [a, r.output])), plan: planData(g), live: g.live ? liveData(g.live) : null, brief: briefBlock(c) };
  const checks = await traceNumbers(markdown, data, c);
  const title = asStr(/^#\s+(.+)$/m.exec(markdown)?.[1], 160) || plan.title;
  return {
    title, understood_as: plan.understood_as, plan, markdown, sources: plan.sources.map((k) => ({ key: k, label: label(k) })), checks,
    mode: written ? "llm" : "rules", model: written ? `${modelLabel(r2!.model)}${r2!.fallback ? " (stand-in)" : ""}` : null, cost_usd: cost ? Math.round(cost * 10000) / 10000 : null,
  };
}

// ───────────────────────── stored reports ─────────────────────────

/** Reports being written in this process; a 'writing' row that is not here was cut off by a restart. */
const RUNNING = ((globalThis as unknown as { __scmCustomReports?: Map<string, string> }).__scmCustomReports ??= new Map<string, string>());
export type CustomReportRow = Omit<Composed, "plan" | "markdown"> & { id: string; status: "writing" | "done" | "failed"; request: CustomRequest; error: string | null; created_at: string; finished_at: string | null; plan?: ReportPlan; markdown?: string };
const LIST = `id, status, title, understood_as, request, sources, checks, mode, model, cost_usd, error, created_at, finished_at`;

export async function listCustomReports(tenantId: string, campaignId: string): Promise<CustomReportRow[]> {
  return tx([tenantId], async (q) => {
    await q.q(`update custom_reports set status = 'failed', finished_at = now(), error = 'Interrupted — the app restarted while this report was being written. Write it again.'
               where campaign_id = $1 and status = 'writing' and not (id = any($2::uuid[]))`, [campaignId, [...RUNNING.keys()]]);
    return q.q<CustomReportRow>(`select ${LIST} from custom_reports where campaign_id = $1 order by created_at desc limit 50`, [campaignId]);
  });
}

export const agentsDone = async (tenantId: string, campaignId: string) =>
  (await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId])))?.n ?? 0;

export const getCustomReport = (tenantId: string, campaignId: string, id: string) =>
  tx([tenantId], (q) => q.one<CustomReportRow>(`select ${LIST}, plan, markdown from custom_reports where campaign_id = $1 and id = $2`, [campaignId, id]));

export const deleteCustomReport = async (tenantId: string, campaignId: string, id: string) =>
  (await tx([tenantId], (q) => q.q(`delete from custom_reports where campaign_id = $1 and id = $2 and status <> 'writing' returning id`, [campaignId, id]))).length > 0;

/** Store the request and write the report in the background; the page polls the list until it is done. */
export async function startCustomReport(tenantId: string, c: Campaign, req: CustomRequest, llm?: Llm): Promise<{ id: string }> {
  if ([...RUNNING.values()].filter((x) => x === c.id).length >= 2) throw conflict("Two reports are already being written for this campaign", "Wait for one of them to finish, then ask again.");
  if (!(await agentsDone(tenantId, c.id))) throw unprocessable("There is nothing to report on yet", "Run the campaign builder first — a custom report is written from the agents' finished results.");
  const id = crypto.randomUUID();
  RUNNING.set(id, c.id);
  const draft = req.prompt.trim().split("\n")[0].slice(0, 110) || req.focus.map((f) => FOCUS[f].label).join(" & ") || "Custom report";
  try {
    await tx([tenantId], (q) => q.q(`insert into custom_reports (id, tenant_id, campaign_id, request, title) values ($1,$2,$3,$4::jsonb,$5)`, [id, tenantId, c.id, JSON.stringify(req), draft]));
  } catch (e) {
    RUNNING.delete(id);
    throw e;
  }
  const release = (await import("../awake")).keepAwake("custom report");
  void (async () => {
    try {
      const r = await composeReport(tenantId, c, req, llm);
      await tx([tenantId], (q) => q.q(
        `update custom_reports set status = 'done', title = $2, understood_as = $3, plan = $4::jsonb, markdown = $5, sources = $6::jsonb, checks = $7::jsonb, mode = $8, model = $9, cost_usd = $10, finished_at = now() where id = $1`,
        [id, r.title, r.understood_as, JSON.stringify(r.plan), r.markdown, JSON.stringify(r.sources), r.checks ? JSON.stringify(r.checks) : null, r.mode, r.model, r.cost_usd]));
    } catch (e) {
      console.error(`[custom report] ${(e as Error).message}`);
      await tx([tenantId], (q) => q.q(`update custom_reports set status = 'failed', error = $2, finished_at = now() where id = $1`, [id, (e as Error).message.slice(0, 600)])).catch(() => {});
    } finally {
      RUNNING.delete(id);
      release();
    }
  })();
  return { id };
}

export async function exportCustomReport(tenantId: string, c: Campaign, id: string, format: FormatKey): Promise<{ bytes: Buffer; filename: string; contentType: string } | null> {
  const r = await getCustomReport(tenantId, c.id, id);
  if (!r) return null;
  if (r.status !== "done") throw conflict(r.status === "writing" ? "This report is still being written" : "This report could not be written", r.status === "writing" ? "Download it when it shows as ready." : r.error ?? undefined);
  const req = obj(r.request) as Partial<CustomRequest>;
  const payload = {
    generated_at: new Date().toISOString(),
    campaign: { id: c.id, name: c.name, brand: c.brand, category: c.category, brand_url: c.brand_url, start_date: c.start_date, end_date: c.end_date, geography: c.geography, objective: c.objective, is_demo: c.is_demo },
    report: {
      title: r.title, markdown: r.markdown ?? "", understood_as: r.understood_as, sources: asArr(r.sources).map((s) => asStr(obj(s).label)).filter(Boolean), checks: r.checks, mode: r.mode, model: r.model, created_at: r.created_at,
      request: { prompt: asStr(req.prompt, 4000), focus_labels: asArr(req.focus).map((f) => FOCUS[f as FocusKey]?.label).filter(Boolean), audience_label: AUDIENCES[req.audience as AudienceKey]?.label ?? "", length: LENGTHS[req.length as LengthKey]?.label ?? "" },
    },
  };
  const tmp = crypto.randomUUID();
  const payloadPath = path.join(os.tmpdir(), `scm-custom-${tmp}.json`), out = path.join(os.tmpdir(), `scm-custom-${tmp}.${format}`);
  fs.writeFileSync(payloadPath, JSON.stringify(payload));
  try {
    await runPy("reports_build", { payload_path: payloadPath, out, kind: `custom_${format}` }, { timeoutMs: 180_000 });
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return { bytes: fs.readFileSync(out), filename: `${slug(c.brand) || "brand"}-${slug(r.title).slice(0, 50) || "custom-report"}-${new Date().toISOString().slice(0, 10)}.${format}`, contentType: FORMATS[format].type };
  } finally {
    fs.rmSync(payloadPath, { force: true });
    fs.rmSync(out, { force: true });
  }
}
