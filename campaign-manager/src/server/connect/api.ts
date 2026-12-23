import "server-only";
import { spawn } from "node:child_process";
import { sys, tx } from "../db";
import { ApiError, unprocessable } from "../http";
import { catalogItem } from "./catalog";
import { ConnectError } from "./google";
import { pullAll, type PullResult } from "./pull";
import { isDemoTenant, listConnections } from "./store";

/** A ConnectError is the user's to fix (bad key, missing permission…): surface it as a 422 with its hint. */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ConnectError) throw unprocessable(e.message, e.hint);
    throw e;
  }
}

/**
 * The data pull. One job per brand at a time, started four ways:
 *   manual   — the "Pull data" button
 *   connect  — an account has just passed its check, so its history is fetched straight away
 *   builder  — the campaign builder is starting and the stored data is more than a day old
 *   daily    — the scheduler, once a day for every brand with ready accounts
 * Every run is written to pull_runs, so the page can show what was pulled, when and why — across restarts.
 */
export type PullTrigger = "manual" | "connect" | "builder" | "daily";
export type PullJob = { state: "running" | "done" | "error"; trigger: PullTrigger; startedAt: string; finishedAt: string | null; days: number | null; log: string[]; result: PullResult | null; error: string | null };
const g = globalThis as unknown as { __pcmPullJobs?: Map<string, PullJob>; __pcmPullWait?: Map<string, Promise<void>>; __pcmPullAgain?: Map<string, PullTrigger> };
const jobs = (g.__pcmPullJobs ??= new Map<string, PullJob>());
const waits = (g.__pcmPullWait ??= new Map<string, Promise<void>>());
const again = (g.__pcmPullAgain ??= new Map<string, PullTrigger>());

export const pullJob = (tenantId: string) => jobs.get(tenantId) ?? null;

// A run is written the moment it starts and completed when it ends, so a pull cut short by a restart leaves a trace.
const recordStart = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(`insert into pull_runs (tenant_id, trigger, days, started_at) values ($1,$2,$3,$4)`, [tenantId, job.trigger, job.days, job.startedAt])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));
const record = (tenantId: string, job: PullJob) =>
  tx([tenantId], (q) => q.q(
    `update pull_runs set finished_at = $3, ok = $4, rows = $5::jsonb, messages = $6::jsonb, error = $7 where tenant_id = $1 and started_at = $2`,
    [tenantId, job.startedAt, job.finishedAt, !!job.result?.ok, JSON.stringify(job.result?.rows ?? {}), JSON.stringify(job.result?.messages ?? []), job.error])).catch((e) => console.error("[connect] could not record the pull:", (e as Error).message));

/** At boot: pulls that were running when the server stopped are closed as interrupted, and returned so they can be run again. */
export async function reapInterruptedPulls(): Promise<string[]> {
  const rows = await sys<{ tenant_id: string }>(
    `update pull_runs set finished_at = now(), ok = false, error = 'Interrupted by a server restart — started again automatically.' where finished_at is null returning tenant_id`).catch(() => []);
  return [...new Set(rows.map((r) => r.tenant_id))];
}

export const pullHistory = (tenantId: string, limit = 8) =>
  tx([tenantId], (q) => q.q<{ id: string; trigger: PullTrigger; days: number | null; started_at: string; finished_at: string | null; ok: boolean; rows: { ads?: number; ga4?: number; gsc?: number }; messages: string[]; error: string | null }>(
    `select id, trigger, days, started_at, finished_at, ok, rows, messages, error from pull_runs where tenant_id = $1 order by started_at desc limit $2`, [tenantId, limit]));

