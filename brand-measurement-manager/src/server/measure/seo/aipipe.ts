import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { steadyFetch } from "@/server/steady";
import { ProviderUnavailable } from "@/server/providers";
import { brandDomain, competitorDomains, type Campaign } from "@/server/campaigns";
import { iso } from "@/lib/measure";
import { latestJob, startJob, type Job } from "../cache";
import type { Scope } from "../period";
import { AI_OVERVIEW, aiOverview, llmAnswer, resolveModels, type AiEngineDef } from "./dfs";
import type { AiRun, AiStage } from "@/components/measure/seo/types";

/**
 * The AI-answers pipeline — the SEO Campaign Manager's AI-visibility flow (agent 9), kept to what a measurement needs:
 *
 *   1. questions   the buyer questions, from the tracked keywords, their clusters, the category and the competitors
 *   2. models      each engine's model checked against DataForSEO's free model list (a retired name is replaced)
 *   3. ask         every question × every engine × N runs, round-robin, each call budgeted and cached; Google's AI
 *                  Overview once per question (it barely varies between runs); a question without one is not counted
 *   4. score       text matching only: brand named as a whole word, brand site linked, competitors named, sources cited
 *   5. store       seo_ai_probes — one row per engine × question × run, replacing the same day's rows
 *   6. access      robots.txt read for the seven AI crawlers
 *
 * The analysis (rates with n and a 95% interval, share of voice, questions lost to competitors, trusted sources, the
 * change between runs) is computed when the SEO page is read, from the stored rows of the period.
 * Every stage records its status; a stage that cannot run says why and the rest carry on. Nothing is reported as zero
 * because it was not measured.
 */
export const AI_KIND = "seo_ai", AI_KEY = "ai";
const RUNS = Math.max(1, Math.min(5, Number(process.env.BMM_AI_RUNS ?? 3) || 3));
const ASK = Math.max(1, Math.min(30, Number(process.env.BMM_AI_QUESTIONS ?? 10) || 10));
const STAGES: [AiStage["key"], string][] = [["questions", "Build the buyer questions"], ["models", "Check each engine's model"], ["ask", "Ask the engines"], ["score", "Score the answers"], ["store", "Store the answers"], ["access", "Read AI crawler access"]];

export type AiPrompt = { prompt: string; cluster: string; stage: string; from: string };

/** The buyer questions the engines are asked — built as the SEO Campaign Manager builds them, from the tracked keywords. */
export async function aiPrompts(tenantId: string, c: Campaign, cap = 20): Promise<AiPrompt[]> {
  const { geoOf } = await import("@/server/geo");
  const kws = await tx([tenantId], (q) => q.q<{ keyword: string; cluster: string; kw_type: string; volume: number | null }>(
    `select keyword, cluster, kw_type, volume from seo_keywords where campaign_id = $1 order by volume desc nulls last, keyword limit 2000`, [c.id]));
  const heads = new Map<string, string>();
  for (const k of kws) if (k.cluster && !/^(brand|generic|other)$/i.test(k.cluster) && !heads.has(k.cluster)) heads.set(k.cluster, k.keyword);
  const geo = geoOf(c);
  return runPy<AiPrompt[]>("seowins_ai_prompts", {
    ai_keywords: kws.filter((k) => k.kw_type === "question" || /^(how|what|which|why|is|are|can|does|do|should|where|when)\b/i.test(k.keyword)).slice(0, 6).map((k) => ({ keyword: k.keyword, cluster: k.cluster })),
    clusters: [...heads.entries()].slice(0, 8).map(([cluster, head]) => ({ cluster, head })), category: c.category, brand: c.brand,
    competitors: c.competitors.map((x) => x.name), cities: geo.cities.slice(0, 1), country: geo.primary.name, cap,
  }, { timeoutMs: 60_000 });
}

class Skip extends Error {}

