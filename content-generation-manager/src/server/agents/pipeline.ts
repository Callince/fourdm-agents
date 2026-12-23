import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, tx } from "../db";
import { getCampaign } from "../campaigns";
import { geoOf } from "../geo";
import { LLMUnavailable, runLLM, type LLMResult } from "../llm";
import { runPy, Stopped } from "../py";
import { exportCsv } from "./data";
import { openRun, runLedger, runScope } from "../providers/budget";
import { AGENT_META, AGENT_ORDER, downstream, inScope, type AgentCtx, type AgentKey, type AgentModule, type Doc, type Prior } from "./types";
import { recordError } from "../fixer/store";

/** Lazy registry: one failing module never takes the others down. */
const MODULES: Record<AgentKey, () => Promise<AgentModule>> = {
  brand: () => import("./brand"), past: () => import("./past"), objective: () => import("./objective"), algorithms: () => import("./algorithms"),
  keywords: () => import("./keywords"), competitors: () => import("./competitors"), seo: () => import("./seo"), products: () => import("./products"),
  writer: () => import("./writer"), social: () => import("./social"), copywriter: () => import("./copywriter"), humanpro: () => import("./humanpro"),
  grammar: () => import("./grammar"), score: () => import("./score"),
};

export const cacheDirOf = (campaignId: string) => path.join(DATA_DIR, "content", campaignId);

/** Agents that do not read each other run side by side, this many at a time. */
const PARALLEL = Math.max(1, Math.min(8, Number(process.env.CGM_PARALLEL ?? 5) || 5));

type Job = {
  agents: Set<AgentKey>; startedAt: number; stop: "stop" | "cancel" | null; aborts: Map<AgentKey, AbortController>; tenantId: string;
  /** Agents stopped one by one: they wait (and so does everything that needs them) until resumed. */
  held: Set<AgentKey>;
  /** Agents cancelled one by one: taken out of this run. */
  dropped: Set<AgentKey>;
  pending: Set<AgentKey>; pump: () => void;
};
const g = globalThis as unknown as { __cgmBuilds?: Map<string, Job> };
const builds = (g.__cgmBuilds ??= new Map());
export const isBuilding = (campaignId: string) => builds.has(campaignId);

/**
 * Reuse. The research and planning steps cost the same whether or not anything changed. Each finished result is stored
 * with a fingerprint of everything it read: the brief, the uploaded documents, the connected data, and the results of
 * the steps it depends on. When a step is asked to run again and that fingerprint is the same (and the result is not
 * older than REUSE_DAYS, because the sites it crawled move on), the stored result stands and nothing is spent.
 * Writing and the gates are never reused. A step the user runs on its own, or runs "from", is always run afresh.
 */