export function startPull(tenantId: string, days?: number, trigger: PullTrigger = "manual"): PullJob {
  const cur = jobs.get(tenantId);
  if (cur?.state === "running") {
    // An account connected while a pull is running is not in that pull: run once more when it ends.
    if (trigger === "connect") again.set(tenantId, trigger);
    return cur;
  }
  const job: PullJob = { state: "running", trigger, startedAt: new Date().toISOString(), finishedAt: null, days: days ?? null, log: [], result: null, error: null };
  jobs.set(tenantId, job);
  void recordStart(tenantId, job);
  console.log(`[pull ${trigger}] started for brand ${tenantId.slice(0, 8)}${days ? ` (last ${days} days)` : " (full period)"}`);
  // Keep the Mac from idle-sleeping while a pull runs (it cannot stop a lid-close sleep; windsor.ts handles that).
  let awake: ReturnType<typeof spawn> | null = null;
  if (process.platform === "darwin" && process.env.PCM_SCHEDULER !== "off") {
    try {
      awake = spawn("/usr/bin/caffeinate", ["-i", "-t", "5400", "-w", String(process.pid)], { stdio: "ignore" });
      awake.on("error", () => {});
    } catch {}
  }
  const p = pullAll(tenantId, { days, onLog: (line) => { job.log.push(line); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); console.log(`[pull ${trigger}] ${line}`); } })
    .then((r) => { job.result = r; job.state = "done"; console.log(`[pull ${trigger}] finished ok=${r.ok} rows=${JSON.stringify(r.rows)}`); })
    .catch((e) => { job.state = "error"; job.error = "The pull stopped unexpectedly."; console.error("[connect] pull failed:", (e as Error).message); })
    .then(async () => {
      awake?.kill();
      job.finishedAt = new Date().toISOString();
      await record(tenantId, job);
      void import("./coverage").then((m) => m.writeCoverage());
      waits.delete(tenantId);
      const next = again.get(tenantId);
      again.delete(tenantId);
      if (next) startPull(tenantId, undefined, next);
    });
  waits.set(tenantId, p);
  return job;
}

/** Ready, pullable connections of a real (non-demo) brand, and when each was last pulled. */
async function pullable(tenantId: string) {
  if (await isDemoTenant(tenantId)) return [];
  return (await listConnections(tenantId)).filter((c) => c.status === "ready" && catalogItem(c.key) && catalogItem(c.key)!.feeds !== "none");
}

/**
 * Start a pull when the stored data is older than `maxAgeHours` (or was never pulled). A brand with
 * history gets a top-up of the last `topUpDays`; a connection that has never been pulled gets the full
 * default period. Returns the job when one was started or is already running, else null.
 */
export async function pullIfStale(tenantId: string, maxAgeHours: number, trigger: PullTrigger, topUpDays = 14): Promise<PullJob | null> {
  const running = jobs.get(tenantId);
  if (running?.state === "running") return running;
  const conns = await pullable(tenantId);
  if (!conns.length) return null;
  const never = conns.some((c) => !c.config?.last_pull?.at);
  const oldest = Math.min(...conns.map((c) => (c.config?.last_pull?.at ? +new Date(c.config.last_pull.at) : 0)));
  if (!never && Date.now() - oldest < maxAgeHours * 3600e3) return null;
  return startPull(tenantId, never ? undefined : topUpDays, trigger);
}

/** Wait for the brand's running pull (if any), at most `maxMs`. Never throws. */
export async function waitForPull(tenantId: string, maxMs = 10 * 60e3): Promise<void> {
  const p = waits.get(tenantId);
  if (p) await Promise.race([p, new Promise<void>((r) => setTimeout(r, maxMs))]).catch(() => {});
}

/** The scheduler's daily pass: every brand whose data is more than a day old gets a pull, one brand at a time. */
export async function dailyPulls(): Promise<{ brands: number; started: number }> {
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  let started = 0;
  for (const t of tenants) {
    try {
      const job = await pullIfStale(t.id, 24, "daily");
      if (job?.trigger === "daily") { started++; await waitForPull(t.id, 20 * 60e3); }
    } catch (e) {
      console.error("[connect] daily pull:", (e as Error).message);
    }
  }
  return { brands: tenants.length, started };
}

// ───────────── staying connected ─────────────

const gk = globalThis as unknown as { __pcmKeep?: { windsor: Map<string, "ok" | "rejected" | "unreachable">; lastRetry: Map<string, number> } };
const keep = (gk.__pcmKeep ??= { windsor: new Map(), lastRetry: new Map() });

