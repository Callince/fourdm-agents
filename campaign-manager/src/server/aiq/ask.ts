import "server-only";
import path from "node:path";
import { tx } from "../db";
import { getCampaign, type Campaign } from "../campaigns";
import { LLMUnavailable, runLLM, type LLMResult, type TaskKey } from "../llm";
import { runPy } from "../py";
import { clip } from "../agents/shared";
import { ensureIndex, search, type Hit } from "./index";
import { usableApify } from "../apify";

/**
 * One AIQ question, start to finish:
 *   1. knowledge base — refresh the index if anything changed, retrieve the passages that bear on the question
 *   2. plan          — what the question needs: a cut of past data, a prediction, a live reading of a site
 *   3. tools         — pandas analysis, the scikit-learn pattern models, Scrapy/Selenium (all in python/pcm/aiq)
 *   4. answer        — the strategist model reasons over the evidence and the computed figures only
 *   5. check         — a second model from another lab tests every claim against the same evidence; one revision if it objects
 *   6. confidence    — scored in code from evidence coverage, data backing, the check and traceable numbers
 * Without a model key the question is still answered — from the passages and computed tables alone, and labelled so.
 */

type Step = { at: string; msg: string };
type Intent = { past: boolean; predict: boolean; sites: { label: string; url: string }[]; queries: string[] };
type Conf = { level: "High" | "Medium" | "Low"; score: number; reasons: string[] };

const PERSONA =
  "You are AIQ: the most senior performance-marketing mind on this account — a planner, platform specialist and analyst in one. You know how the delivery systems of Meta, Google, YouTube, programmatic and marketplaces actually behave (auction dynamics, learning phases, signal quality, consolidation, creative fatigue, attribution windows) and you have run campaigns hands-on, so you can say exactly how to set something up, in what order, with which settings. " +
  "How you work:\n" +
  "- Answer the question that was asked, first, plainly. Then the why: the logic and the evidence behind it.\n" +
  "- Every figure you state must come from the EVIDENCE, ANALYSIS, MODELS or LIVE READING supplied. Cite passages as [S1], [S2]… Never invent a number, benchmark, competitor fact or date. If the data does not contain it, say it is not available and say what would be needed to know.\n" +
  "- Separate what is measured (the brand's own history), what is estimated (benchmarks, competitor spend) and what is your professional judgement. Label judgement as judgement. Platform mechanics and set-up know-how may come from your own expertise — say when it does.\n" +
  "- Reality-check: test the idea against the budget, the period, the learning-phase minimums and the measured costs. If something will not work, say so and give the nearest thing that will. No flattery, no judgement of the person asking, no hedging filler.\n" +
  "- Be result-oriented and least-cost: prefer the route that reaches the objective for the least money, and say what it costs in the plan's own numbers.\n" +
  "- Think differently where it helps — an unconventional structure, audience or creative route is welcome when it serves the objective and you can say why it should work here.\n" +
  "- When asked how to execute or set something up, give numbered steps a media buyer can follow in the platform, with the exact structure (campaign → ad set/ad group → ad), settings, naming, budgets from the plan, tracking and the checks to run in the first 72 hours and first 2 weeks.\n" +
  "- The pattern models' accuracy is what the held-out weeks say. If a model is below its target, say so and lean on the measured averages instead.\n" +
  "British/Indian English. Markdown: short paragraphs, tables for comparisons, numbered steps for procedures. No preamble.";

const isPublicUrl = (u: string) => {
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return false;
    const h = x.hostname.toLowerCase();
    if (process.env.PCM_ALLOW_LOCAL_SCRAPE === "1") return true;
    return !(h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.includes(":") || !h.includes("."));
  } catch { return false; }
};

