import "server-only";
import crypto from "node:crypto";
import { tx } from "../db";
import { currencyOf, getCampaign, type Campaign } from "../campaigns";
import { geoOf } from "../geo";
import { LLMUnavailable, runLLM, type LLMResult } from "../llm";
import { runPy, Stopped } from "../py";
import { exportCsv } from "./data";
import { charge, openRun, room, runLedger, runScope } from "../providers/budget";
import { lineCaps, planRun, type RunCaps, type RunPlan } from "../providers/plan";
import { clearCells, putCells } from "../cells";
import { AGENT_META, AGENT_ORDER, downstream, type AgentCtx, type AgentKey, type AgentModule, type Gate, type Prior } from "./types";
import { recordError } from "../fixer/store";
import { effectiveCap } from "@/lib/audit";

/** Lazy registry — one failing module never takes the others down. */
const MODULES: Record<AgentKey, () => Promise<AgentModule>> = {
  brief: () => import("./brief"), ingest: () => import("./ingest"), features: () => import("./features"),
};

/** Price the run for this brief: its depth and cap. */
export async function planFor(campaign: Campaign): Promise<RunPlan> {
  return planRun({ depth: campaign.depth, capUsd: effectiveCap(campaign.cost_cap_usd), competitors: campaign.competitors.length });
}

/** Stages that do not read each other run side by side, this many at a time. */
const PARALLEL = Math.max(1, Math.min(6, Number(process.env.BMM_PARALLEL ?? 4) || 4));

type Job = { agents: Set<AgentKey>; startedAt: number; stop: "stop" | "cancel" | "gate" | null; gate: { stage: AgentKey; gate: Gate } | null; aborts: Map<AgentKey, AbortController>; tenantId: string; runId: string; plan: RunPlan; kick?: () => void };
const g = globalThis as unknown as { __bmmBuilds?: Map<string, Job> };
const builds = (g.__bmmBuilds ??= new Map());
export const isBuilding = (campaignId: string) => builds.has(campaignId);
/** The live ledger of the run in flight (null when nothing is running). */
export const liveSpend = (campaignId: string) => {
  const j = builds.get(campaignId);
  return j ? { plan: j.plan, ledger: runLedger(j.runId) } : null;
};