const REUSABLE = new Set<AgentKey>(["brand", "past", "objective", "algorithms", "keywords", "competitors", "seo", "products"]);
const REUSE_DAYS = Math.max(0, Number(process.env.CGM_REUSE_DAYS ?? 7) || 0);
let buildId: string | null = null;
function codeVersion(): string {
  if (buildId == null) { try { buildId = fs.readFileSync(path.join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim(); } catch { buildId = "dev"; } }
  return buildId;
}
const sha = (s: string) => crypto.createHash("sha1").update(s).digest("hex");
const strip = (o: Record<string, unknown> | undefined) => { const { _reuse, ...rest } = o ?? {}; void _reuse; return rest; };

async function fingerprint(tenantId: string, agent: AgentKey, campaign: Awaited<ReturnType<typeof getCampaign>>, prior: Prior, documents: Doc[]): Promise<string> {
  // The brief, minus what no research or planning step reads: bookkeeping, and how the writer is run.
  const { status, updated_at, created_at, scope_suggestions, dfs_budget_usd, ...brief } = campaign as Record<string, unknown> & typeof campaign;
  void status; void updated_at; void created_at; void scope_suggestions; void dfs_budget_usd;
  const spec = { ...(campaign.content_spec ?? {}) } as Record<string, unknown>;
  delete spec.writer_mode;
  const data = await tx([tenantId], (q) => q.one<{ ga4: number; gsc: number; g: string | null }>(
    `select (select count(*)::int from ga4_pages where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc, null g`, [tenantId])).catch(() => null);
  return sha(JSON.stringify({
    v: codeVersion(), agent, brief: { ...brief, content_spec: spec },
    docs: documents.map((d) => [d.filename, d.kind, sha(JSON.stringify(d.analysis ?? null) + (d.excerpt ?? ""))]),
    data: data ? [data.ga4, data.gsc] : null,
    // every step upstream of this one, not only the ones it names: some read a step two links back
    deps: AGENT_ORDER.filter((d) => d !== agent && downstream(d).includes(agent)).map((d) => [d, prior[d] ? sha(JSON.stringify(strip(prior[d]!.output))) : null]),
  }));
}

async function loadPrior(tenantId: string, campaignId: string): Promise<Prior> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null }>(
    `select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const p: Prior = {};
  for (const r of rows) p[r.agent] = { output: r.output ?? {}, markdown: r.markdown ?? "", mode: r.mode };
  return p;
}

const loadDocs = (tenantId: string, campaignId: string) => tx([tenantId], (q) => q.q<Doc>(
  `select filename, kind, analysis, left(text_excerpt, case when kind = 'keywords' then 200000 else 8000 end) excerpt, path from documents where campaign_id = $1 and kind in ('brief','brand','keywords') and status = 'analysed' order by created_at`, [campaignId]));

/** Run one agent to completion and persist its run row. Never throws. */
export async function runAgent(tenantId: string, campaignId: string, agent: AgentKey, runId?: string, signal?: AbortSignal, fresh = true): Promise<boolean> {
  const t0 = Date.now();
  let fp: string | null = null;
  if (REUSABLE.has(agent)) {
    try {
      const [campaign, prior, documents, own] = await Promise.all([
        getCampaign(tenantId, campaignId), loadPrior(tenantId, campaignId), loadDocs(tenantId, campaignId),
        tx([tenantId], (q) => q.one<{ output: Record<string, unknown> | null; markdown: string | null }>(`select output, markdown from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent])),
      ]);
      fp = await fingerprint(tenantId, agent, campaign, prior, documents);
      const was = (own?.output?._reuse ?? null) as { fp?: string; at?: string } | null;
      const ageDays = was?.at ? (Date.now() - Date.parse(was.at)) / 86400e3 : Infinity;
      if (!fresh && REUSE_DAYS > 0 && inScope(agent, campaign) && was?.fp === fp && ageDays <= REUSE_DAYS && (own?.markdown ?? "").trim()) {
        const when = new Date(was.at!).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
        const line = `Reused the result from ${when}: the brief, the documents and the steps this one reads have not changed, so nothing was spent. To refresh it, run this step on its own or use "Refresh everything".`;
        await tx([tenantId], (q) => q.q(
          `update agent_runs set status = 'done', started_at = now(), finished_at = now(), error = null, log = $3::jsonb, tokens_in = 0, tokens_out = 0, cost_usd = 0, ms = $4 where campaign_id = $1 and agent = $2`,
          [campaignId, agent, JSON.stringify([{ at: new Date().toISOString(), msg: line }]), Date.now() - t0]));
        return true;
      }
    } catch (e) { console.error(`[reuse ${agent}]`, e); fp = null; }
  }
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
    const [campaign, prior, documents] = await Promise.all([
      getCampaign(tenantId, campaignId),
      loadPrior(tenantId, campaignId),
      loadDocs(tenantId, campaignId),
    ]);
    if (!inScope(agent, campaign)) {
      push(`${AGENT_META[agent].label} does not apply to this kind of content, skipped.`);
      await save(`, status = 'skipped', finished_at = now(), output = null, markdown = null, ms = $3`, [Date.now() - t0]);
      return true;
    }
    const cacheDir = cacheDirOf(campaignId);
    fs.mkdirSync(cacheDir, { recursive: true });
    const ctx: AgentCtx = {
      tenantId, campaign, prior, documents, geo: geoOf(campaign), cacheDir,
      log: push,
      stopped: () => !!signal?.aborted,
      py: async (command, input, timeoutMs) => runPy(command, input, { timeoutMs, signal, onLog: (l) => { try { push(l); } catch {} } }),
      csv: (sql, params) => exportCsv(tenantId, sql, params),
      llm: async (o) => {
        if (signal?.aborted) throw new Stopped();
        const task = o.task ?? AGENT_META[agent].task;
        try {
          const r = await runLLM({ tenantId, campaignId, task, system: o.system, prompt: o.prompt, json: o.json, cache: o.cache, override: o.maxTokens ? { maxTokens: o.maxTokens } : undefined });
          usage.push(r);
          push(`Model ${r.model}${r.fallback ? " (stand-in route)" : ""} · ${r.tokensIn}→${r.tokensOut} tokens${r.cached ? ` (${r.cached} from cache)` : ""} · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}${(r.attempts ?? 1) > 1 ? ` · attempt ${r.attempts}` : ""}${r.repaired ? " · reply repaired" : ""}`);
          return r;
        } catch (e) {
          if (signal?.aborted) throw new Stopped();
          push(e instanceof LLMUnavailable ? `${e.message}. ${e.hint}` : `Model call failed: ${(e as Error).message}`);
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
    if (mine && mine.usd > 0) push(`DataForSEO spend by this agent: $${mine.usd.toFixed(3)}${mine.cap != null ? ` of its $${mine.cap.toFixed(2)} share` : ""} (run limit $${runLedger(rid)!.budget.toFixed(2)}).`);
    const last = usage[usage.length - 1];
    const cost = usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    push(`Finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await save(`, status = 'done', finished_at = now(), output = $3::jsonb, markdown = $4, mode = $5, provider = $6, model = $7, tokens_in = $8, tokens_out = $9, cost_usd = $10, ms = $11`, [
      JSON.stringify(fp ? { ...(res.output ?? {}), _reuse: { fp, at: new Date().toISOString() } } : res.output ?? {}), res.markdown ?? "", res.mode, last?.provider ?? null, last?.model ?? null,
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
    // A missing key or a missing earlier step is something the user settles, not a code fault for the Code Fixer.
    if (!/API key|No output has been written|No model (answered|was available)|Settings → Keys/i.test((e as Error).message)) recordError({ source: "agent", where: `agent run`, message: (e as Error).message, stack: (e as Error).stack ?? null });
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
export async function startBuild(tenantId: string, campaignId: string, opts: { from?: AgentKey; only?: AgentKey; agents?: AgentKey[]; fresh?: boolean } = {}) {
  if (builds.has(campaignId)) return { started: false, reason: "already running" };
  const list: AgentKey[] = opts.agents?.length ? AGENT_ORDER.filter((a) => opts.agents!.includes(a)) : opts.only ? [opts.only] : opts.from ? downstream(opts.from) : [...AGENT_ORDER];
  // What the user asked for by name is always run afresh; the rest of the list may stand on an unchanged stored result.
  const forced = new Set<AgentKey>(opts.fresh ? list : opts.only ? [opts.only] : opts.from ? [opts.from] : []);
  const job: Job = { agents: new Set<AgentKey>(), startedAt: Date.now(), stop: null, aborts: new Map(), tenantId, held: new Set(), dropped: new Set(), pending: new Set(), pump: () => {} };
  const runId = crypto.randomUUID();
  openRun(runId, (await getCampaign(tenantId, campaignId)).dfs_budget_usd, list);
  builds.set(campaignId, job);
  const release = (await import("../awake")).keepAwake("content build");
  await tx([tenantId], async (q) => {
    for (const a of list)
      await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'queued')
                 on conflict (campaign_id, agent) do update set status = 'queued', error = null, log = '[]', started_at = null, finished_at = null`, [tenantId, campaignId, a]);
    await q.q(`update campaigns set status = case when status = 'live' then 'live' else 'building' end, run_state = null, updated_at = now() where id = $1`, [campaignId]);
  });
  void (async () => {
    try {
      const pending = new Set<AgentKey>(list);
      job.pending = pending;
      const finished = new Set<AgentKey>();
      const inList = new Set<AgentKey>(list);
      await new Promise<void>((resolve) => {
        const pump = () => {
          if ((!pending.size || job.stop) && !job.agents.size) return resolve();
          if (job.stop) return; // stopping: nothing new starts; the agents in flight are being ended
          for (const a of AGENT_ORDER) {
            if (job.agents.size >= PARALLEL) break;
            if (!pending.has(a) || job.held.has(a)) continue;
            // Wait only for upstream agents that are part of this run; the rest are read from their last finished run.
            if (AGENT_META[a].deps.some((d) => inList.has(d) && !finished.has(d) && !job.dropped.has(d))) continue; // a cancelled agent is read from its last finished result
            pending.delete(a);
            job.agents.add(a);
            const ac = new AbortController();
            job.aborts.set(a, ac);
            void runAgent(tenantId, campaignId, a, runId, ac.signal, forced.has(a)).then((ok) => {
              if (!ok && ac.signal.aborted && !job.dropped.has(a)) pending.add(a); // stopped mid-way: it is part of what Resume runs
            }).finally(() => {
              job.agents.delete(a);
              job.aborts.delete(a);
              if (!job.held.has(a) || job.dropped.has(a)) finished.add(a); // a held agent has not finished: what needs it waits
              pump();
            });
          }
          // Nothing in flight and nothing can start: what is left is held (or waits for a held agent). The run ends
          // as stopped, owing exactly those agents — Resume on any of them, or on the run, carries on.
          if (!job.agents.size && pending.size) resolve();
        };
        job.pump = pump;
        pump();
      });
      if (job.stop) await settleStopped(tenantId, campaignId, job.stop, AGENT_ORDER.filter((a) => pending.has(a)));
      else if (pending.size) await settleStopped(tenantId, campaignId, "stop", AGENT_ORDER.filter((a) => pending.has(a)));
    } finally {
      release();
      builds.delete(campaignId);
      await tx([tenantId], (q) => q.q(
        `update campaigns set status = case when status = 'live' then 'live' when exists (select 1 from agent_runs where campaign_id = $1 and agent = 'score' and status = 'done') then 'built' else 'connected' end, updated_at = now() where id = $1`, [campaignId])).catch(() => {});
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
    return { ok: false, message: "Nothing is running for this brief." };
  }
  if (job) return { ok: false, message: "The builder is already running." };
  const st = await tx([tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: AgentKey[] } | null }>(`select run_state from campaigns where id = $1`, [campaignId]));
  const stoppedRows = await tx([tenantId], (q) => q.q<{ agent: AgentKey }>(`select agent from agent_runs where campaign_id = $1 and status = 'stopped'`, [campaignId]));
  const owed = new Set<AgentKey>([...(st?.run_state?.state === "stopped" ? st.run_state.remaining ?? [] : []), ...stoppedRows.map((r) => r.agent)]);
  const remaining = AGENT_ORDER.filter((a) => owed.has(a));
  if (!remaining.length) return { ok: false, message: "There is no stopped run to resume." };
  const r = await startBuild(tenantId, campaignId, { agents: remaining });
  return { ok: !!r.started, message: r.started ? `Resumed — ${remaining.length} agent${remaining.length === 1 ? "" : "s"} left to run.` : "Could not resume." };
}

/**
 * Stop, resume or cancel ONE agent.
 *   stop   — ends it if it is running, or holds it if it is queued. It, and every agent that needs it, waits; the
 *            agents that do not need it carry on.
 *   resume — runs it again (with whatever was waiting for it), inside the current run or as a new one.
 *   cancel — takes it out of the run: it goes back to its last finished result, or to "not run".
 */
export async function controlAgent(tenantId: string, campaignId: string, agent: AgentKey, action: "stop" | "resume" | "cancel"): Promise<{ ok: boolean; message: string }> {
  const label = AGENT_META[agent].label;
  const job = builds.get(campaignId);
  const row = await tx([tenantId], (q) => q.one<{ status: string }>(`select status from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));
  const inFlight = !!job?.agents.has(agent), waiting = !!job?.pending.has(agent);
  const setStatus = (status: string) => tx([tenantId], (q) => q.q(`update agent_runs set status = $3, started_at = null, finished_at = null where campaign_id = $1 and agent = $2 and status in ('queued','running','stopped')`, [campaignId, agent, status]));
  const revert = () => tx([tenantId], async (q) => {
    await q.q(`update agent_runs set status = 'done', error = null where campaign_id = $1 and agent = $2 and status in ('queued','running','stopped') and output is not null`, [campaignId, agent]);
    await q.q(`delete from agent_runs where campaign_id = $1 and agent = $2 and status in ('queued','running','stopped')`, [campaignId, agent]);
    await q.q(`update campaigns set run_state = case when run_state is null then null else jsonb_set(run_state, '{remaining}', coalesce((select jsonb_agg(x) from jsonb_array_elements(run_state->'remaining') x where x <> to_jsonb($2::text)), '[]'::jsonb)) end where id = $1`, [campaignId, agent]);
  });

  if (action === "stop") {
    if (!job || (!inFlight && !waiting)) return { ok: false, message: `${label} is not running or queued.` };
    if (job.held.has(agent) && !inFlight) return { ok: false, message: `${label} is already stopped.` };
    job.held.add(agent);
    if (inFlight) job.aborts.get(agent)?.abort(); // runAgent records it as stopped and it returns to the waiting set
    else await setStatus("stopped");
    job.pump();
    return { ok: true, message: `${label} stopped. Agents that need it wait; the others carry on. Resume runs it again.` };
  }

  if (action === "cancel") {
    if (job && (inFlight || waiting)) {
      job.dropped.add(agent);
      job.held.delete(agent);
      job.pending.delete(agent);
      if (inFlight) {
        const ac = job.aborts.get(agent);
        ac?.abort();
        // Wait for the agent to let go before its row is put back, so its own "stopped" write cannot land afterwards.
        for (let i = 0; i < 100 && job.agents.has(agent); i++) await new Promise((r) => setTimeout(r, 100));
      }
      await revert();
      job.pump();
      return { ok: true, message: `${label} cancelled for this run.` };
    }
    if (row?.status === "stopped" || row?.status === "queued" || row?.status === "running") {
      await revert();
      return { ok: true, message: `${label} cancelled.` };
    }
    return { ok: false, message: `${label} has nothing to cancel.` };
  }

  // resume
  if (job) {
    if (job.stop) return { ok: false, message: "The run is being stopped. Resume the run once it has stopped." };
    if (inFlight) return { ok: false, message: `${label} is already running.` };
    if (job.held.has(agent) || waiting) {
      job.held.delete(agent);
      job.pending.add(agent);
      await setStatus("queued");
      job.pump();
      return { ok: true, message: `${label} resumed.` };
    }
    return { ok: false, message: `${label} is not stopped. Wait for the run to finish, then run it again.` };
  }
  if (row?.status !== "stopped") return { ok: false, message: `${label} is not stopped.` };
  const stopped = await tx([tenantId], (q) => q.q<{ agent: AgentKey }>(`select agent from agent_runs where campaign_id = $1 and status = 'stopped'`, [campaignId]));
  const waitingOnIt = new Set(downstream(agent));
  const agents = [agent, ...stopped.map((r) => r.agent).filter((a) => a !== agent && waitingOnIt.has(a))];
  const r = await startBuild(tenantId, campaignId, { agents });
  return { ok: !!r.started, message: r.started ? `${label} resumed${agents.length > 1 ? `, with ${agents.length - 1} agent${agents.length === 2 ? "" : "s"} that were waiting for it` : ""}.` : "Could not resume." };
}

/** Rows left 'running'/'queued' by a restart are not running any more. */
export async function reapStaleRuns() {
  const { sys } = await import("../db");
  // A restart in the middle of a run leaves it STOPPED, not failed: Resume on the builder page carries on from there.
  await sys(`update campaigns c set run_state = jsonb_build_object('state','stopped','reason','restart','at', now(),
               'remaining', (select coalesce(jsonb_agg(r.agent), '[]'::jsonb) from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued','stopped')))
             where exists (select 1 from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued'))`).catch(() => {});
  await sys(`update agent_runs set status = 'stopped', error = null, started_at = null, finished_at = null where status in ('running','queued')`).catch(() => {});
  // Same rule as the end of a run: a campaign whose plan was already built stays built (the live dashboard needs it).
  await sys(`update campaigns c set status = case when exists (select 1 from agent_runs r where r.campaign_id = c.id and r.agent = 'score' and r.status = 'done') then 'built' else 'connected' end
             where status = 'building'`).catch(() => {});
}

/**
 * A run that a restart cut short is carried on by itself, from the agents that were left — the user started it and
 * should not have to notice the restart. Guarded twice so a fault can never loop and spend money: only a run stopped
 * by a restart in the last two hours is resumed, and at most twice per campaign in six hours (after that it stays
 * stopped, with Resume on the builder page). A run the user stopped is never touched.
 */
export async function resumeInterruptedBuilds() {
  if (process.env.CGM_SCHEDULER === "off") return;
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