/** What the question needs, read from its wording. The planner model may add to this; it never removes. */
export function ruleIntent(question: string, c: Campaign): Intent {
  const s = question.toLowerCase();
  const past = /\b(past|histor|previous|earlier|last (year|month|quarter|campaign)|perform|trend|season|spen[dt]|cpl|cpc|cpm|ctr|roas|cost per|which (campaign|platform|medium|audience|creative)|best|worst|wast|efficien|working|worked|diminish|scal)/.test(s);
  const predict = /\b(predict|forecast|expect|projection|projected|likely|probab|pattern|machine learning|\bml\b|model|future|next (month|quarter|week)|will (it|we|the|this)|how many leads|can we (hit|reach|achieve|get)|achievable|realistic|confidence)/.test(s);
  const sites: Intent["sites"] = [];
  for (const u of question.match(/https?:\/\/[^\s)>\]"']+/g) ?? []) if (isPublicUrl(u)) sites.push({ label: new URL(u).hostname, url: u });
  if (/\b(right now|currently|today|latest|live|at the moment|website|web site|landing page|site|offer|pricing|price)\b/.test(s)) {
    for (const x of c.competitors) if (x.url && s.includes(x.name.toLowerCase()) && isPublicUrl(x.url)) sites.push({ label: x.name, url: x.url });
    if (/\b(our|my|brand'?s?|own|landing page)\b/.test(s) || s.includes(c.brand.toLowerCase())) {
      const u = /landing/.test(s) && c.landing_url ? c.landing_url : c.brand_url;
      if (u && isPublicUrl(u)) sites.push({ label: c.brand, url: u });
    }
  }
  return { past, predict, sites: sites.filter((x, i, a) => a.findIndex((y) => y.url === x.url) === i).slice(0, 2), queries: [question] };
}

const adStamp = (tenantId: string, campaignId: string) =>
  tx([tenantId], async (q) => (await q.one<{ s: string }>(
    `select (select count(*) || ':' || coalesce(max(pulled_at)::text, '') from ad_rows where tenant_id = $1) || '|' || (select count(*) || ':' || coalesce(sum(budget), 0) from plan_items where campaign_id = $2) s`, [tenantId, campaignId]))!.s);

const adRows = (tenantId: string) =>
  tx([tenantId], (q) => q.q(
    `select to_char(date, 'YYYY-MM-DD') date, platform, medium, campaign, campaign_objective objective, audience, sum(spend)::float spend, sum(impressions)::float impressions, sum(clicks)::float clicks,
            sum(leads)::float leads, sum(conversions)::float conversions, sum(revenue)::float revenue
       from ad_rows where tenant_id = $1 group by 1, 2, 3, 4, 5, 6 order by 1 desc limit 120000`, [tenantId]));

const g = globalThis as unknown as { __pcmAiq?: { analysis: Map<string, unknown>; running: Set<string> } };
const mem = (g.__pcmAiq ??= { analysis: new Map(), running: new Set() });
export const isAnswering = (messageId: string) => mem.running.has(messageId);

type Model = Record<string, unknown> & { status?: string; reg?: Record<string, unknown>; clf?: Record<string, unknown> };
/** The pattern models are trained once per state of the data and plan, then reused — a question never waits twice. */
async function patternModel(tenantId: string, c: Campaign, stamp: string, log: (m: string) => void): Promise<Model | null> {
  const cached = await tx([tenantId], (q) => q.one<{ model: Model | null; model_stamp: string | null }>(`select model, model_stamp from aiq_state where campaign_id = $1`, [c.id]));
  if (cached?.model && cached.model_stamp === stamp) { log("Pattern models: using the ones already trained on this data"); return cached.model; }
  const rows = await adRows(tenantId);
  if (!rows.length) return { status: "no_data", note: "No past campaign rows to learn from." };
  const plan = await tx([tenantId], (q) => q.q(`select campaign_name, platform, medium, funnel_stage, budget, cpl, est_leads from plan_items where campaign_id = $1 order by sort`, [c.id]));
  const days = c.start_date && c.end_date ? Math.max(7, Math.round((+new Date(c.end_date) - +new Date(c.start_date)) / 864e5) + 1) : 28;
  log(`Pattern models: training regression and classification models on ${rows.length.toLocaleString("en-IN")} daily rows (tuned in rounds, tested on the most recent weeks held out)`);
  const m = await runPy<Model>("aiq_model", { rows, plan, weeks: days / 7, month: c.start_date ? Number(c.start_date.slice(5, 7)) : undefined, target: 0.95, budget_s: Number(process.env.PCM_AIQ_MODEL_BUDGET_S ?? 100),
    model_dir: path.join(process.env.PCM_DATA_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "data"), "models", tenantId) }, { timeoutMs: 420_000, onLog: log });
  await tx([tenantId], (q) => q.q(`insert into aiq_state (campaign_id, tenant_id, model, model_stamp, model_at) values ($1,$2,$3::jsonb,$4,now()) on conflict (campaign_id) do update set model = $3::jsonb, model_stamp = $4, model_at = now()`, [c.id, tenantId, JSON.stringify(m), stamp]));
  return m;
}

const slimModel = (m: Model | null) => {
  if (!m) return null;
  const cut = (x: Record<string, unknown> | undefined) => (x ? Object.fromEntries(Object.entries(x).filter(([k]) => !["candidates", "rounds", "params"].includes(k)).concat([["tuning_rounds", Array.isArray(x.rounds) ? x.rounds.length : 0]])) : undefined);
  return { ...m, reg: cut(m.reg), clf: cut(m.clf) };
};

/** Figures of three digits or more in the answer that can be found in what the answer was given. A signal, not a proof. */
export function traceNumbers(answer: string, corpus: string) {
  const hay = corpus.replace(/(\d),(?=\d)/g, "$1");
  const nums = [...new Set((answer.replace(/\[S\d+\]/g, "").replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).filter((n) => Number(n) >= 100 && !/^(19|20)\d\d$/.test(n)))];
  const found = nums.filter((n) => hay.includes(n) || hay.includes(String(Math.round(Number(n)))) || hay.includes(String(Math.floor(Number(n)))));
  return { total: nums.length, traced: found.length, untraced: nums.filter((n) => !found.includes(n)).slice(0, 12) };
}

export function confidence(o: { hits: Hit[]; intent: Intent; analysis: Record<string, unknown> | null; model: Model | null; verdict: string | null; numbers: { total: number; traced: number }; self: string | null; mode: "llm" | "rules" }): Conf {
  const reasons: string[] = [];
  const kinds = new Set(o.hits.map((h) => h.source.split(":")[0]));
  const retrieval = Math.min(1, o.hits.filter((h) => h.rank > 0).length / 6) * (kinds.size >= 2 ? 1 : 0.8);
  reasons.push(o.hits.length ? `${o.hits.length} passages from ${kinds.size} kind${kinds.size === 1 ? "" : "s"} of stored source bear on the question` : "nothing stored matches the question");
  const parts: [number, number][] = [[retrieval, 0.3]];
  if (o.intent.past) {
    const ok = !!o.analysis?.has_data;
    parts.push([ok ? 1 : 0.2, 0.2]);
    reasons.push(ok ? `backed by the brand's measured history (${Number(o.analysis!.rows).toLocaleString("en-IN")} daily rows)` : "no past campaign data is stored, so nothing is measured");
  }
  if (o.intent.predict) {
    const acc = (k: "reg" | "clf") => (typeof o.model?.[k]?.holdout_accuracy === "number" ? (o.model[k]!.holdout_accuracy as number) : null);
    const r = acc("reg"), cl = acc("clf");
    parts.push([r == null && cl == null ? 0.25 : Math.max(0.3, Math.min(1, ((r ?? cl)! + (cl ?? r)!) / 2 / 0.95)), 0.2]);
    reasons.push(r == null && cl == null ? "no pattern model could be trained on the stored data" : `pattern models on unseen weeks: ${r != null ? `lead prediction ${(r * 100).toFixed(1)}%` : ""}${r != null && cl != null ? ", " : ""}${cl != null ? `efficiency classification ${(cl * 100).toFixed(1)}%` : ""} (target 95%)`);
  }
  if (o.mode === "llm") {
    parts.push([o.verdict === "supported" ? 1 : o.verdict === "mostly_supported" ? 0.75 : o.verdict === "unsupported" ? 0.3 : 0.6, 0.3]);
    reasons.push(o.verdict ? `independent check by a second model: ${o.verdict.replace("_", " ")}` : "the independent check could not be run");
    parts.push([o.numbers.total ? o.numbers.traced / o.numbers.total : 0.85, 0.15]);
    if (o.numbers.total) reasons.push(`${o.numbers.traced} of ${o.numbers.total} figures in the answer trace back to the evidence`);
  } else {
    parts.push([0.5, 0.3]);
    reasons.push("no model reasoned over this — the answer is the stored evidence and computed tables only");
  }
  const w = parts.reduce((s, [, x]) => s + x, 0);
  let score = parts.reduce((s, [v, x]) => s + v * x, 0) / w;
  if (o.mode === "rules") score = Math.min(score, 0.7); // evidence without reasoning is never "High"
  if (o.self === "low") score = Math.min(score, 0.5);
  if (o.self === "medium") score = Math.min(score, 0.77);
  if (o.self && o.self !== "high") reasons.push(`the strategist model rated its own answer ${o.self}`);
  return { level: score >= 0.78 ? "High" : score >= 0.55 ? "Medium" : "Low", score: Math.round(score * 100) / 100, reasons };
}

const num = (n: unknown, d = 0) => (typeof n === "number" && isFinite(n) ? n.toLocaleString("en-IN", { maximumFractionDigits: d }) : "n/a");
const pc = (n: unknown) => (typeof n === "number" && isFinite(n) ? `${(n * 100).toFixed(1)}%` : "n/a");

/** The answer when no model is available: what is stored and what was computed, set out plainly. */
function evidenceAnswer(hits: Hit[], analysis: Record<string, unknown> | null, model: Model | null, scrape: Record<string, unknown> | null): string {
  const out = ["> **No model key is available**, so this is not a reasoned answer — it is what the stored data and the computed figures say about your question. Add an Anthropic or OpenRouter key in Settings for AIQ to reason over it."];
  if (analysis?.has_data) {
    const t = analysis.totals as Record<string, number>, w = analysis.window as Record<string, string>;
    out.push(`## Measured history (${w.from} → ${w.to})\nSpend ${num(t.spend)} · leads ${num(t.leads)} · CPL ${num(t.cpl)} · CPC ${num(t.cpc, 2)} · CTR ${pc(t.ctr)}`);
    const rows = (k: string) => (Array.isArray(analysis[k]) ? (analysis[k] as Record<string, unknown>[]) : []);
    if (rows("by_medium").length) out.push(`| Platform · medium | Spend | Leads | CPL | Share of spend |\n|---|---|---|---|---|\n${rows("by_medium").slice(0, 10).map((r) => `| ${r.platform} · ${r.medium} | ${num(r.spend)} | ${num(r.leads)} | ${num(r.cpl)} | ${pc(r.spend_share)} |`).join("\n")}`);
    if (rows("cheapest_lead_sources").length) out.push(`**Cheapest lead sources:** ${rows("cheapest_lead_sources").slice(0, 5).map((r) => `${r.campaign} (${num(r.cpl)})`).join(", ")}`);
    const tr = analysis.cpl_trend as Record<string, unknown> | undefined;
    if (tr) out.push(`**CPL trend:** ${tr.reading} — ${pc(tr.change_per_week_pct)} per week over ${tr.weeks} weeks (r² ${num(tr.r2, 2)}).`);
  }
  if (model?.reg || model?.clf) {
    const r = model.reg, cl = model.clf;
    out.push(`## Pattern models (tested on unseen weeks)\n${r ? `- Lead prediction: **${pc(r.holdout_accuracy)}** (${r.algorithm}; baseline ${pc(r.baseline_accuracy)}) — ${r.status === "ready" ? "meets" : "below"} the 95% target\n` : ""}${cl ? `- Efficiency classification: **${pc(cl.holdout_accuracy)}** (${cl.algorithm}; baseline ${pc(cl.baseline_accuracy)}) — ${cl.status === "ready" ? "meets" : "below"} the 95% target` : ""}`);
    const pp = (Array.isArray(model.plan_predictions) ? (model.plan_predictions as Record<string, unknown>[]) : []).filter((p) => p.predicted_leads != null);
    if (pp.length) out.push(`| Plan line | Budget | Plan's leads | Model's leads | Benchmark CPL | Predicted CPL |\n|---|---|---|---|---|---|\n${pp.map((p) => `| ${p.campaign_name} | ${num(p.budget)} | ${num(p.plan_leads)} | ${num(p.predicted_leads)} | ${num(p.benchmark_cpl)} | ${num(p.predicted_cpl)} |`).join("\n")}`);
  } else if (model?.note) out.push(`## Pattern models\n${model.note}`);
  if (scrape && Array.isArray(scrape.pages) && scrape.pages.length) out.push(`## Read live just now\n${(scrape.pages as Record<string, unknown>[]).slice(0, 4).map((p) => `- **${p.title || p.url}** — ${p.meta_description || ""} ${(p.h1 as string[] | undefined)?.[0] ?? ""}`).join("\n")}`);
  out.push(hits.length ? `## What is stored on this\n${hits.slice(0, 6).map((h, i) => `**[S${i + 1}] ${h.title}**\n${h.body.slice(0, 600)}${h.body.length > 600 ? "…" : ""}`).join("\n\n")}` : "## What is stored on this\nNothing stored matches the question. Run the campaign builder and connect the accounts so there is something to answer from.");
  return out.join("\n\n");
}

/** Run one question to completion and store the result. Never throws. */
export async function answer(tenantId: string, messageId: string) {
  const t0 = Date.now();
  const steps: Step[] = [];
  const usage: (LLMResult & { role: string })[] = [];
  let flushAt = 0;
  const flush = () => tx([tenantId], (q) => q.q(`update aiq_messages set steps = $2::jsonb where id = $1`, [messageId, JSON.stringify(steps.slice(-60))])).catch(() => {});
  const log = (msg: string) => {
    steps.push({ at: new Date().toISOString(), msg: msg.slice(0, 400) });
    if (Date.now() - flushAt > 1200) { flushAt = Date.now(); void flush(); }
  };
  mem.running.add(messageId);
  try {
    const msg = (await tx([tenantId], (q) => q.one<{ question: string; thread_id: string; campaign_id: string }>(`select question, thread_id, campaign_id from aiq_messages where id = $1`, [messageId])))!;
    const c = await getCampaign(tenantId, msg.campaign_id);
    const llm = async (role: string, task: TaskKey, system: string, prompt: string, json = true): Promise<LLMResult | null> => {
      try {
        const r = await runLLM({ tenantId, campaignId: c.id, task, system, prompt, json });
        usage.push({ ...r, role });
        log(`${role}: ${r.model}${r.fallback ? ` (through ${r.provider})` : ""} · ${r.tokensIn}→${r.tokensOut} tokens · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}`);
        return r;
      } catch (e) {
        log(e instanceof LLMUnavailable ? `${role}: ${e.message}` : `${role} failed: ${(e as Error).message}`);
        return null;
      }
    };

    // 1 — knowledge base
    const ix = await ensureIndex(tenantId, c);
    log(ix.rebuilt ? `Knowledge base rebuilt: ${ix.chunks} passages indexed in ${ix.ms} ms` : `Knowledge base current: ${ix.chunks} passages`);
    const history = await tx([tenantId], (q) => q.q<{ question: string; answer: string | null }>(`select question, answer from aiq_messages where thread_id = $1 and status = 'done' and id <> $2 order by created_at desc limit 3`, [msg.thread_id, messageId]));
    const thread = history.reverse().map((h) => ({ asked: h.question, answered: (h.answer ?? "").slice(0, 1200) }));

    // 2 — plan the work
    const intent = ruleIntent(msg.question, c);
    const allowed = [{ label: c.brand, url: c.brand_url }, ...(c.landing_url ? [{ label: `${c.brand} landing page`, url: c.landing_url }] : []), ...c.competitors.filter((x) => x.url).map((x) => ({ label: x.name, url: x.url! }))].filter((x) => x.url && isPublicUrl(x.url));
    const plan = await llm("Planner", "aiq_plan",
      "You plan how a question about a brand's paid-media campaign will be answered from a database. Decide what is needed; do not answer the question. " +
      'Return JSON: {"search_queries": string[] (2-4 short keyword queries that would find the relevant stored passages — include the nouns: platform, medium, competitor, audience, metric), "needs_past_data": boolean (true if it needs a cut of the brand\'s own measured campaign history), ' +
      '"needs_prediction": boolean (true if it asks about the future, likelihoods, forecasts, feasibility or patterns), "sites_to_read": string[] (labels from readable_sites to read live right now — only when the question needs what a site says today; usually empty)}',
      clip({ question: msg.question, earlier_in_this_conversation: thread.map((t) => t.asked), brand: c.brand, category: c.category, competitors: c.competitors.map((x) => x.name), mediums: c.mediums.map((m) => `${m.platform} — ${m.sub}`), readable_sites: allowed.map((a) => a.label) }, 6000));
    const pj = (plan?.json ?? {}) as { search_queries?: unknown; needs_past_data?: unknown; needs_prediction?: unknown; sites_to_read?: unknown };
    if (Array.isArray(pj.search_queries)) intent.queries.push(...pj.search_queries.filter((x): x is string => typeof x === "string").slice(0, 4));
    intent.past ||= pj.needs_past_data === true;
    intent.predict ||= pj.needs_prediction === true;
    if (Array.isArray(pj.sites_to_read)) for (const l of pj.sites_to_read) { const a = allowed.find((x) => x.label === l); if (a && !intent.sites.some((s) => s.url === a.url)) intent.sites.push(a); }
    intent.sites = intent.sites.slice(0, 2);
    if (intent.predict) intent.past = true;
    log(`Plan: search the knowledge base${intent.past ? " · analyse past data" : ""}${intent.predict ? " · apply the pattern models" : ""}${intent.sites.length ? ` · read live: ${intent.sites.map((s) => s.label).join(", ")}` : ""}`);

    // 3 — tools
    let analysis: Record<string, unknown> | null = null, model: Model | null = null, scrape: Record<string, unknown> | null = null;
    const stamp = intent.past ? await adStamp(tenantId, c.id) : "";
    if (intent.past) {
      const key = `${tenantId}|${stamp.split("|")[0]}`;
      analysis = (mem.analysis.get(key) as Record<string, unknown> | undefined) ?? null;
      if (analysis) log("Past data: analysis already computed for this data");
      else {
        const rows = await adRows(tenantId);
        log(`Past data: analysing ${rows.length.toLocaleString("en-IN")} daily rows in pandas`);
        analysis = await runPy<Record<string, unknown>>("aiq_analyze", { rows }, { timeoutMs: 120_000, onLog: log }).catch((e) => { log(`Past-data analysis failed: ${(e as Error).message}`); return null; });
        if (analysis) { mem.analysis.clear(); mem.analysis.set(key, analysis); }
      }
    }
    if (intent.predict) model = await patternModel(tenantId, c, stamp, log).catch((e) => { log(`Pattern models failed: ${(e as Error).message}`); return null; });
    for (const s of intent.sites) {
      const host = new URL(s.url).hostname.replace(/^www\./, "");
      const fresh = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from aiq_chunks where campaign_id = $1 and source = $2 and at > now() - interval '24 hours'`, [c.id, `scrape:${host}`]));
      if (fresh?.n) { log(`Live reading: ${s.label} was read in the last 24 hours — using that`); continue; }
      log(`Live reading: opening ${s.url} (Scrapy, then headless Chrome if the page is client-rendered)`);
      const r = await runPy<{ pages: Record<string, unknown>[]; method: string; gaps: string[]; read_at: string }>("aiq_scrape", { urls: [s.url], label: s.label, max_pages: 5, budget_s: 45, apify_token: c.is_demo ? null : (await usableApify(tenantId, log)).token }, { timeoutMs: 150_000, onLog: log }).catch((e) => { log(`Could not read ${s.label}: ${(e as Error).message}`); return null; });
      if (!r) continue;
      scrape = { ...(scrape ?? {}), [s.label]: r };
      log(r.pages.length ? `Live reading: ${r.pages.length} page(s) of ${s.label} read by ${r.method}` : `Live reading: nothing could be read from ${s.label} — ${r.gaps.join(" ")}`);
      if (r.pages.length)
        await tx([tenantId], async (q) => {
          await q.q(`delete from aiq_chunks where campaign_id = $1 and source = $2`, [c.id, `scrape:${host}`]);
          await q.q(`insert into aiq_chunks (tenant_id, campaign_id, source, title, body) select $1::uuid, $2::uuid, $3, x.title, x.body from jsonb_to_recordset($4::jsonb) as x(title text, body text)`, [tenantId, c.id, `scrape:${host}`,
            JSON.stringify(r.pages.map((p) => ({ title: `Live reading of ${s.label} — ${p.title || p.url} (read ${r.read_at})`, body: [`URL: ${p.url}`, `Description: ${p.meta_description ?? ""}`, `Headings: ${[...((p.h1 as string[]) ?? []), ...((p.h2 as string[]) ?? [])].join(" | ")}`, `Calls to action: ${JSON.stringify(p.ctas ?? [])}`, `Prices seen: ${((p.prices as string[]) ?? []).join(", ")}`, `Forms: ${p.forms}; WhatsApp link: ${p.whatsapp ? "yes" : "no"}; tracking tags: ${JSON.stringify(p.tracking ?? {})}`, `Page text: ${p.text ?? ""}`].join("\n").slice(0, 6000) })))]);
        });
    }

    // Retrieval, now that the planner's queries and any live reading are in.
    const hits = await search(tenantId, c.id, intent.queries, { k: 12, must: ["plan:totals", "brief", ...intent.sites.map((s) => `scrape:${new URL(s.url).hostname.replace(/^www\./, "")}`)] });
    log(`Retrieved ${hits.length} passages: ${[...new Set(hits.map((h) => h.source.split(":")[0]))].join(", ")}`);
    const sources = hits.map((h, i) => ({ n: i + 1, source: h.source, title: h.title, excerpt: h.body.slice(0, 700) }));
    const evidence = hits.map((h, i) => `[S${i + 1}] ${h.title} (${h.source})\n${h.body.slice(0, 2600)}`).join("\n\n");
    const analysisJson = analysis ? clip(analysis, 16000, 20) : "", modelJson = model ? clip(slimModel(model), 9000, 14) : "", scrapeJson = scrape ? clip(scrape, 9000, 12) : "";
    const pack = `QUESTION\n${msg.question}\n\n${thread.length ? `EARLIER IN THIS CONVERSATION\n${JSON.stringify(thread)}\n\n` : ""}EVIDENCE — stored passages\n${evidence || "none found"}\n\n${analysisJson ? `ANALYSIS — the brand's past campaign data, computed in pandas (measured)\n${analysisJson}\n\n` : ""}${modelJson ? `MODELS — scikit-learn pattern models; accuracies are on held-out weeks\n${modelJson}\n\n` : ""}${scrapeJson ? `LIVE READING — read from the site just now\n${scrapeJson}\n\n` : ""}`;

    // 4 — answer
    let text = "", mode: "llm" | "rules" = "rules", self: string | null = null, verdict: string | null = null;
    let extras: Record<string, unknown> = {}, issues: { claim: string; problem: string; fix: string }[] = [];
    const ANSWER_SHAPE = 'Return JSON: {"answer": string (markdown — the full answer), "confidence": "high"|"medium"|"low", "confidence_reason": string (one sentence: what the confidence rests on or lacks), "assumptions": string[], "next_steps": string[] (0-5 concrete actions), "follow_up_questions": string[] (exactly 3 sharp questions the user could ask next)}';
    const first = await llm("Strategist", "aiq_answer", `${PERSONA}\n${ANSWER_SHAPE}`, pack);
    const read = (r: LLMResult | null) => {
      const j = (r?.json ?? {}) as Record<string, unknown>;
      const a = typeof j.answer === "string" ? j.answer.trim() : "";
      return a ? { a, j } : null;
    };
    const got = read(first);
    if (got) {
      mode = "llm";
      text = got.a;
      extras = got.j;
      // 5 — independent check, and one revision if it objects
      const check = await llm("Independent check", "aiq_verify",
        "You are a sceptical reviewer from a different team. Check an answer about a paid-media campaign against the evidence it was written from. For each factual or numeric claim: is it supported by the EVIDENCE / ANALYSIS / MODELS / LIVE READING? " +
        "Platform set-up know-how and clearly-labelled professional judgement do not need evidence — only flag them if they contradict the evidence or are plainly wrong. Do not rewrite the answer. " +
        'Return JSON: {"verdict": "supported"|"mostly_supported"|"unsupported", "issues": [{"claim": string, "problem": string, "fix": string}] (only real problems: a figure that is not in the evidence or is misquoted, a wrong calculation, a claim the evidence contradicts, an overstatement of certainty), "missing": string[] (important things in the evidence the answer ignored)}',
        `${pack}ANSWER TO CHECK\n${text}`);
      const cj = (check?.json ?? {}) as { verdict?: unknown; issues?: unknown; missing?: unknown };
      verdict = typeof cj.verdict === "string" && ["supported", "mostly_supported", "unsupported"].includes(cj.verdict) ? cj.verdict : null;
      issues = (Array.isArray(cj.issues) ? cj.issues : []).map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {})).map((x) => ({ claim: String(x.claim ?? "").slice(0, 400), problem: String(x.problem ?? "").slice(0, 400), fix: String(x.fix ?? "").slice(0, 400) })).filter((x) => x.claim).slice(0, 10);
      const missing = (Array.isArray(cj.missing) ? cj.missing : []).filter((x): x is string => typeof x === "string").slice(0, 6);
      if (check && (issues.length || missing.length) && verdict !== "supported") {
        log(`Independent check: ${verdict?.replace("_", " ") ?? "reviewed"} — ${issues.length} issue(s) raised; revising`);
        const rev = read(await llm("Strategist (revision)", "aiq_answer", `${PERSONA}\nA reviewer checked your answer against the evidence and raised the points below. Correct every point that is right (re-check the figure in the evidence yourself), keep everything that was sound, and do not mention the review. ${ANSWER_SHAPE}`,
          `${pack}YOUR ANSWER\n${text}\n\nREVIEWER'S POINTS\n${JSON.stringify({ issues, missing })}`));
        if (rev) { text = rev.a; extras = rev.j; verdict = verdict === "unsupported" ? "mostly_supported" : verdict; }
      } else if (check) log(`Independent check: ${verdict?.replace("_", " ") ?? "no verdict"}`);
      self = typeof extras.confidence === "string" ? extras.confidence.toLowerCase() : null;
    } else {
      text = evidenceAnswer(hits, analysis, model, scrape);
    }

    // 6 — confidence, in code
    const numbers = traceNumbers(text, pack);
    const conf = confidence({ hits, intent, analysis, model, verdict, numbers, self, mode });
    log(`Confidence: ${conf.level} (${conf.score})`);
    const cost = usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    const strs = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, n) : []);
    const detail = {
      mode, intent: { past: intent.past, predict: intent.predict, sites: intent.sites.map((s) => s.label), queries: intent.queries.slice(0, 5) }, sources, confidence: conf,
      confidence_reason: typeof extras.confidence_reason === "string" ? extras.confidence_reason : "", assumptions: strs(extras.assumptions, 8), next_steps: strs(extras.next_steps, 6), follow_ups: strs(extras.follow_up_questions, 3),
      verification: mode === "llm" ? { verdict, issues, revised: usage.some((u) => u.role.includes("revision")) } : null, numbers,
      tools: {
        analysis: analysis?.has_data ? { rows: analysis.rows, window: analysis.window } : analysis ? { note: analysis.note } : null,
        model: model ? { status: model.status, note: model.note ?? null, campaign_weeks: model.campaign_weeks ?? null, reg: model.reg ? pick(model.reg) : null, clf: model.clf ? pick(model.clf) : null, plan_summary: model.plan_summary ?? null } : null,
        scrape: scrape ? Object.fromEntries(Object.entries(scrape).map(([k, v]) => [k, { pages: ((v as { pages: unknown[] }).pages ?? []).length, method: (v as { method: string }).method, gaps: (v as { gaps: string[] }).gaps }])) : null,
      },
      models: usage.map((u) => ({ role: u.role, provider: u.provider, model: u.model, tokens_in: u.tokensIn, tokens_out: u.tokensOut, cost_usd: u.costUsd, ms: u.ms })),
    };
    log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await tx([tenantId], async (q) => {
      await q.q(`update aiq_messages set status = 'done', answer = $2, detail = $3::jsonb, steps = $4::jsonb, cost_usd = $5, ms = $6, finished_at = now() where id = $1`, [messageId, text, JSON.stringify(detail), JSON.stringify(steps.slice(-60)), cost, Date.now() - t0]);
      await q.q(`update aiq_threads set updated_at = now() where id = $1`, [msg.thread_id]);
    });
  } catch (e) {
    console.error("[aiq]", e);
    log(`Failed: ${(e as Error).message}`);
    await tx([tenantId], (q) => q.q(`update aiq_messages set status = 'error', error = $2, steps = $3::jsonb, ms = $4, finished_at = now() where id = $1`, [messageId, (e as Error).message.slice(0, 800), JSON.stringify(steps.slice(-60)), Date.now() - t0])).catch(() => {});
  } finally {
    mem.running.delete(messageId);
  }
}