async function loadPrior(tenantId: string, campaignId: string): Promise<Prior> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null; gate: Gate | null }>(
    `select agent, output, markdown, mode, gate from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const p: Prior = {};
  for (const r of rows) p[r.agent] = { output: r.output ?? {}, markdown: r.markdown ?? "", mode: r.mode, gate: r.gate };
  return p;
}

/** Run one stage to completion and persist its run row. Never throws. false = failed or stopped; "gate" = its hard gate failed. */
export async function runAgent(tenantId: string, campaignId: string, agent: AgentKey, runId?: string, signal?: AbortSignal, caps?: RunCaps, noModel = false): Promise<boolean | "gate"> {
  const t0 = Date.now();
  const log: { at: string; msg: string }[] = [];
  const usage: LLMResult[] = [];
  let flushAt = 0;
  const save = (extra = "", params: unknown[] = []) =>
    tx([tenantId], (q) => q.q(`update agent_runs set log = $2::jsonb ${extra} where campaign_id = $1 and agent = $${params.length + 3}`, [campaignId, JSON.stringify(log.slice(-200)), ...params, agent])).catch((e) => console.error(`[stage ${agent}] could not save its run row:`, (e as Error).message));
  const push = (msg: string) => {
    if (signal?.aborted) throw new Stopped(); // a stage that was stopped does no more work at its next step
    log.push({ at: new Date().toISOString(), msg: String(msg).slice(0, 500) });
    if (Date.now() - flushAt > 1500) {
      flushAt = Date.now();
      void save();
    }
  };
  await tx([tenantId], (q) => q.q(
    `insert into agent_runs (tenant_id, campaign_id, agent, status, started_at) values ($1,$2,$3,'running',now())
     on conflict (campaign_id, agent) do update set status = 'running', started_at = now(), finished_at = null, error = null, log = '[]', provider = null, model = null, mode = null, tokens_in = 0, tokens_out = 0, cost_usd = null, ms = null, gate = null`,
    [tenantId, campaignId, agent]));
  try {
    const [campaign, prior, documents, sheet] = await Promise.all([
      getCampaign(tenantId, campaignId),
      loadPrior(tenantId, campaignId),
      tx([tenantId], (q) => q.q<{ filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }>(
        `select filename, analysis, left(text_excerpt, 6000) excerpt from documents where campaign_id = $1 and kind = 'brief' order by created_at`, [campaignId])),
      tx([tenantId], (q) => q.one<{ filename: string; path: string }>(`select filename, path from documents where campaign_id = $1 and kind in ('leads','sales') order by created_at desc limit 1`, [campaignId])),
    ]);
    const currency = currencyOf(campaign);
    const useCaps = caps ?? (await planFor(campaign)).caps;
    const code = AGENT_META[agent].code;
    const ctx: AgentCtx = {
      tenantId, campaign, currency, prior, documents, leadSheet: sheet, geo: geoOf(campaign), caps: useCaps,
      log: push,
      stopped: () => !!signal?.aborted,
      py: (command, input, timeoutMs) => runPy(command, input, { timeoutMs, signal, onLog: (l) => { try { push(l); } catch {} } }),
      csv: (sql, params) => exportCsv(tenantId, sql, params),
      cells: async (cells) => { await putCells(tenantId, campaignId, code, cells, currency); },
      llm: async (o) => {
        if (signal?.aborted) throw new Stopped();
        if (noModel) { push("Written again after a data pull, by the rules: no model is asked."); return null; }
        // The cost governor: once the run has no room left a model step is skipped and the stage writes from the computed numbers.
        const left = room(tenantId, 0.005);
        if (!left.ok) {
          push(`The run's cost cap of $${left.budget.toFixed(2)} is reached — this step is written from the computed numbers, without a model.`);
          return null;
        }
        try {
          const task = o.task ?? AGENT_META[agent].task;
          const r = await runLLM({ tenantId, campaignId, task, system: o.system, prompt: o.prompt, json: o.json, anthropicOnly: o.firstParty !== false });
          usage.push(r);
          charge(tenantId, r.provider, `${task}:${r.model}`, r.costUsd, `llm:${agent}`);
          push(`Model ${r.model}${r.fallback ? " (stand-in)" : ""} · ${r.tokensIn}→${r.tokensOut} tokens · ${(r.ms / 1000).toFixed(1)}s${r.costUsd != null ? ` · $${r.costUsd.toFixed(4)}` : ""}${(r.attempts ?? 1) > 1 ? ` · attempt ${r.attempts}` : ""}${r.repaired ? " · reply repaired" : ""}`);
          return r;
        } catch (e) {
          push(e instanceof LLMUnavailable ? `${e.message} — writing this document from the computed numbers.` : `Model call failed: ${(e as Error).message} — writing this document from the computed numbers.`);
          return null;
        }
      },
    };
    push(`${code} · ${AGENT_META[agent].label} started`);
    const mod = await MODULES[agent]();
    await clearCells(tenantId, campaignId, code).catch(() => {});
    // Every paid call the stage makes is counted against this run's cost cap.
    let rid = runId;
    if (!rid) {
      rid = crypto.randomUUID();
      const plan = await planFor(campaign);
      openRun(rid, plan.cap_usd, lineCaps(plan));
    }
    const res = await runScope.run({ tenantId, campaignId, runId: rid, agent }, () => mod.run(ctx));
    const ledger = runLedger(rid);
    const mine = ledger?.by_agent.find((x) => x.agent === agent);
    if (mine && mine.usd > 0 && ledger) push(`Paid services used by this stage: $${mine.usd.toFixed(3)} (run total $${ledger.spent.toFixed(2)} of the $${ledger.budget.toFixed(2)} cap).`);
    const last = usage[usage.length - 1];
    const cost = mine && mine.usd > 0 ? mine.usd : usage.some((u) => u.costUsd != null) ? usage.reduce((s, u) => s + (u.costUsd ?? 0), 0) : null;
    const gate: Gate = res.gate && typeof res.gate === "object" ? res.gate : { name: AGENT_META[agent].gate, passed: true, hard: false, reason: "", checks: [] };
    const blocked = !gate.passed && gate.hard;
    push(blocked ? `Gate failed — ${gate.name}: ${gate.reason}` : gate.passed ? `Gate passed — ${gate.name}` : `Gate flag — ${gate.name}: ${gate.reason}`);
    push(`Finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await save(`, status = $12, finished_at = now(), output = $3::jsonb, markdown = $4, mode = $5, provider = $6, model = $7, tokens_in = $8, tokens_out = $9, cost_usd = $10, ms = $11, gate = $13::jsonb, error = $14`, [
      JSON.stringify(res.output ?? {}), res.markdown ?? "", res.mode, last?.provider ?? null, last?.model ?? null,
      usage.reduce((s, u) => s + u.tokensIn, 0), usage.reduce((s, u) => s + u.tokensOut, 0), cost, Date.now() - t0, blocked ? "gate_failed" : "done", JSON.stringify(gate), blocked ? gate.reason.slice(0, 1000) : null,
    ]);
    return blocked ? "gate" : true;
  } catch (e) {
    if (e instanceof Stopped || signal?.aborted) {
      log.push({ at: new Date().toISOString(), msg: "Stopped by the user — nothing from this run of the stage was saved. Resume runs it again." });
      await save(`, status = 'stopped', finished_at = now(), error = null, ms = $3`, [Date.now() - t0]);
      return false;
    }
    console.error(`[stage ${agent}]`, e);
    try { push(`Failed: ${(e as Error).message}`); } catch {}
    recordError({ source: "agent", where: `stage ${AGENT_META[agent].code} ${agent}`, message: (e as Error).message, stack: (e as Error).stack ?? null });
    await save(`, status = 'error', finished_at = now(), error = $3, ms = $4`, [(e as Error).message.slice(0, 1000), Date.now() - t0]);
    return false;
  }
}

/**
 * After an account-data pull: S2 is written again from the fresh rows, so every page moves with the data. Rules only —
 * no model is asked (a name a model placed before keeps its place, see S2). Only for a brief built before, and never
 * beside a build (the build writes S2 itself); a build asked for meanwhile waits for it (startBuild).
 */
const refreshing = new Map<string, Promise<boolean>>();
export function refreshTotals(tenantId: string, campaignId: string): Promise<boolean> {
  if (builds.has(campaignId)) return Promise.resolve(false);
  const cur = refreshing.get(campaignId);
  if (cur) return cur;
  const p = (async () => {
    const s2 = await tx([tenantId], (q) => q.one<{ status: string }>(`select status from agent_runs where campaign_id = $1 and agent = 'features'`, [campaignId]));
    if (s2?.status !== "done") return false;
    return (await runAgent(tenantId, campaignId, "features", undefined, undefined, undefined, true)) === true;
  })().finally(() => refreshing.delete(campaignId));
  refreshing.set(campaignId, p);
  return p;
}

/**
 * The stages a run must really contain. Two rules keep the pipeline whole whichever button started it:
 *   · a stage never runs on an upstream stage that has not FINISHED — the unfinished upstream stages join the run and
 *     go first (running S2 while S1 has failed runs S1, then S2);
 *   · when a stage is produced afresh, every finished stage that reads it is written again (`redo`), so a later
 *     stage never rests on a stage that was missing, failed or has since changed.
 */
async function completeList(tenantId: string, campaignId: string, asked: AgentKey[], withRedo: boolean): Promise<{ list: AgentKey[]; added: AgentKey[]; redo: AgentKey[] }> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; status: string }>(`select agent, status from agent_runs where campaign_id = $1`, [campaignId]));
  const by = new Map(rows.map((r) => [r.agent, r]));
  const done = (a: AgentKey) => by.get(a)?.status === "done";
  const set = new Set<AgentKey>(asked);
  const added: AgentKey[] = [], redo: AgentKey[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of [...set]) for (const d of AGENT_META[a].deps) if (!set.has(d) && !done(d)) { set.add(d); added.push(d); grew = true; }
    if (!withRedo) continue;
    // A finished stage that reads a stage being produced in this run: what it says is about to go out of date.
    for (const a of AGENT_ORDER) {
      if (set.has(a) || !done(a)) continue;
      if (AGENT_META[a].deps.some((d) => set.has(d))) { set.add(a); redo.push(a); grew = true; }
    }
  }
  return { list: AGENT_ORDER.filter((a) => set.has(a)), added: AGENT_ORDER.filter((a) => added.includes(a)), redo: AGENT_ORDER.filter((a) => redo.includes(a)) };
}

/**
 * Start the pipeline in the background. Returns immediately.
 *   {}            → every stage
 *   {from: key}   → that stage and every stage that reads it (its results went stale)
 *   {only: key}   → that one stage
 * Stages whose upstream stages have all finished run side by side (PARALLEL at a time). A stage whose HARD gate fails
 * stops the run: nothing new starts, and the stages left are marked blocked until the user fixes the cause or overrides.
 * A stage that reads a stage which ERRORED is not started either — a bad number is never carried forward — and the run
 * is left STOPPED with the failed stage and everything behind it still owed, so Resume runs exactly those.
 * Whatever is asked for, the list is completed first (see completeList): unfinished upstream stages are added.
 */
export async function startBuild(tenantId: string, campaignId: string, opts: { from?: AgentKey; only?: AgentKey; agents?: AgentKey[] } = {}) {
  await refreshing.get(campaignId)?.catch(() => {});
  if (builds.has(campaignId)) return { started: false, reason: "already running" };
  const asked: AgentKey[] = opts.agents?.length ? AGENT_ORDER.filter((a) => opts.agents!.includes(a)) : opts.only ? [opts.only] : opts.from ? downstream(opts.from) : [...AGENT_ORDER];
  const { list, added, redo } = await completeList(tenantId, campaignId, asked, !opts.only);
  const campaign = await getCampaign(tenantId, campaignId);
  const plan = await planFor(campaign);
  const runId = crypto.randomUUID();
  const job: Job = { agents: new Set<AgentKey>(), startedAt: Date.now(), stop: null, gate: null, aborts: new Map(), tenantId, runId, plan };
  openRun(runId, plan.cap_usd, lineCaps(plan));
  builds.set(campaignId, job);
  const release = (await import("../awake")).keepAwake("data refresh");
  const startedAt = new Date().toISOString();
  await tx([tenantId], async (q) => {
    for (const a of list)
      await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'queued')
                 on conflict (campaign_id, agent) do update set status = 'queued', error = null, log = '[]', started_at = null, finished_at = null`, [tenantId, campaignId, a]);
    await q.q(`update campaigns set status = 'building', run_state = null, last_run = $2::jsonb, updated_at = now() where id = $1`,
      [campaignId, JSON.stringify({ run_id: runId, depth: plan.depth, cap_usd: plan.cap_usd, estimate_usd: plan.total_usd, dropped: plan.dropped, lines: plan.lines, started_at: startedAt, stages: list })]);
  });
  const why = (a: AgentKey, msg: string) => tx([tenantId], (q) => q.q(`update agent_runs set log = $3::jsonb where campaign_id = $1 and agent = $2 and status = 'queued'`, [campaignId, a, JSON.stringify([{ at: new Date().toISOString(), msg }])])).catch(() => {});
  for (const a of added) await why(a, `Added to this run: a stage that was asked for reads ${AGENT_META[a].code}, and ${AGENT_META[a].code} had not finished.`);
  for (const a of redo) await why(a, `Written again in this run: a stage it reads is being produced afresh.`);
  void (async () => {
    const failed = new Set<AgentKey>();
    const errored = new Set<AgentKey>();
    const pending = new Set<AgentKey>(list);
    try {
      // The run starts at once. A preparation runs beside it and holds back ONLY the stage that needs it:
      //   · fresh account data (pulled when the stored data is over a day old)  → S1 ingest waits for it.
      // Everything else begins immediately.
      const holds = new Map<AgentKey, string>();
      const note = (a: AgentKey, msg: string) => tx([tenantId], (q) => q.q(
        `update agent_runs set log = $3::jsonb where campaign_id = $1 and agent = $2 and status = 'queued'`, [campaignId, a, JSON.stringify([{ at: new Date().toISOString(), msg }])])).catch(() => {});
      let kick: () => void = () => {};
      const hold = (a: AgentKey, msg: string, work: () => Promise<unknown>) => {
        if (!list.includes(a)) return;
        holds.set(a, msg);
        void note(a, msg);
        void work().catch((e) => console.error(`[refresh] ${msg}:`, (e as Error).message)).finally(() => { holds.delete(a); kick(); });
      };
      if (!opts.only && process.env.BMM_AUTO_PULL !== "off" && !campaign.is_demo)
        hold("ingest", "Waiting for the account data refresh to finish — the other stages are already running.", async () => {
          const { pullIfStale, waitForPull } = await import("../connect/api");
          // A first pull of a large account can take a while; S1 waits for it (up to 45 minutes) rather than read half a history.
          if (await pullIfStale(tenantId, 24, "builder")) await waitForPull(tenantId, 45 * 60e3);
        });
      const finished = new Set<AgentKey>();
      const inList = new Set<AgentKey>(list);
      await new Promise<void>((resolve) => {
        const pump = () => {
          kick = pump;
          job.kick = pump;
          if ((!pending.size || job.stop) && !job.agents.size) return resolve();
          if (job.stop) return; // stopping: nothing new starts; the stages in flight are ending
          for (const a of AGENT_ORDER) {
            if (job.agents.size >= PARALLEL) break;
            if (!pending.has(a)) continue;
            // A stage that reads a failed stage is not started.
            if (AGENT_META[a].deps.some((d) => failed.has(d))) { pending.delete(a); failed.add(a); finished.add(a); continue; }
            // Wait only for upstream stages that are part of this run; the rest are read from their last finished run.
            if (AGENT_META[a].deps.some((d) => inList.has(d) && !finished.has(d))) continue;
            if (holds.has(a)) continue; // its preparation is still running; pump() is called again when it ends
            pending.delete(a);
            job.agents.add(a);
            const ac = new AbortController();
            job.aborts.set(a, ac);
            void runAgent(tenantId, campaignId, a, runId, ac.signal, plan.caps).then((ok) => {
              if (ok === "gate") {
                failed.add(a);
                if (!job.stop) { job.stop = "gate"; job.gate = { stage: a, gate: { name: AGENT_META[a].gate, passed: false, hard: true, reason: "", checks: [] } }; }
              } else if (!ok && ac.signal.aborted) pending.add(a); // stopped mid-way: it is part of what Resume runs
              else if (!ok) { failed.add(a); errored.add(a); }
            }).finally(() => {
              job.agents.delete(a);
              job.aborts.delete(a);
              finished.add(a);
              pump();
            });
          }
          // Everything left was just ruled out because it reads a failed stage, and nothing is in flight: the run is over.
          // (Without this the run never ended when the failed stage was the only one running.)
          if (!pending.size && !job.agents.size) return resolve();
          if (!job.agents.size && pending.size && !job.stop && !holds.size) {
            // Nothing can start: what is left reads a failed stage (handled above) — never hang a run on it.
            for (const a of pending) { failed.add(a); finished.add(a); }
            pending.clear();
            resolve();
          }
        };
        pump();
      });
      const left = AGENT_ORDER.filter((a) => pending.has(a));
      if (job.stop === "gate") await settleGate(tenantId, campaignId, job.gate!.stage, left);
      else if (job.stop) await settleStopped(tenantId, campaignId, job.stop, left);
      // Stages that could not start because an upstream stage errored.
      const blocked = AGENT_ORDER.filter((a) => failed.has(a) && inList.has(a));
      if (blocked.length) {
        const first = AGENT_ORDER.find((a) => errored.has(a));
        await tx([tenantId], (q) => q.q(`update agent_runs set status = 'blocked', error = $3 where campaign_id = $1 and agent = any($2::text[]) and status = 'queued'`,
          [campaignId, blocked, `Waiting on ${first ? `${AGENT_META[first].code} (${AGENT_META[first].label}), which failed` : "a stage that did not finish"} — Resume runs it again, then this stage.`])).catch(() => {});
        // A failed stage leaves the run stopped, not finished: Resume runs the failed stage and everything behind it.
        if (first && !job.stop)
          await tx([tenantId], (q) => q.q(`update campaigns set run_state = $2::jsonb where id = $1`, [campaignId, JSON.stringify({ state: "stopped", reason: "error", stage: first, remaining: blocked, at: new Date().toISOString() })])).catch(() => {});
      }
    } finally {
      release();
      const ledger = runLedger(runId);
      builds.delete(campaignId);
      await tx([tenantId], (q) => q.q(
        `update campaigns set status = case when exists (select 1 from agent_runs where campaign_id = $1 and agent = 'features' and status = 'done') then 'built' else 'connected' end,
                last_run = coalesce(last_run, '{}'::jsonb) || $2::jsonb, updated_at = now() where id = $1`,
        [campaignId, JSON.stringify({ finished_at: new Date().toISOString(), spent_usd: ledger?.spent ?? 0, partial: !!ledger?.cap_reached, refused_calls: ledger?.refused ?? 0, by_provider: ledger?.by_provider ?? [], by_line: ledger?.by_line ?? [] })])).catch(() => {});
    }
  })();
  return { started: true, agents: list, added, redo, plan };
}

