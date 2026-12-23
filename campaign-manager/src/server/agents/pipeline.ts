import "server-only";
import { tx } from "../db";
import { getCampaign } from "../campaigns";
import { LLMUnavailable, runLLM, type LLMResult } from "../llm";
import { runPy } from "../py";
import { activeReview } from "../review";
import { AGENT_META, AGENT_ORDER, type AgentCtx, type AgentKey, type AgentModule, type Prior } from "./types";
import { recordError } from "../fixer/store";

/** Lazy registry — one failing module never takes the others down. */
const MODULES: Record<AgentKey, () => Promise<AgentModule>> = {
  brand: () => import("./brand"),
  past: () => import("./past"),
  objective: () => import("./objective"),
  competitors: () => import("./competitors"),
  budget: () => import("./budget"),
  algorithms: () => import("./algorithms"),
  benchmarks: () => import("./benchmarks"),
  architect: () => import("./architect"),
  firstparty: () => import("./firstparty"),
};

const g = globalThis as unknown as { __pcmBuilds?: Map<string, { agent: AgentKey | null; startedAt: number }> };
const builds = (g.__pcmBuilds ??= new Map());
export const isBuilding = (campaignId: string) => builds.has(campaignId);

async function loadPrior(tenantId: string, campaignId: string): Promise<Prior> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null }>(
    `select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const p: Prior = {};
  for (const r of rows) p[r.agent] = { output: r.output ?? {}, markdown: r.markdown ?? "", mode: r.mode };
  return p;
}

/** Run one agent to completion and persist its run row. Never throws. */
export async function runAgent(tenantId: string, campaignId: string, agent: AgentKey): Promise<boolean> {
  const t0 = Date.now();
  const log: { at: string; msg: string }[] = [];
  const usage: LLMResult[] = [];
  let flushAt = 0;
  const save = (extra = "", params: unknown[] = []) =>
    tx([tenantId], (q) => q.q(`update agent_runs set log = $2::jsonb ${extra} where campaign_id = $1 and agent = $${params.length + 3}`, [campaignId, JSON.stringify(log.slice(-200)), ...params, agent])).catch(() => {});
  const push = (msg: string) => {
    log.push({ at: new Date().toISOString(), msg: msg.slice(0, 500) });
    if (Date.now() - flushAt > 1500) {
      flushAt = Date.now();
      void save();
    }
  };
  await tx([tenantId], (q) => q.q(
    `insert into agent_runs (tenant_id, campaign_id, agent, status, started_at) values ($1,$2,$3,'running',now())
     on conflict (campaign_id, agent) do update set status = 'running', started_at = now(), finished_at = null, error = null, log = '[]', provider = null, model = null, mode = null, tokens_in = 0, tokens_out = 0, cost_usd = null, ms = null`,
    [tenantId, campaignId, agent]));
  try {
    const [campaign, prior, documents] = await Promise.all([
      getCampaign(tenantId, campaignId),
      loadPrior(tenantId, campaignId),
      tx([tenantId], (q) => q.q<{ filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }>(
        `select filename, analysis, left(text_excerpt, 6000) excerpt from documents where campaign_id = $1 and kind = 'brief' order by created_at`, [campaignId])),
    ]);
    const ctx: AgentCtx = {
      tenantId, campaign, prior, documents,
      review: agent === "architect" ? await activeReview(tenantId, campaignId) : null,
      log: push,
      py: (command, input, timeoutMs) => runPy(command, input, { timeoutMs, onLog: push }),
      llm: async (o) => {
        try {
          const r = await runLLM({ tenantId, campaignId, task: o.task ?? AGENT_META[agent].task, system: o.system, prompt: o.prompt, json: o.json });
          usage.push(r);
          push(`Model ${r.model}${r.fallback ? ` (stand-in through ${r.provider === "anthropic" ? "Anthropic" : "OpenRouter"}: ${(r.attempts ?? 1) > 1 ? "the first model failed" : r.provider === "anthropic" ? "no OpenRouter key" : "no Anthropic key"})` : ""} · ${r.tokensIn}→${r.tokensOut} tokens · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}${(r.attempts ?? 1) > 1 ? ` · attempt ${r.attempts}` : ""}${r.repaired ? " · reply repaired" : ""}`);
          return r;
        } catch (e) {
          push(e instanceof LLMUnavailable ? `${e.message} — writing this document from the computed numbers.` : `Model call failed: ${(e as Error).message} — writing this document from the computed numbers.`);
          return null;
        }
      },
    };
    push(`${AGENT_META[agent].label} started`);
    const mod = await MODULES[agent]();
    const res = await mod.run(ctx);
    const last = usage[usage.length - 1];
    const cost = usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    push(`Finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await save(`, status = 'done', finished_at = now(), output = $3::jsonb, markdown = $4, mode = $5, provider = $6, model = $7, tokens_in = $8, tokens_out = $9, cost_usd = $10, ms = $11`, [
      JSON.stringify(res.output ?? {}), res.markdown ?? "", res.mode, last?.provider ?? null, last?.model ?? null,
      usage.reduce((s, u) => s + u.tokensIn, 0), usage.reduce((s, u) => s + u.tokensOut, 0), cost, Date.now() - t0,
    ]);
    return true;
  } catch (e) {
    console.error(`[agent ${agent}]`, e);
    push(`Failed: ${(e as Error).message}`);
    if (agent === "architect") await (await import("../review")).failReviews(tenantId, campaignId).catch(() => {});
    recordError({ source: "agent", where: `agent run`, message: (e as Error).message, stack: (e as Error).stack ?? null });
    await save(`, status = 'error', finished_at = now(), error = $3, ms = $4`, [(e as Error).message.slice(0, 1000), Date.now() - t0]);
    return false;
  }
}

