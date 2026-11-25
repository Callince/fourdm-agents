import "server-only";

/**
 * In-process scheduler (single node). One job: once a day, read the official change feeds of every platform in the
 * algorithm knowledge base and store what is new. Public pages only — no key, no paid call. The (paid) step of
 * turning new changes into pointers happens on the next builder run, never here.
 */
const g = globalThis as unknown as { __sbSched?: { started: boolean; last: Record<string, number>; log: { at: string; job: string; ok: boolean; msg?: string }[] } };
const state = (g.__sbSched ??= { started: false, last: {}, log: [] });

function record(job: string, ok: boolean, msg?: string) {
  state.log.unshift({ at: new Date().toISOString(), job, ok, msg });
  state.log.length = Math.min(state.log.length, 200);
  if (!ok) console.error(`[scheduler] ${job}: ${msg}`);
}

export async function runDaily() {
  try {
    const { refreshAlgoUpdates } = await import("./algo");
    const r = await refreshAlgoUpdates();
    record("algorithm change feeds", !r.error, r.error ?? `${r.added} new item(s) from ${r.sources_ok}/${r.sources} feeds`);
  } catch (e) {
    record("algorithm change feeds", false, (e as Error).message);
  }
}

export const schedulerStatus = () => ({ started: state.started, last: state.last, log: state.log.slice(0, 30) });

export function startScheduler() {
  if (state.started || process.env.SB_SCHEDULER === "off") return;
  state.started = true;
  let busy = false;
  // Ten minutes after boot (so a restart loop cannot hammer the feeds), then every 24 hours.
  state.last.daily = Date.now() - 24 * 3600_000 + 10 * 60_000;
  setInterval(() => {
    if (busy || Date.now() - (state.last.daily ?? 0) < 24 * 3600_000) return;
    busy = true;
    state.last.daily = Date.now();
    void runDaily().finally(() => (busy = false));
  }, 60_000).unref?.();
}