export const runningAgents = (campaignId: string): AgentKey[] => [...(builds.get(campaignId)?.agents ?? [])];

/** A hard gate failed: the stages left are blocked, and the run waits for a fix (Resume) or an override. */
async function settleGate(tenantId: string, campaignId: string, stage: AgentKey, remaining: AgentKey[]) {
  await tx([tenantId], async (q) => {
    const row = await q.one<{ gate: Gate | null }>(`select gate from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, stage]);
    await q.q(`update agent_runs set status = 'blocked', started_at = null, finished_at = null, error = $3 where campaign_id = $1 and agent = any($2::text[]) and status in ('queued','running','stopped')`,
      [campaignId, remaining, `Waiting on the ${AGENT_META[stage].code} gate: ${row?.gate?.reason ?? "it did not pass"}`]);
    await q.q(`update campaigns set run_state = $2::jsonb where id = $1`, [campaignId, JSON.stringify({ state: "gate", stage, gate: row?.gate ?? null, remaining, at: new Date().toISOString(), reason: "gate" })]);
  });
}

/** Record what a stopped run still owes (Stop), or wipe it (Cancel). */
async function settleStopped(tenantId: string, campaignId: string, mode: "stop" | "cancel", remaining: AgentKey[]) {
  await tx([tenantId], async (q) => {
    if (mode === "stop") {
      await q.q(`update agent_runs set status = 'stopped', started_at = null, finished_at = null where campaign_id = $1 and agent = any($2::text[]) and status in ('queued','running','stopped')`, [campaignId, remaining]);
      await q.q(`update campaigns set run_state = $2::jsonb where id = $1`, [campaignId, JSON.stringify({ state: "stopped", remaining, at: new Date().toISOString(), reason: "user" })]);
    } else {
      // Cancelled: a stage that has an earlier finished result goes back to it; one that never finished goes back to "not run".
      await q.q(`update agent_runs set status = 'done', error = null where campaign_id = $1 and status in ('queued','running','stopped','blocked') and output is not null`, [campaignId]);
      await q.q(`delete from agent_runs where campaign_id = $1 and status in ('queued','running','stopped','blocked')`, [campaignId]);
      await q.q(`update campaigns set run_state = null where id = $1`, [campaignId]);
    }
  });
}

/**
 * Stop the running pipeline (it can be resumed), cancel the whole run, resume a stopped one, or — for a run waiting on
 * a failed gate — `override` it: the gate is recorded as overridden by that person (the report prints it) and the
 * stages left carry on. `resume` on a gate-stopped run runs the failed stage again first.
 */
export async function controlBuild(tenantId: string, campaignId: string, action: "stop" | "resume" | "cancel" | "override", by?: string): Promise<{ ok: boolean; message: string }> {
  const job = builds.get(campaignId);
  if (action === "stop" || action === "cancel") {
    if (job) {
      job.stop = job.stop === "cancel" ? "cancel" : action;
      for (const ac of job.aborts.values()) ac.abort(); // ends the stages in flight: their Python is killed
      job.kick?.(); // a run that is only waiting on a preparation ends now, not when the preparation does
      return { ok: true, message: action === "stop" ? "Stopping — the stages in flight are being ended. Resume carries on from here." : "Cancelling the run." };
    }
    if (action === "cancel") {
      await settleStopped(tenantId, campaignId, "cancel", []);
      return { ok: true, message: "The run was cancelled." };
    }
    return { ok: false, message: "Nothing is running for this brief." };
  }
  if (job) return { ok: false, message: "The data refresh is already running." };
  const st = await tx([tenantId], (q) => q.one<{ run_state: { state?: string; stage?: AgentKey; remaining?: AgentKey[] } | null }>(`select run_state from campaigns where id = $1`, [campaignId]));
  const rs = st?.run_state;
  const remaining = (rs?.remaining ?? []).filter((a) => AGENT_ORDER.includes(a));
  if (rs?.state === "gate" && rs.stage) {
    if (action === "override") {
      await tx([tenantId], (q) => q.q(
        `update agent_runs set status = 'done', error = null, gate = coalesce(gate, '{}'::jsonb) || $3::jsonb where campaign_id = $1 and agent = $2 and status = 'gate_failed'`,
        [campaignId, rs.stage, JSON.stringify({ overridden: true, overridden_by: by ?? "a user", overridden_at: new Date().toISOString() })]));
      if (!remaining.length) {
        await tx([tenantId], (q) => q.q(`update campaigns set run_state = null where id = $1`, [campaignId]));
        return { ok: true, message: "The gate was overridden. There was nothing left to run." };
      }
      const r = await startBuild(tenantId, campaignId, { agents: remaining });
      return { ok: !!r.started, message: r.started ? `Gate overridden — ${remaining.length} stage${remaining.length === 1 ? "" : "s"} left to run. The override is recorded on the stage.` : "Could not carry on." };
    }
    const again = AGENT_ORDER.filter((a) => a === rs.stage || remaining.includes(a));
    const r = await startBuild(tenantId, campaignId, { agents: again });
    return { ok: !!r.started, message: r.started ? `Running ${AGENT_META[rs.stage].code} again, then the ${remaining.length} stage${remaining.length === 1 ? "" : "s"} after it.` : "Could not resume." };
  }
  if (action === "override") return { ok: false, message: "No gate is waiting for a decision." };
  if (rs?.state !== "stopped" || !remaining.length) return { ok: false, message: "There is no stopped run to resume." };
  const r = await startBuild(tenantId, campaignId, { agents: remaining });
  return { ok: !!r.started, message: r.started ? `Resumed — ${remaining.length} stage${remaining.length === 1 ? "" : "s"} left to run.` : "Could not resume." };
}

/** Rows left 'running'/'queued' by a restart are not running any more. */
export async function reapStaleRuns() {
  const { sys } = await import("../db");
  // A restart in the middle of a run leaves it STOPPED, not failed: Resume on the Refresh data page carries on from there.
  await sys(`update campaigns c set run_state = jsonb_build_object('state','stopped','reason','restart','at', now(),
               'remaining', (select coalesce(jsonb_agg(r.agent), '[]'::jsonb) from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued','stopped')))
             where exists (select 1 from agent_runs r where r.campaign_id = c.id and r.status in ('running','queued'))`).catch(() => {});
  await sys(`update agent_runs set status = 'stopped', error = null, started_at = null, finished_at = null where status in ('running','queued')`).catch(() => {});
  // A brief left with a failed stage and no way to carry on (a run from before failures were resumable): it becomes a
  // stopped run whose Resume runs the failed stage and the stages waiting on it.
  await sys(`update campaigns c set run_state = jsonb_build_object('state','stopped','reason','error','at', now(),
               'stage', (select r.agent from agent_runs r where r.campaign_id = c.id and r.status = 'error' order by r.started_at limit 1),
               'remaining', (select jsonb_agg(r.agent) from agent_runs r where r.campaign_id = c.id and r.status in ('error','blocked')))
             where c.run_state is null and exists (select 1 from agent_runs r where r.campaign_id = c.id and r.status = 'error')`).catch(() => {});
  await sys(`update campaigns c set status = case when exists (select 1 from agent_runs r where r.campaign_id = c.id and r.agent = 'features' and r.status = 'done') then 'built' else 'connected' end
             where status = 'building'`).catch(() => {});
}

/**
 * A run that a restart cut short is carried on by itself, from the stages that were left — the user started it and
 * should not have to notice the restart. Guarded twice so a fault can never loop and spend money: only a run stopped
 * by a restart in the last two hours is resumed, and at most twice per brief in six hours (after that it stays
 * stopped, with Resume on the Refresh data page). A run the user stopped, or one waiting on a gate, is never touched.
 */
export async function resumeInterruptedBuilds() {
  if (process.env.BMM_SCHEDULER === "off") return;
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
      console.log(`[refresh] ${c.brand}: the run was cut short by a restart again — it has already been carried on twice, so it stays stopped. Press Resume on the Refresh data page.`);
      continue;
    }
    seen[c.id] = [...times, Date.now()];
    try { fs.writeFileSync(file, JSON.stringify(seen)); } catch {}
    const r = await controlBuild(c.tenant_id, c.id, "resume").catch((e) => ({ ok: false, message: (e as Error).message }));
    console.log(`[refresh] ${c.brand}: the run was cut short by a restart — ${r.ok ? `carried on automatically, ${c.n} stage(s) left` : `could not be carried on (${r.message})`}`);
  }
}