export async function runAiPipeline(tenantId: string, c: Campaign, log: (line: string) => void = () => {}, opts: { trigger?: string; runs?: number; ask?: number } = {}): Promise<AiRun> {
  const runs = opts.runs ?? RUNS, ask = opts.ask ?? ASK, today = iso(new Date());
  const stages: AiStage[] = STAGES.map(([key, label]) => ({ key, label, status: "pending", detail: "", ms: null }));
  const gaps: string[] = [];
  const out: AiRun = { id: 0, trigger: opts.trigger ?? "manual", status: "running", stages, questions: 0, answers: 0, engines: [], cost_usd: 0, gaps, started_at: new Date().toISOString(), finished_at: null, readiness: null, prompts: [] };
  const row = await tx([tenantId], (q) => q.one<{ id: number }>(`insert into seo_ai_runs (tenant_id, campaign_id, trigger, stages) values ($1,$2,$3,$4::jsonb) returning id::int id`, [tenantId, c.id, out.trigger, JSON.stringify(stages)]));
  out.id = row?.id ?? 0;
  const save = (final = false) => tx([tenantId], (q) => q.q(
    `update seo_ai_runs set stages = $2::jsonb, status = $3, questions = $4, answers = $5, cost_usd = $6, gaps = $7::jsonb, prompts = $8::jsonb, readiness = $9::jsonb, finished_at = case when $10 then now() else null end where id = $1`,
    [out.id, JSON.stringify(stages), out.status, out.questions, out.answers, out.cost_usd, JSON.stringify(gaps), JSON.stringify(out.prompts), JSON.stringify(out.readiness), final])).catch(() => {});
  /** Run one stage: its status and one-line result are stored as it goes; a failure never stops the stages that do not need it. */
  const stage = async (key: AiStage["key"], fn: () => Promise<string>): Promise<boolean> => {
    const s = stages.find((x) => x.key === key)!;
    const t0 = Date.now();
    s.status = "running";
    await save();
    try { s.detail = await fn(); s.status = "done"; }
    catch (e) {
      s.status = e instanceof Skip ? "skipped" : "failed";
      s.detail = e instanceof Skip || e instanceof ProviderUnavailable ? `${e.message}${e instanceof ProviderUnavailable && e.hint ? ` — ${e.hint}` : ""}` : `Unexpected error: ${String((e as Error).message ?? e).slice(0, 200)}`;
      if (!(e instanceof Skip) || !/demo brand/.test(s.detail)) gaps.push(`${s.label}: ${s.detail}`);
    }
    s.ms = Date.now() - t0;
    log(`${s.label}: ${s.status === "done" ? s.detail : `${s.status} — ${s.detail}`}`);
    await save();
    return s.status === "done";
  };

  const own = brandDomain(c);
  let prompts: AiPrompt[] = [];
  let engines: AiEngineDef[] = [];
  const answers: Record<string, unknown>[] = [];
  let scored: Record<string, unknown>[] = [];

  await stage("questions", async () => {
    prompts = await aiPrompts(tenantId, c);
    if (!prompts.length) throw new Skip("No buyer question could be built: the brief has no category and no keywords are tracked");
    out.prompts = prompts;
    out.questions = Math.min(ask, prompts.length);
    const by = new Map<string, number>();
    for (const p of prompts.slice(0, ask)) by.set(p.stage, (by.get(p.stage) ?? 0) + 1);
    return `${prompts.length} questions built; ${out.questions} asked in this run (${[...by.entries()].map(([s, n]) => `${n} ${s}`).join(", ")}).`;
  });

  const canAsk = prompts.length > 0;
  await stage("models", async () => {
    if (c.is_demo) throw new Skip("This is the demo brand: it reads bundled synthetic answers and no engine is asked");
    if (!canAsk) throw new Skip("No questions to ask");
    if (!own) throw new Skip("The brief has no brand website, so a citation of the brand's site cannot be recognised. Add it to the brief");
    engines = await resolveModels(tenantId, log);
    return engines.map((e) => `${e.engine} → ${e.model}`).join(", ");
  });

  await stage("ask", async () => {
    if (!engines.length) throw new Skip(c.is_demo ? "This is the demo brand: no engine is asked" : "No engine is available to ask");
    const dead = new Set<string>(), got = new Map<string, number>();
    const geo = (await import("@/server/geo")).geoOf(c).primary;
    let down: ProviderUnavailable | null = null, aioDead = false, aioNone = 0;
    // Round-robin: run 1 of every question on every engine before any run 2, so a spend limit thins the sample evenly.
    outer: for (let run = 1; run <= runs; run++) {
      for (const p of prompts.slice(0, ask)) {
        for (const e of engines) {
          if (dead.has(e.engine)) continue;
          try {
            const a = await llmAnswer(tenantId, e, p.prompt, `${today}-${run}`);
            out.cost_usd += a.costUsd;
            if (a.answer) { answers.push({ engine: e.engine, model: e.model, prompt: p.prompt, cluster: p.cluster, stage: p.stage, run, answer: a.answer, urls: a.urls }); got.set(e.engine, (got.get(e.engine) ?? 0) + 1); }
          } catch (err) {
            if (!(err instanceof ProviderUnavailable)) throw err;
            if (err.reason === "error") { dead.add(e.engine); gaps.push(`${e.engine} could not be asked in this run (model ${e.model}): ${err.message.slice(0, 160)}. Its rates are not measured for this run.`); if (dead.size === engines.length) break outer; }
            else { down = err; break outer; }
          }
        }
        if (run !== 1 || aioDead) continue;
        try {
          const g = await aiOverview(tenantId, p.prompt, geo);
          out.cost_usd += g.costUsd;
          if (g.answer) { answers.push({ engine: AI_OVERVIEW, model: "", prompt: p.prompt, cluster: p.cluster, stage: p.stage, run, answer: g.answer, urls: g.urls }); got.set(AI_OVERVIEW, (got.get(AI_OVERVIEW) ?? 0) + 1); }
          else aioNone++;
        } catch (err) {
          if (!(err instanceof ProviderUnavailable)) throw err;
          if (err.reason === "error") { aioDead = true; gaps.push(`Google AI Overviews could not be read in this run: ${err.message.slice(0, 160)}. Its rates are not measured for this run.`); }
          else { down = err; break outer; }
        }
      }
      log(`Run ${run} of ${runs}: ${answers.length} answers read so far.`);
    }
    out.engines = [...got.entries()].map(([engine, n]) => ({ engine, answers: n }));
    out.cost_usd = Math.round(out.cost_usd * 10000) / 10000;
    const stop = down as ProviderUnavailable | null;
    if (!answers.length) { if (stop) throw stop; throw new Skip("No engine returned an answer"); }
    if (stop) gaps.push(`The run stopped early: ${stop.message}${stop.hint ? ` — ${stop.hint}` : ""}. The answers read before that are kept; rates carry their own count.`);
    const none = aioNone ? ` Google showed no AI Overview for ${aioNone} of the questions; those are left out of its rates, not counted as the brand missing.` : "";
    return `${answers.length} answers read (${[...got.entries()].map(([e, n]) => `${e} ${n}`).join(", ")}) of up to ${out.questions * (runs * engines.length + 1)}; paid $${out.cost_usd.toFixed(3)}.${none}`;
  });

  await stage("score", async () => {
    if (!answers.length) throw new Skip("No answers to score");
    scored = (await runPy<{ rows: Record<string, unknown>[] }>("seowins_ai_score", { answers, brand_terms: [c.brand, ...c.brand_terms], brand_domain: own, competitors: competitorDomains(c) }, { timeoutMs: 120_000 })).rows;
    const m = scored.filter((r) => r.mentioned).length, ci = scored.filter((r) => r.cited).length;
    return `${m} of ${scored.length} answers name the brand; ${ci} link to ${own}. Matched by text, not judged by a model.`;
  });

  await stage("store", async () => {
    if (!scored.length) throw new Skip("Nothing to store");
    await tx([tenantId], async (q) => {
      await q.q(`delete from seo_ai_probes where campaign_id = $1 and source = 'dataforseo' and (at at time zone 'UTC')::date = $2::date`, [c.id, today]);
      await q.q(
        `insert into seo_ai_probes (tenant_id, campaign_id, engine, prompt, cluster, run, stage, model, mentioned, cited, cited_url, sentiment, competitors, sources, answer_excerpt, source, at)
         select $1::uuid, $2::uuid, engine, prompt, coalesce(cluster,''), coalesce(run,1), coalesce(stage,''), coalesce(model,''), mentioned, cited, coalesce(cited_url,''), coalesce(sentiment,''), competitors, sources, coalesce(answer_excerpt,''), 'dataforseo', ($4::date + time '12:00') at time zone 'UTC'
           from jsonb_to_recordset($3::jsonb) as x(engine text, prompt text, cluster text, run int, stage text, model text, mentioned boolean, cited boolean, cited_url text, sentiment text, competitors jsonb, sources jsonb, answer_excerpt text)`,
        [tenantId, c.id, JSON.stringify(scored), today]);
    });
    out.answers = scored.length;
    return `${scored.length} answers stored for ${today}. A second run on the same day replaces them.`;
  });

  await stage("access", async () => {
    if (c.is_demo) throw new Skip("This is the demo brand: there is no live site to read");
    if (!own) throw new Skip("The brief has no brand website");
    if (process.env.BMM_PROVIDERS === "off") throw new Skip("Network reads are switched off on this server, so robots.txt was not read");
    let text: string | null = null, note = "";
    try {
      const r = await steadyFetch("robots.txt", `https://${own}/robots.txt`, { headers: { "user-agent": "Mozilla/5.0 (compatible; bmm-measure/1.0)" } }, { timeoutMs: 12_000, kind: "read" });
      if (r.ok) text = (await r.text()).slice(0, 20000); else note = `robots.txt answered HTTP ${r.status}`;
    } catch (e) { note = `robots.txt could not be fetched (${String((e as Error).message ?? e).slice(0, 80)})`; }
    if (text == null) throw new Skip(`${note}, so crawler access is not verified`);
    const rb = await runPy<{ has_file: boolean; bots: NonNullable<AiRun["readiness"]>["bots"] }>("seowins_ai_robots", { text }, { timeoutMs: 30_000 });
    out.readiness = { read_at: new Date().toISOString(), bots: rb.bots };
    const blocked = rb.bots.filter((b) => b.allowed === false).map((b) => b.bot);
    return blocked.length ? `robots.txt blocks ${blocked.join(", ")}; the other ${rb.bots.length - blocked.length} AI crawlers are allowed.` : `All ${rb.bots.length} AI crawlers are allowed by robots.txt.`;
  });

  const failed = stages.filter((s) => s.status === "failed").length;
  out.status = failed ? (out.answers ? "partial" : "failed") : out.answers || c.is_demo ? "done" : "partial";
  out.finished_at = new Date().toISOString();
  await save(true);
  log(`Pipeline ${out.status}: ${out.answers} answers stored, paid $${out.cost_usd.toFixed(3)}.`);
  return out;
}

const RUN_COLS = `id::int id, trigger, status, stages, questions, answers, cost_usd, coalesce(gaps,'[]'::jsonb) gaps, coalesce(prompts,'[]'::jsonb) prompts, readiness,
  to_char(started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') started_at, to_char(finished_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') finished_at`;
/** The latest pipeline runs of the brief, newest first. */
export const aiRuns = (tenantId: string, campaignId: string, limit = 8) =>
  tx([tenantId], (q) => q.q<Omit<AiRun, "engines">>(`select ${RUN_COLS} from seo_ai_runs where campaign_id = $1 order by started_at desc limit $2`, [campaignId, limit]));

export const startAiRun = (s: Scope): Promise<Job<AiRun>> => startJob<AiRun>(s, AI_KIND, AI_KEY, (log) => runAiPipeline(s.tenantId, s.campaign, log));
export const aiJob = (s: Scope) => latestJob<AiRun>(s, AI_KIND, AI_KEY);