/** Start (or resume from `from`) the whole chain in the background. Returns immediately. */
export async function startBuild(tenantId: string, campaignId: string, opts: { from?: AgentKey; only?: AgentKey } = {}) {
  if (builds.has(campaignId)) return { started: false, reason: "already running" };
  const list = opts.only ? [opts.only] : AGENT_ORDER.slice(opts.from ? AGENT_ORDER.indexOf(opts.from) : 0);
  builds.set(campaignId, { agent: null, startedAt: Date.now() });
  await tx([tenantId], async (q) => {
    for (const a of list)
      await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'queued')
                 on conflict (campaign_id, agent) do update set status = 'queued', error = null, log = '[]', started_at = null, finished_at = null`, [tenantId, campaignId, a]);
    await q.q(`update campaigns set status = 'building', updated_at = now() where id = $1`, [campaignId]);
  });
  void (async () => {
    try {
      // A full run starts from fresh account data: pull if the stored data is over a day old, and wait for it.
      if (!opts.only && process.env.PCM_AUTO_PULL !== "off") {
        try {
          const { pullIfStale, waitForPull } = await import("../connect/api");
          if (await pullIfStale(tenantId, 24, "builder")) await waitForPull(tenantId);
        } catch (e) {
          console.error("[builder] data pull before the run:", (e as Error).message);
        }
      }
      for (const a of list) {
        builds.get(campaignId)!.agent = a;
        await runAgent(tenantId, campaignId, a);
      }
    } finally {
      builds.delete(campaignId);
      await tx([tenantId], (q) => q.q(
        `update campaigns set status = case when exists (select 1 from agent_runs where campaign_id = $1 and agent = 'architect' and status = 'done') then 'built' else 'connected' end, updated_at = now() where id = $1`, [campaignId])).catch(() => {});
    }
  })();
  return { started: true, agents: list };
}

/** Rows left 'running'/'queued' by a restart are not running any more. */
export async function reapStaleRuns() {
  const { sys } = await import("../db");
  await sys(`update agent_runs set status = 'error', error = 'Interrupted by a server restart — run it again.', finished_at = now() where status in ('running','queued')`).catch(() => {});
  await sys(`update campaigns set status = 'connected' where status = 'building'`).catch(() => {});
  await sys(`update plan_reviews set status = 'error', finished_at = now() where status = 'running'`).catch(() => {});
}
