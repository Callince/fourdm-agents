import "server-only";
import crypto from "node:crypto";
import { tx } from "../db";
import { getCampaign } from "../campaigns";
import { geoOf } from "../geo";
import { LLMUnavailable, runLLM, type LLMResult } from "../llm";
import { PyError, runPy, Stopped } from "../py";
import { openRun, runLedger, runScope } from "../providers/budget";
import { AGENT_META, AGENT_ORDER, downstream, inScope, type AgentCtx, type AgentKey, type AgentModule, type Prior } from "./types";
import { recordError } from "../fixer/store";

/** Lazy registry — one failing module never takes the others down. */
const MODULES: Record<AgentKey, () => Promise<AgentModule>> = {
  brand: () => import("./brand"), algorithms: () => import("./algorithms"), audit: () => import("./audit"), competitors: () => import("./competitors"), category: () => import("./category"),
  s_brand: () => import("./strategy").then((m) => m.builder("s_brand")), s_technical: () => import("./strategy").then((m) => m.builder("s_technical")),
  s_seo: () => import("./strategy").then((m) => m.builder("s_seo")), s_social: () => import("./strategy").then((m) => m.builder("s_social")),
  s_content: () => import("./strategy").then((m) => m.builder("s_content")), s_narrative: () => import("./strategy").then((m) => m.builder("s_narrative")),
  s_pr: () => import("./strategy").then((m) => m.builder("s_pr")), s_design: () => import("./strategy").then((m) => m.builder("s_design")),
  s_creative: () => import("./strategy").then((m) => m.builder("s_creative")), s_winner: () => import("./strategy").then((m) => m.builder("s_winner")),
  overall: () => import("./overall"),
};

/** Python commands that read the web. */
const NET_COMMANDS = new Set(["sb_brand_scan", "sb_sites_scan", "sb_category_scan", "sb_algo_fetch", "resolve_sites"]);

/** Agents that do not read each other run side by side, this many at a time. */
const PARALLEL = Math.max(1, Math.min(8, Number(process.env.SB_PARALLEL ?? 6) || 6));

type Job = { agents: Set<AgentKey>; startedAt: number; stop: "stop" | "cancel" | null; aborts: Map<AgentKey, AbortController>; tenantId: string };
const g = globalThis as unknown as { __sbBuilds?: Map<string, Job> };
const builds = (g.__sbBuilds ??= new Map());
export const isBuilding = (campaignId: string) => builds.has(campaignId);

