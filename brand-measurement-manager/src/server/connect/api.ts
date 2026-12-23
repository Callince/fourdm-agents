import { adsSpan, setAdsScope, type AdsScope } from "./ads";
import "server-only";
import { sys, sysOne, tx } from "../db";
import { keepAwake } from "../awake";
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
 *   builder  — an data refresh is starting and the stored data is more than a day old
 *   daily    — the scheduler, once a day for every brand with ready accounts
 * Every run is written to pull_runs, so the page can show what was pulled, when and why — across restarts.
 */
export type PullTrigger = "manual" | "connect" | "builder" | "daily" | "reach";
export type PullJob = { state: "running" | "done" | "error"; trigger: PullTrigger; startedAt: string; finishedAt: string | null; days: number | null; log: string[]; result: PullResult | null; error: string | null };
const g = globalThis as unknown as { __bmmPullJobs?: Map<string, PullJob>; __bmmPullWait?: Map<string, Promise<void>>; __bmmPullAgain?: Map<string, PullTrigger> };
const jobs = (g.__bmmPullJobs ??= new Map<string, PullJob>());
const waits = (g.__bmmPullWait ??= new Map<string, Promise<void>>());
const again = (g.__bmmPullAgain ??= new Map<string, PullTrigger>());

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
    `update pull_runs set finished_at = now(), ok = false, error = 'Interrupted by a server restart — carried on automatically from the parts already stored.' where finished_at is null returning tenant_id`).catch(() => []);
  return [...new Set(rows.map((r) => r.tenant_id))];
}

export const pullHistory = (tenantId: string, limit = 8) =>
  tx([tenantId], (q) => q.q<{ id: string; trigger: PullTrigger; days: number | null; started_at: string; finished_at: string | null; ok: boolean; rows: { ga4?: number; gsc?: number; pages?: number; paths?: number; events?: number }; messages: string[]; error: string | null }>(
    `select id, trigger, days, started_at, finished_at, ok, rows, messages, error from pull_runs where tenant_id = $1 order by started_at desc limit $2`, [tenantId, limit]));

export function startPull(tenantId: string, days?: number, trigger: PullTrigger = "manual", scope?: AdsScope): PullJob {
  const cur = jobs.get(tenantId);
  if (cur?.state === "running") {
    // An account connected while a pull is running is not in that pull: run once more when it ends.
    if (trigger === "connect") again.set(tenantId, trigger);
    return cur;
  }
  if (scope) setAdsScope(tenantId, scope); // the choice made on the Pull data panel holds until it is changed there
  const job: PullJob = { state: "running", trigger, startedAt: new Date().toISOString(), finishedAt: null, days: days ?? null, log: [], result: null, error: null };
  jobs.set(tenantId, job);
  void recordStart(tenantId, job);
  // The log names the brand, so it is plain whose accounts a long pull is reading.
  let tag = `${trigger} · ${tenantId.slice(0, 8)}`;
  const release = keepAwake(`data pull (${trigger})`);
  const named = sysOne<{ name: string }>(`select name from tenants where id = $1`, [tenantId]).then((t) => { if (t?.name) tag = `${trigger} · ${t.name}`; }).catch(() => {});
  const p = named
    .then(() => {
      console.log(`[pull ${tag}] started${days ? ` (top-up of the last ${days} days; ad accounts only inside the measurement brief's dates)` : " (every source: the measurement brief's dates)"}`);
      return pullAll(tenantId, { days, onLog: (line) => { job.log.push(line); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); console.log(`[pull ${tag}] ${line}`); } });
    })
    .then(async (r) => { await import("../db").then((m) => m.refreshStats(m.STAT_TABLES.raw)).catch(() => {}); job.result = r; job.state = "done"; console.log(`[pull ${tag}] finished ok=${r.ok} rows=${JSON.stringify(r.rows)}`); })
    .catch((e) => { job.state = "error"; job.error = "The pull stopped unexpectedly."; console.error("[connect] pull failed:", (e as Error).message); })
    .then(async () => {
      release();
      job.finishedAt = new Date().toISOString();
      await record(tenantId, job);
      if (job.state === "done") await afterPull(tenantId, trigger);
      waits.delete(tenantId);
      const next = again.get(tenantId);
      again.delete(tenantId);
      if (next) startPull(tenantId, undefined, next);
    });
  waits.set(tenantId, p);
  return job;
}