/**
 * Periods a pull could not fetch are owed (see pull.ts). This pass, run by the scheduler every ten minutes, starts a
 * small pull for each brand that owes something — the owed periods ride along with it — and keeps doing so, further
 * apart each time (30 min, 1 h, 2 h … at most every 6 h), until nothing is owed. One brand at a time.
 */
export async function retryOwed(): Promise<{ brands: number; started: number }> {
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  let brands = 0, started = 0;
  for (const t of tenants) {
    try {
      if (jobs.get(t.id)?.state === "running") continue;
      const conns = await pullable(t.id);
      const owed = conns.flatMap((c) => c.config?.gaps ?? []);
      // Stored before the current way of fetching and reconciling (pull.ts DATA_VERSION): read the history again now,
      // not at the next daily pull.
      const { DATA_VERSION } = await import("./pull");
      const stale = conns.filter((c) => c.config?.last_pull?.at && c.config?.covered?.v !== DATA_VERSION).length;
      if (!owed.length && !stale) continue;
      brands++;
      const tries = Math.max(1, ...owed.map((x) => x.tries || 1));
      const waitMs = Math.min(30 * 2 ** (tries - 1), 360) * 60e3;
      const last = Math.max(keep.lastRetry.get(t.id) ?? 0, +new Date(jobs.get(t.id)?.finishedAt ?? 0) || 0);
      if (Date.now() - last < waitMs) continue;
      keep.lastRetry.set(t.id, Date.now());
      console.log(owed.length ? `[pull daily] ${owed.length} owed period(s) for brand ${t.id.slice(0, 8)} — fetching them again` : `[pull daily] brand ${t.id.slice(0, 8)}: ${stale} source(s) were stored before platform totals were reconciled — reading their history again`);
      startPull(t.id, 1, "daily");
      started++;
      await waitForPull(t.id, 30 * 60e3);
    } catch (e) {
      console.error("[connect] owed periods:", (e as Error).message);
    }
  }
  return { brands, started };
}

/**
 * Windsor.ai is a request-and-answer service — there is no line to hold open — so "connected" means: the key is
 * accepted and the service answers. This asks Windsor's cheapest question for every key in use and says so, once,
 * when that changes: a rejected key lands in the error inbox as a key problem, an unreachable Windsor is logged
 * (the lane in steady.ts is already holding the calls), and the moment it answers again owed periods are retried.
 */
export async function windsorHeartbeat(): Promise<{ keys: number; ok: number }> {
  const { windsorKeys } = await import("./creds");
  const { testWindsorKey } = await import("./windsor");
  const { recordError } = await import("../fixer/store");
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  const seen = new Set<string>();
  let ok = 0, back = false;
  // Every Windsor.ai account in use (the main key and those added in Settings), each asked once.
  for (const t of tenants) {
    const uses = (await pullable(t.id).catch(() => [])).some((c) => c.route === "windsor");
    for (const { key, label, id } of uses ? await windsorKeys(t.id).catch(() => []) : []) {
      if (seen.has(key)) continue;
      seen.add(key);
      const r = await testWindsorKey(key);
      const now = r.ok ? "ok" : /rejected/i.test(r.message) ? "rejected" : "unreachable";
      const was = keep.windsor.get(key);
      keep.windsor.set(key, now);
      if (now === "ok") ok++;
      if (now === was) continue;
      if (now === "ok" && was) { back = true; console.log("[connect] Windsor.ai answers again"); }
      const which = id === "main" ? "the API key" : `the API key of the Windsor.ai account “${label}” (Settings)`;
      if (now === "rejected") recordError({ source: "data", where: "Windsor.ai connection check", message: `Windsor.ai rejected ${which} — no account data can be pulled through it until a current key is saved (invalid api key)`, stack: null });
      if (now === "unreachable") console.log(`[connect] Windsor.ai is not answering (${r.message}) — pulls wait for it and failed periods are kept as owed`);
    }
  }
  if (back) for (const t of tenants) keep.lastRetry.delete(t.id);
  return { keys: seen.size, ok };
}