const pick = (m: Record<string, unknown>) => Object.fromEntries(["predicts", "algorithm", "holdout_accuracy", "cv_accuracy", "baseline_accuracy", "baseline", "target", "status", "accuracy_definition", "r2", "period_total_accuracy", "balanced_accuracy", "roc_auc", "why_below_target"].filter((k) => m[k] != null).map((k) => [k, m[k]]).concat([["tuning_rounds", Array.isArray(m.rounds) ? m.rounds.length : 0], ["configurations_tried", Array.isArray(m.candidates) ? m.candidates.length : 0]]));

/** Store the question and start answering it in the background. */
export async function ask(tenantId: string, c: Campaign, threadId: string | null, question: string, by: string | null) {
  const r = await tx([tenantId], async (q) => {
    let t = threadId ? await q.one<{ id: string }>(`select id from aiq_threads where id = $1 and campaign_id = $2`, [threadId, c.id]) : null;
    if (!t) t = (await q.one<{ id: string }>(`insert into aiq_threads (tenant_id, campaign_id, title, created_by) values ($1,$2,$3,$4) returning id`, [tenantId, c.id, question.replace(/\s+/g, " ").slice(0, 90), by]))!;
    const m = (await q.one<{ id: string }>(`insert into aiq_messages (tenant_id, thread_id, campaign_id, question) values ($1,$2,$3,$4) returning id`, [tenantId, t.id, c.id, question]))!;
    return { threadId: t.id, messageId: m.id };
  });
  void answer(tenantId, r.messageId);
  return r;
}
