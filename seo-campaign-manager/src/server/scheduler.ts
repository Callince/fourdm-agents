import "server-only";
import { allTenantIds } from "./tenants";

/**
 * In-process scheduler (single node). The live-tracking module decides what is due for each brand's
 * campaigns: GA4 hourly, the dashboard every second hour, Search Console and tracked positions daily,
 * share of voice / backlinks / AI visibility / technical health weekly, the algorithm change log daily.
 * Paid refreshes run only for campaigns the user has put live. A failing tenant never stops the others.
 */
const g = globalThis as unknown as { __scmSched?: { started: boolean; last: Record<string, number>; log: { at: string; job: string; ok: boolean; msg?: string }[] } };
const state = (g.__scmSched ??= { started: false, last: {}, log: [] });

function record(job: string, ok: boolean, msg?: string) {
  state.log.unshift({ at: new Date().toISOString(), job, ok, msg });
  state.log.length = Math.min(state.log.length, 200);
  if (!ok) console.error(`[scheduler] ${job}: ${msg}`);
}

export async function runHourly(report: boolean) {
  const { tick } = await import("./tracking");
  const tenants = await allTenantIds();
  for (const t of tenants) {
    try {
      await tick(t, "hourly");
      if (report) await tick(t, "report");
    } catch (e) {
      record("tracking", false, (e as Error).message);
    }
  }
  record(report ? "hourly+report" : "hourly", true, `${tenants.length} brand(s)`);
}

export async function runDaily() {
  const { tick } = await import("./tracking");
  const weekly = new Date().getUTCDay() === 1;
  for (const t of await allTenantIds()) {
    try {
      await tick(t, "daily");
      if (weekly) await tick(t, "weekly");
    } catch (e) {
      record("tracking daily", false, (e as Error).message);
    }
  }
  try {
    const { refreshAlgoUpdates } = await import("./algo");
    const r = await refreshAlgoUpdates();
    record("algorithm change log", true, `${r.added} new item(s)`);
  } catch (e) {
    record("algorithm change log", false, (e as Error).message);
  }
  record(weekly ? "daily+weekly" : "daily", true);
}

export const schedulerStatus = () => ({ started: state.started, last: state.last, log: state.log.slice(0, 30) });

export function startScheduler() {
  if (state.started || process.env.SCM_SCHEDULER === "off") return;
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
        // Once a day (01:05 UTC ≈ 06:35 IST), after the pull: positions, Search Console, change log; weekly jobs on Mondays.
        if (now.getUTCHours() === 1 || Date.now() - (state.last.daily ?? 0) > 25 * 3600_000) {
          state.last.daily = Date.now();
          await runDaily();
          // The first-party tables' clean-up, at the quiet hour: it reads every row and nothing else is answered meanwhile.
          const { analyzeTables } = await import("./connect/store");
          await analyzeTables(true).then(() => record("clean-up", true), (e) => record("clean-up", false, (e as Error).message));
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