async function loadPrior(tenantId: string, campaignId: string): Promise<Prior> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null }>(
    `select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const p: Prior = {};
  for (const r of rows) p[r.agent] = { output: r.output ?? {}, markdown: r.markdown ?? "", mode: r.mode };
  return p;
}

/** Run one agent to completion and persist its run row. Never throws. */
export async function runAgent(tenantId: string, campaignId: string, agent: AgentKey, runId?: string, signal?: AbortSignal): Promise<boolean> {
  const t0 = Date.now();
  const log: { at: string; msg: string }[] = [];
  const usage: LLMResult[] = [];
  let flushAt = 0;
  const save = (extra = "", params: unknown[] = []) =>
    tx([tenantId], (q) => q.q(`update agent_runs set log = $2::jsonb ${extra} where campaign_id = $1 and agent = $${params.length + 3}`, [campaignId, JSON.stringify(log.slice(-200)), ...params, agent])).catch(() => {});
  const push = (msg: string) => {
    if (signal?.aborted) throw new Stopped(); // an agent that was stopped does no more work at its next step
    log.push({ at: new Date().toISOString(), msg: String(msg).slice(0, 500) });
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
    const [campaign, prior, documents, firstParty] = await Promise.all([
      getCampaign(tenantId, campaignId),
      loadPrior(tenantId, campaignId),
      tx([tenantId], (q) => q.q<{ filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }>(
        `select filename, analysis, left(text_excerpt, 6000) excerpt from documents where campaign_id = $1 and kind = 'brief' order by created_at`, [campaignId])),
      import("../connect").then((m) => m.firstPartyData(tenantId)).catch(() => ({ summaries: [], gaps: [] })),
    ]);
    if (!inScope(agent, campaign)) {
      push(`${AGENT_META[agent].label} is outside the scope selected in the brief — skipped.`);
      await save(`, status = 'skipped', finished_at = now(), output = null, markdown = null, ms = $3`, [Date.now() - t0]);
      return true;
    }
    const ctx: AgentCtx = {
      tenantId, campaign, prior, documents, firstParty, geo: geoOf(campaign), signal,
      log: push,
      // Steps that read the web wait for the network before they start, and are run again if the network fell away
      // while they were running (a crawl that "read nothing" because the Wi-Fi dropped is not a finding).
      // A Python step that dies for another reason (a browser that would not start) is run once more before it counts as failed.
      py: async <T,>(command: string, input: unknown, timeoutMs?: number): Promise<T> => {
        const { isOnline, whenOnline } = await import("../awake");
        const needsNet = NET_COMMANDS.has(command);
        const go = () => runPy<T>(command, input, { timeoutMs, signal, onLog: (l) => { try { push(l); } catch {} } });
        let retried = false;
        for (let redo = 0; ; redo++) {
          if (needsNet && !(await whenOnline(push, signal))) throw new Stopped();
          try {
            const out = await go();
            if (needsNet && redo < 6 && !(await isOnline())) { push(`The network dropped while ${command} was running — it is run again when the network is back.`); continue; }
            return out;
          } catch (e) {
            if (e instanceof Stopped || signal?.aborted) throw e;
            if (needsNet && redo < 6 && !(await isOnline())) { push(`The network dropped while ${command} was running — it is run again when the network is back.`); continue; }
            if (!(e instanceof PyError) || retried || /timed out/.test((e as Error).message)) throw e;
            retried = true;
            push(`${command} failed (${(e as Error).message.slice(0, 160)}) — trying it once more`);
            await new Promise((r) => setTimeout(r, 2500));
          }
        }
      },
      llm: async (o) => {
        if (signal?.aborted) throw new Stopped();
        // The network being down is a pause, not a failure — and a paused run can still be stopped.
        if (!(await (await import("../awake")).whenOnline(push, signal))) throw new Stopped();
        try {
          const r = await runLLM({ tenantId, campaignId, task: o.task ?? AGENT_META[agent].task, system: o.system, prompt: o.prompt, json: o.json, cache: o.cache, override: o.maxTokens ? { maxTokens: o.maxTokens } : undefined });
          usage.push(r);
          push(`Model ${r.model}${r.swapped ? " (used in place of this step's own model, which this OpenRouter account cannot use)" : ""}${r.fallback ? ` (stand-in through ${r.provider === "anthropic" ? "Anthropic" : "OpenRouter"}: ${(r.attempts ?? 1) > 1 ? "the first model failed" : r.provider === "anthropic" ? "no OpenRouter key" : "no Anthropic key"})` : ""} · ${r.tokensIn}→${r.tokensOut} tokens${r.cachedIn ? ` (${r.cachedIn} read from cache)` : ""} · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}${(r.attempts ?? 1) > 1 ? ` · attempt ${r.attempts}` : ""}${r.repaired ? " · reply repaired" : ""}`);
          return r;
        } catch (e) {
          push(e instanceof LLMUnavailable ? `${e.message} — writing this document from the computed data alone.` : `Model call failed: ${(e as Error).message} — writing this document from the computed data alone.`);
          return null;
        }
      },
    };
    push(`${AGENT_META[agent].label} started`);
    const mod = await MODULES[agent]();
    // Every paid-tool call the agent makes is counted against this run's budget and this agent's share of it.
    let rid = runId;
    if (!rid) { rid = crypto.randomUUID(); openRun(rid, campaign.dfs_budget_usd, [agent]); }
    const res = await runScope.run({ tenantId, campaignId, runId: rid, agent }, () => mod.run(ctx));
    const mine = runLedger(rid)?.by_agent.find((x) => x.agent === agent);
    if (mine && mine.usd > 0) push(`Paid search-data spend by this agent: $${mine.usd.toFixed(3)}${mine.cap != null ? ` of its $${mine.cap.toFixed(2)} share` : ""} (run limit $${runLedger(rid)!.budget.toFixed(2)}).`);
    const last = usage[usage.length - 1];
    const cost = usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    push(`Finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await save(`, status = 'done', finished_at = now(), output = $3::jsonb, markdown = $4, mode = $5, provider = $6, model = $7, tokens_in = $8, tokens_out = $9, cost_usd = $10, ms = $11`, [
      JSON.stringify(res.output ?? {}), res.markdown ?? "", res.mode, last?.provider ?? null, last?.model ?? null,
      usage.reduce((s, u) => s + u.tokensIn, 0), usage.reduce((s, u) => s + u.tokensOut, 0), cost, Date.now() - t0,
    ]);
    return true;
  } catch (e) {
    if (e instanceof Stopped || signal?.aborted) {
      log.push({ at: new Date().toISOString(), msg: "Stopped by the user — nothing from this run of the agent was saved. Resume runs it again." });
      await save(`, status = 'stopped', finished_at = now(), error = null, ms = $3`, [Date.now() - t0]);
      return false;
    }
    console.error(`[agent ${agent}]`, e);
    try { push(`Failed: ${(e as Error).message}`); } catch {}
    recordError({ source: "agent", where: `agent run`, message: (e as Error).message, stack: (e as Error).stack ?? null });
    await save(`, status = 'error', finished_at = now(), error = $3, ms = $4`, [(e as Error).message.slice(0, 1000), Date.now() - t0]);
    return false;
  }
}

