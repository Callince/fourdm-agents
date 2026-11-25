import "server-only";

/**
 * The embedded database and the bulk loaders run on the server's own thread, so one long step stops every page from
 * answering. This watches for that and names the step: each heavy step leaves a mark, and whenever the server has
 * been unable to answer for more than two seconds the log says for how long and which steps filled the time.
 */
const g = globalThis as unknown as { __scmLag?: { started: boolean; trail: [number, string][] } };
const s = (g.__scmLag ??= { started: false, trail: [] });

/** Hand the thread back so waiting requests are answered, then carry on. */
export const breathe = () => new Promise<void>((r) => setImmediate(r));
/** Breathe when `ms` of unbroken work has gone by since the last pause; returns the time of the last pause. */
export async function pace(since: number, ms = 40): Promise<number> {
  if (Date.now() - since < ms) return since;
  await breathe();
  return Date.now();
}

export function mark(label: string) {
  s.trail.push([Date.now(), label]);
  if (s.trail.length > 400) s.trail.splice(0, 200);
}

export function startLagWatch() {
  if (s.started) return;
  s.started = true;
  const EVERY = 500;
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    const lag = now - last - EVERY;
    if (lag > 2000) {
      const i = Math.max(0, s.trail.findIndex(([t]) => t >= last) - 1);
      const parts: string[] = [];
      for (let k = i; k < s.trail.length; k++) {
        const ms = (s.trail[k + 1]?.[0] ?? now) - Math.max(s.trail[k][0], last);
        if (ms >= 700) parts.push(`${s.trail[k][1]} ${(ms / 1000).toFixed(1)}s`);
      }
      // A gap of minutes is the computer asleep, not a busy server.
      if (lag > 120_000) console.log(`[lag] the computer was asleep for about ${Math.round(lag / 60000)} min`);
      else console.log(`[lag] the server could not answer for ${(lag / 1000).toFixed(1)}s — ${parts.join(" · ") || "no marked step"}`);
    }
    last = now;
  }, EVERY).unref?.();
}
