import "server-only";
import { allTenantIds } from "./tenants";

/**
 * In-process scheduler (single node). During a campaign the first-party funnel is analysed every
 * hour and the dashboard report refreshed every second hour; the tick itself decides which of a
 * brand's campaigns are running. A failing tenant never stops the others.
 */
const g = globalThis as unknown as { __pcmSched?: { started: boolean; last: Record<string, number>; log: { at: string; job: string; ok: boolean; msg?: string }[] } };
const state = (g.__pcmSched ??= { started: false, last: {}, log: [] });

function record(job: string, ok: boolean, msg?: string) {
  state.log.unshift({ at: new Date().toISOString(), job, ok, msg });
  state.log.length = Math.min(state.log.length, 200);
  if (!ok) console.error(`[scheduler] ${job}: ${msg}`);
}

export async function runHourly(report: boolean) {
  const { tick } = await import("./firstparty");
  const tenants = await allTenantIds();
  for (const t of tenants) {
    try {
      await tick(t, "hourly");
      if (report) await tick(t, "report");
      if (report) await (await import("./flow")).liveTick(t).catch((e) => record("audience flow", false, (e as Error).message));
    } catch (e) {
      record("firstparty", false, (e as Error).message);
    }
  }
  record(report ? "hourly+report" : "hourly", true, `${tenants.length} brand(s)`);
}

export const schedulerStatus = () => ({ started: state.started, last: state.last, log: state.log.slice(0, 30) });

export function startScheduler() {
  if (state.started || process.env.PCM_SCHEDULER === "off") return;
  state.started = true;
  let busy = false;
  const fire = () => {
    if (busy) return;
    busy = true;
    const hour = new Date().getUTCHours();
    state.last.hourly = Date.now();
    runHourly(hour % 2 === 0)
      // Account data: any brand whose stored data is over a day old is topped up (new accounts get their full history).
      .then(async () => {
        const { dailyPulls } = await import("./connect/api");
        const r = await dailyPulls();
        if (r.started) record("data pull", true, `${r.started} of ${r.brands} brand(s) refreshed`);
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
  // Account data is different — reading the brand's own accounts costs nothing per call. Ninety seconds after boot:
  // close pulls the restart cut short, then pull every brand whose data is stale or was never pulled.
  setTimeout(() => {
    void (async () => {
      try {
        const { dailyPulls, reapInterruptedPulls } = await import("./connect/api");
        void import("./connect/coverage").then((m) => m.writeCoverage());
        const cut = await reapInterruptedPulls();
        const r = await dailyPulls();
        if (cut.length || r.started) record("data pull at boot", true, `${cut.length} interrupted pull(s) closed, ${r.started} brand(s) refreshed`);
        const o = await (await import("./connect/api")).retryOwed();
        if (o.started) record("owed periods at boot", true, `${o.started} brand(s) read again`);
      } catch (e) {
        record("data pull at boot", false, (e as Error).message);
      }
    })();
  }, 90_000).unref?.();
}