/**
 * Start the network in the background. Returns immediately.
 *   {}            → every agent
 *   {from: key}   → that agent and every agent that reads it (its results went stale)
 *   {only: key}   → that one agent
 * Agents whose upstream agents have all finished run side by side (PARALLEL at a time).
 */
export async function startBuild(tenantId: string, campaignId: string, opts: { from?: AgentKey; only?: AgentKey; agents?: AgentKey[] } = {}) {
  if (builds.has(campaignId)) return { started: false, reason: "already running" };
  const list: AgentKey[] = opts.agents?.length ? AGENT_ORDER.filter((a) => opts.agents!.includes(a)) : opts.only ? [opts.only] : opts.from ? downstream(opts.from) : [...AGENT_ORDER];
  const job: Job = { agents: new Set<AgentKey>(), startedAt: Date.now(), stop: null, aborts: new Map(), tenantId };
  const runId = crypto.randomUUID();
  openRun(runId, (await getCampaign(tenantId, campaignId)).dfs_budget_usd, list);
  builds.set(campaignId, job);
  const release = (await import("../awake")).keepAwake("strategy build");
  await tx([tenantId], async (q) => {
    for (const a of list)
      await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'queued')
                 on conflict (campaign_id, agent) do update set status = 'queued', error = null, log = '[]', started_at = null, finished_at = null`, [tenantId, campaignId, a]);
    await q.q(`update campaigns set status = case when status = 'live' then 'live' else 'building' end, run_state = null, updated_at = now() where id = $1`, [campaignId]);
  });
  void (async () => {
    try {
      // A brand name is enough: find and verify the website of any competitor (or the brand) the brief names without one.
      try {
        const { resolveSites } = await import("../resolve");
        const r = await resolveSites(tenantId, campaignId, (m) => console.log(`[builder] ${m}`));
        if (r.resolved.length || r.not_found.length) console.log(`[builder] websites found for ${r.resolved.length} name(s), not found for ${r.not_found.length}`);
      } catch (e) {
        console.error("[builder] website look-up before the run:", (e as Error).message);
      }
      // The brand's own accounts (GA4, Search Console, ad accounts) are pulled first, so every agent of the run reads
      // the same first-party figures. Only sources not pulled in the last 12 hours (or whose selection changed) are read.
      try {
        const { pullFirstParty } = await import("../connect");
        const r = await pullFirstParty(tenantId, { onlyStale: true, log: (m) => console.log(`[builder] ${m}`) });
        if (r.skipped) console.log(`[builder] ${r.skipped}`);
      } catch (e) {
        console.error("[builder] first-party pull before the run:", (e as Error).message);
      }
      const pending = new Set<AgentKey>(list);
      const finished = new Set<AgentKey>();
      const inList = new Set<AgentKey>(list);
      await new Promise<void>((resolve) => {
        const pump = () => {
          if ((!pending.size || job.stop) && !job.agents.size) return resolve();
          if (job.stop) return; // stopping: nothing new starts; the agents in flight are being ended
          for (const a of AGENT_ORDER) {
            if (job.agents.size >= PARALLEL) break;
            if (!pending.has(a)) continue;
            // Wait only for upstream agents that are part of this run; the rest are read from their last finished run.
            if (AGENT_META[a].deps.some((d) => inList.has(d) && !finished.has(d))) continue;
            pending.delete(a);
            job.agents.add(a);
            const ac = new AbortController();
            job.aborts.set(a, ac);
            // An agent that fails is given one more go (a second failure is recorded and the run carries on without it).
            void runAgent(tenantId, campaignId, a, runId, ac.signal).then(async (ok) => {
              if (!ok && !ac.signal.aborted && !job.stop) {
                console.error(`[builder] ${a} failed — running it once more`);
                await new Promise((r) => setTimeout(r, 4000));
                if (!ac.signal.aborted && !job.stop) ok = await runAgent(tenantId, campaignId, a, runId, ac.signal);
              }
              if (!ok && ac.signal.aborted) pending.add(a); // stopped mid-way: it is part of what Resume runs
            }).finally(() => {
              job.agents.delete(a);
              job.aborts.delete(a);
              finished.add(a);
              pump();
            });
          }
          if (!job.agents.size && pending.size) {
            // Should not happen (the graph has no cycle) — never hang a build on it.
            for (const a of pending) finished.add(a);
            pending.clear();
            resolve();
          }
        };
        pump();
      });
      if (job.stop) await settleStopped(tenantId, campaignId, job.stop, AGENT_ORDER.filter((a) => pending.has(a)));
    } finally {
      release();
      builds.delete(campaignId);
      await tx([tenantId], (q) => q.q(
        `update campaigns set status = case when status = 'live' then 'live' when exists (select 1 from agent_runs where campaign_id = $1 and agent = 'overall' and status = 'done') then 'built' else 'draft' end, updated_at = now() where id = $1`, [campaignId])).catch(() => {});
    }
  })();
  return { started: true, agents: list };
}

export const runningAgents = (campaignId: string): AgentKey[] => [...(builds.get(campaignId)?.agents ?? [])];

/** Record what a stopped run still owes (Stop), or wipe it (Cancel). */
async function settleStopped(tenantId: string, campaignId: string, mode: "stop" | "cancel", remaining: AgentKey[]) {
  await tx([tenantId], async (q) => {
    if (mode === "stop") {
      await q.q(`update agent_runs set status = 'stopped', started_at = null, finished_at = null where campaign_id = $1 and agent = any($2::text[]) and status in ('queued','running','stopped')`, [campaignId, remaining]);
      await q.q(`update campaigns set run_state = $2::jsonb where id = $1`, [campaignId, JSON.stringify({ state: "stopped", remaining, at: new Date().toISOString(), reason: "user" })]);
    } else {
      // Cancelled: an agent that has an earlier finished result goes back to it; one that never finished goes back to "not run".
      await q.q(`update agent_runs set status = 'done', error = null where campaign_id = $1 and status in ('queued','running','stopped') and output is not null`, [campaignId]);
      await q.q(`delete from agent_runs where campaign_id = $1 and status in ('queued','running','stopped')`, [campaignId]);
      await q.q(`update campaigns set run_state = null where id = $1`, [campaignId]);
    }
  });
}

/** Stop the running workflow (it can be resumed) or cancel the whole run. Works on a paused run too. */
export async function controlBuild(tenantId: string, campaignId: string, action: "stop" | "resume" | "cancel"): Promise<{ ok: boolean; message: string }> {
  const job = builds.get(campaignId);
  if (action === "stop" || action === "cancel") {
    if (job) {
      job.stop = job.stop === "cancel" ? "cancel" : action;
      for (const ac of job.aborts.values()) ac.abort(); // ends the agents in flight: their crawls, browsers and Python are killed
      return { ok: true, message: action === "stop" ? "Stopping — the agents in flight are being ended. Resume carries on from here." : "Cancelling the run." };
    }
    if (action === "cancel") {
      await settleStopped(tenantId, campaignId, "cancel", []);
      return { ok: true, message: "The run was cancelled." };
    }
    return { ok: false, message: "Nothing is running for this campaign." };
  }
  if (job) return { ok: false, message: "The builder is already running." };
  const st = await tx([tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: AgentKey[] } | null }>(`select run_state from campaigns where id = $1`, [campaignId]));
  const remaining = (st?.run_state?.remaining ?? []).filter((a) => AGENT_ORDER.includes(a));
  if (st?.run_state?.state !== "stopped" || !remaining.length) return { ok: false, message: "There is no stopped run to resume." };
  const r = await startBuild(tenantId, campaignId, { agents: remaining });
  return { ok: !!r.started, message: r.started ? `Resumed — ${remaining.length} agent${remaining.length === 1 ? "" : "s"} left to run.` : "Could not resume." };
}

/** Rows left 'running'/'queued' by a restart are not running any more. */
export async function reapStaleRuns() {
  const { sys } = await import("../db");
  // A restart in the middle of a run leaves it STOPPED, not failed: Resume on the builder page carries on from there.
  await sys(`update campaigns c set run_state = jsonb_build_object('state','stopped','reason','restart','at', now(),
               'remaining', (select coalesce(jsonb_agg(r.agent), '[]'::jsonb) from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued','stopped')))
             where exists (select 1 from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued'))`).catch(() => {});
  await sys(`update agent_runs set status = 'stopped', error = null, started_at = null, finished_at = null where status in ('running','queued')`).catch(() => {});
  await sys(`update campaigns set status = 'draft' where status = 'building'`).catch(() => {});
}

/**
 * A run that a restart cut short is carried on by itself, from the agents that were left — the user started it and
 * should not have to notice the restart. Guarded twice so a fault can never loop and spend money: only a run stopped
 * by a restart in the last two hours is resumed, and at most twice per campaign in six hours (after that it stays
 * stopped, with Resume on the builder page). A run the user stopped is never touched.
 */
export async function resumeInterruptedBuilds() {
  if (process.env.SB_SCHEDULER === "off") return;
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { sys, DATA_DIR } = await import("../db");
  const rows = await sys<{ id: string; tenant_id: string; brand: string; n: number }>(
    `select id, tenant_id, brand, jsonb_array_length(coalesce(run_state->'remaining', '[]'::jsonb))::int n from campaigns
      where run_state->>'state' = 'stopped' and run_state->>'reason' = 'restart' and (run_state->>'at')::timestamptz > now() - interval '2 hours'`).catch(() => []);
  if (!rows.length) return;
  const file = path.join(DATA_DIR, "auto-resume.json");
  let seen: Record<string, number[]> = {};
  try { seen = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const since = Date.now() - 6 * 3600e3;
  for (const c of rows) {
    const times = (seen[c.id] ?? []).filter((t) => t > since);
    if (!c.n) continue;
    if (times.length >= 2) {
      console.log(`[builder] ${c.brand}: the run was cut short by a restart again — it has already been carried on twice, so it stays stopped. Press Resume on the builder page.`);
      continue;
    }
    seen[c.id] = [...times, Date.now()];
    try { fs.writeFileSync(file, JSON.stringify(seen)); } catch {}
    const r = await controlBuild(c.tenant_id, c.id, "resume").catch((e) => ({ ok: false, message: (e as Error).message }));
    console.log(`[builder] ${c.brand}: the run was cut short by a restart — ${r.ok ? `carried on automatically, ${c.n} agent(s) left` : `could not be carried on (${r.message})`}`);
  }
}
