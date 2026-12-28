import "server-only";
import { allTenantIds } from "./tenants";

/**
 * In-process scheduler (single node). Every hour: account data is topped up for any brand whose stored data is over a
 * day old; once a day: `runDaily`. Every ten minutes: the Windsor heartbeat and the periods a pull still owes.
 * Nothing paid runs on a schedule. A failing tenant never stops the others.
 */
const g = globalThis as unknown as { __bmmSched?: { started: boolean; last: Record<string, number>; log: { at: string; job: string; ok: boolean; msg?: string }[] } };
const state = (g.__bmmSched ??= { started: false, last: {}, log: [] });

function record(job: string, ok: boolean, msg?: string) {
  state.log.unshift({ at: new Date().toISOString(), job, ok, msg });
  state.log.length = Math.min(state.log.length, 200);
  if (!ok) console.error(`[scheduler] ${job}: ${msg}`);
}

/** Nothing in this app is paid for on a schedule: a data refresh is run by a person. Kept so the shared scheduler shape is unchanged. */
export async function runHourly(_report: boolean) {
  void allTenantIds;
}

/** Once a day, after the account-data pull. Nothing is due yet — a module with a daily job adds it here, in its own try/catch with `record`. */
export async function runDaily() {
  record("daily", true);
}

export const schedulerStatus = () => ({ started: state.started, last: state.last, log: state.log.slice(0, 30) });

export function startScheduler() {
  if (state.started || process.env.BMM_SCHEDULER === "off") return;
  state.started = true;
  let busy = false;
  const fire = () => {
    if (busy) return;
    busy = true;
    const now = new Date();
    state.last.hourly = Date.now();
    runHourly(now.getUTCHours() % 2 === 0)
      // Account data: any brand whose stored data is over a day old is topped up (new accounts get their full history).
      .then(async () => {
        const { dailyPulls } = await import("./connect/api");
        const r = await dailyPulls();
        if (r.started) record("data pull", true, `${r.started} of ${r.brands} brand(s) refreshed`);
        // Once a day (01:05 UTC ≈ 06:35 IST), after the pull.
        if (now.getUTCHours() === 1 || Date.now() - (state.last.daily ?? 0) > 25 * 3600_000) {
          state.last.daily = Date.now();
          await runDaily();
        }
      })
      .catch((e) => record("tick", false, (e as Error).message))
      .finally(() => (busy = false));
  };
  setInterval(() => {
    if (new Date().getUTCMinutes() === 5 || Date.now() - (state.last.hourly ?? 0) > 65 * 60000) fire();
  }, 60_000).unref?.();
  // Every ten minutes: is Windsor answering and is its key still accepted — and fetch again whatever a pull still owes.
  let keeping = false;
  setInterval(() => {
    if (keeping) return;
    keeping = true;
    void (async () => {
      try {
        const api = await import("./connect/api");
        await api.windsorHeartbeat();
        const r = await api.retryOwed();
        if (r.started) record("owed periods", true, `${r.started} of ${r.brands} brand(s) with owed periods pulled again`);
      } catch (e) {
        record("staying connected", false, (e as Error).message);
      } finally {
        keeping = false;
      }
    })();
  }, 10 * 60_000).unref?.();
  // Every five minutes: yesterday and today for each brand whose brief runs today (connect/api liveRefresh). Off with BMM_LIVE=off.
  let living = false;
  setInterval(() => {
    if (living || process.env.BMM_LIVE === "off") return;
    living = true;
    void import("./connect/api")
      .then((api) => api.liveRefresh())
      .then((r) => { if (r.failed) record("five-minute refresh", false, `${r.failed} of ${r.brands} brand(s) could not be refreshed`); })
      .catch((e) => record("five-minute refresh", false, (e as Error).message))
      .finally(() => (living = false));
  }, 5 * 60_000).unref?.();
  // First run shortly after boot is skipped on purpose: a restart should not trigger paid work.
  state.last.hourly = Date.now();
  state.last.daily = Date.now();
  // Account data is different — reading the brand's own accounts costs nothing per call. Ninety seconds after boot:
  // close pulls the restart cut short, then pull every brand whose data is stale or was never pulled.
  setTimeout(() => {
    void (async () => {
      try {
        const { dailyPulls, reapInterruptedPulls } = await import("./connect/api");
        const cut = await reapInterruptedPulls();
        const r = await dailyPulls();
        if (cut.length || r.started) record("data pull at boot", true, `${cut.length} interrupted pull(s) closed, ${r.started} brand(s) refreshed`);
      } catch (e) {
        record("data pull at boot", false, (e as Error).message);
      }
    })();
  }, 90_000).unref?.();
}