/**
 * After a pull: every brief built before gets its daily totals written again from the rows just stored, so the pages
 * move with the data without a rebuild. A build's own pull is left to that build; a reach-only pull changes no totals.
 */
export async function afterPull(tenantId: string, trigger: PullTrigger) {
  if (trigger === "builder" || trigger === "reach") return;
  try {
    const built = await tx([tenantId], (q) => q.q<{ campaign_id: string }>(`select campaign_id from agent_runs where tenant_id = $1 and agent = 'features' and status = 'done'`, [tenantId]));
    const { refreshTotals } = await import("../agents/pipeline");
    for (const b of built) await refreshTotals(tenantId, b.campaign_id);
  } catch (e) {
    console.error("[connect] totals after the pull:", (e as Error).message);
  }
}

/** Ready Search Console / GA4 connections of a real (non-demo) brand, and when each was last pulled. */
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
  // With dates in the measurement brief the question is not "how old is the data" but "is every source stored for exactly
  // those dates". If one is not (the dates changed, a source was added, the last read failed), all of them are read
  // again for the brief's dates. If all are, a period that has ended needs nothing more — its figures are final four
  // days after the end date; before that the usual age rule applies.
  const s = await adsSpan(tenantId).catch(() => null);
  if (s?.brief && s.start <= s.end) {
    const exact = conns.every((c) => c.config?.brief_span?.ok && c.config.brief_span.from === s.start && c.config.brief_span.to === s.end);
    if (!exact) return startPull(tenantId, undefined, trigger);
    const settled = conns.every((c) => +new Date(c.config!.brief_span!.at) >= +new Date(`${s.end}T00:00:00Z`) + 5 * 864e5);
    if (settled || Date.now() - oldest < maxAgeHours * 3600e3) return null;
    return startPull(tenantId, undefined, trigger);
  }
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

const gk = globalThis as unknown as { __bmmKeep?: { windsor: Map<string, "ok" | "rejected" | "unreachable">; lastRetry: Map<string, number> } };
const keep = (gk.__bmmKeep ??= { windsor: new Map(), lastRetry: new Map() });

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
      // Only periods inside the measurement brief's dates are still wanted; with a brief the retry reads those dates again.
      const bs = await adsSpan(t.id).catch(() => null);
      const owed = (await pullable(t.id)).flatMap((c) => c.config?.gaps ?? []).filter((x) => !bs?.brief || (x.from >= bs.start && x.to <= bs.end));
      if (!owed.length) continue;
      brands++;
      const tries = Math.max(...owed.map((x) => x.tries || 1));
      const waitMs = Math.min(30 * 2 ** (tries - 1), 360) * 60e3;
      const last = Math.max(keep.lastRetry.get(t.id) ?? 0, +new Date(jobs.get(t.id)?.finishedAt ?? 0) || 0);
      if (Date.now() - last < waitMs) continue;
      keep.lastRetry.set(t.id, Date.now());
      console.log(`[pull daily] ${owed.length} owed period(s) for brand ${t.id.slice(0, 8)} — fetching them again`);
      startPull(t.id, bs?.brief ? undefined : 1, "daily");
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
  const { serviceKey } = await import("../llm");
  const { testWindsorKey } = await import("./windsor");
  const { recordError } = await import("../fixer/store");
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  const seen = new Set<string>();
  let ok = 0, back = false;
  for (const t of tenants) {
    const uses = (await pullable(t.id).catch(() => [])).some((c) => c.route === "windsor");
    const key = uses ? await serviceKey(t.id, "windsor").catch(() => null) : null;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = await testWindsorKey(key);
    const now = r.ok ? "ok" : /rejected/i.test(r.message) ? "rejected" : "unreachable";
    const was = keep.windsor.get(key);
    keep.windsor.set(key, now);
    if (now === "ok") ok++;
    if (now === was) continue;
    if (now === "ok" && was) { back = true; console.log("[connect] Windsor.ai answers again"); }
    if (now === "rejected") recordError({ source: "data", where: "Windsor.ai connection check", message: "Windsor.ai rejected the API key — no account data can be pulled until a current key is saved (invalid api key)", stack: null });
    if (now === "unreachable") console.log(`[connect] Windsor.ai is not answering (${r.message}) — pulls wait for it and failed periods are kept as owed`);
  }
  if (back) for (const t of tenants) keep.lastRetry.delete(t.id);
  return { keys: seen.size, ok };
}
