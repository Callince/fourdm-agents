import "server-only";
import dns from "node:dns/promises";

/**
 * Steady — the one place that decides how hard this application leans on an outside service, so that a slow or
 * unreachable service costs time instead of failing the work. Identical in every application that carries it.
 *
 *  lane(name)      one queue per outside service. It lets a few calls through at a time and changes that number
 *                  by what the service does: a call that times out or is told "busy" halves it, a run of clean
 *                  answers raises it again. When the service cannot be reached at all (the computer slept, the
 *                  network dropped, the service is down) the lane HOLDS — nothing new is sent, callers wait — and
 *                  it checks every few seconds until the service answers, then lets everything through again.
 *  through(...)    run one call inside a lane.
 *  steadyFetch()   fetch through a lane, tried again on the failures that pass by themselves (could not connect,
 *                  429, a gateway error). A paid call is only tried again when it is certain the first one was
 *                  never processed, so nothing is ever bought twice.
 *
 * Nothing here invents an answer: when a service stays down past the hold limit the caller gets the real error
 * and records the work as owed.
 */

export type Verdict = "ok" | "slow" | "busy" | "down" | "fail";

type Lane = {
  name: string; limit: number; max: number; active: number; streak: number;
  queue: (() => void)[];
  /** No call starts before this time (a "busy" answer asked us to back off). */
  coolUntil: number; cool: number;
  holding: Promise<void> | null; downSince: number | null;
  probe: () => Promise<boolean>; maxHoldMs: number;
  stats: { ok: number; slow: number; busy: number; down: number; lastOkAt: number | null; lastFault: string | null; lastFaultAt: number | null };
};

const g = globalThis as unknown as { __steadyLanes?: Map<string, Lane> };
const lanes = (g.__steadyLanes ??= new Map<string, Lane>());
const FAST = process.env.STEADY_FAST === "1"; // tests: waits shrink to milliseconds
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, FAST ? Math.min(ms, 15) : ms));
const jitter = (ms: number) => Math.round(ms * (0.75 + Math.random() * 0.5));

/** Can this host be found and reached at all? A name lookup, then one tiny request — any HTTP answer counts. */
export async function reachable(host: string): Promise<boolean> {
  try {
    await Promise.race([dns.lookup(host), new Promise((_, rej) => setTimeout(() => rej(new Error("slow")), 5000))]);
    await fetch(`https://${host}/`, { method: "HEAD", signal: AbortSignal.timeout(8000) });
    return true;
  } catch {
    return false;
  }
}

export function lane(name: string, o: { start?: number; max?: number; probe?: () => Promise<boolean>; maxHoldMs?: number } = {}): Lane {
  let l = lanes.get(name);
  if (!l) {
    l = {
      name, limit: o.start ?? 3, max: o.max ?? 4, active: 0, streak: 0, queue: [], coolUntil: 0, cool: 0, holding: null, downSince: null,
      probe: o.probe ?? (async () => true), maxHoldMs: o.maxHoldMs ?? 20 * 60_000,
      stats: { ok: 0, slow: 0, busy: 0, down: 0, lastOkAt: null, lastFault: null, lastFaultAt: null },
    };
    lanes.set(name, l);
  }
  return l;
}

/** What every lane is doing right now — for a status page or a log line. */
export const steadyStatus = () =>
  [...lanes.values()].map((l) => ({ name: l.name, state: l.holding ? "waiting for it to answer" : l.limit < l.max ? "going gently" : "normal", atOnce: l.limit, running: l.active, queued: l.queue.length, ...l.stats }));

function hold(l: Lane, why: string) {
  if (l.holding) return;
  l.downSince = Date.now();
  console.log(`[steady] ${l.name} cannot be reached (${why}) — holding its calls until it answers`);
  l.holding = (async () => {
    let gap = 5000;
    while (Date.now() - l.downSince! < l.maxHoldMs) {
      await wait(jitter(gap));
      if (await l.probe().catch(() => false)) {
        console.log(`[steady] ${l.name} answers again after ${Math.round((Date.now() - l.downSince!) / 1000)}s — carrying on`);
        break;
      }
      gap = Math.min(gap * 1.6, 60_000);
    }
    if (Date.now() - l.downSince! >= l.maxHoldMs) console.error(`[steady] ${l.name} has not answered for ${Math.round(l.maxHoldMs / 60000)} min — letting calls through so they can be recorded as owed`);
    l.holding = null;
    l.downSince = null;
    l.limit = 1; // come back gently
    l.streak = 0;
    pump(l);
  })();
}

function pump(l: Lane) {
  while (l.queue.length && l.active < l.limit && !l.holding) {
    l.active++;
    l.queue.shift()!();
  }
}

function settle(l: Lane, v: Verdict, why: string) {
  if (v === "ok") {
    l.stats.ok++;
    l.stats.lastOkAt = Date.now();
    l.cool = 0;
    if (++l.streak >= 5 && l.limit < l.max) {
      l.limit++;
      l.streak = 0;
    }
    return;
  }
  if (v === "fail") return; // the service answered and said no (bad key, bad request): nothing to do with load
  l.streak = 0;
  l.stats.lastFault = why.slice(0, 160);
  l.stats.lastFaultAt = Date.now();
  if (v === "down") {
    l.stats.down++;
    hold(l, why);
    return;
  }
  l.stats[v]++;
  if (l.limit > 1) {
    l.limit = Math.max(1, Math.floor(l.limit / 2));
    console.log(`[steady] ${l.name} is ${v === "slow" ? "slow" : "busy"} (${why.slice(0, 90)}) — now ${l.limit} call(s) at a time`);
  }
  if (v === "busy") {
    l.cool = Math.min(l.cool ? l.cool * 2 : 4000, 60_000);
    l.coolUntil = Date.now() + jitter(l.cool);
  }
}

/**
 * Run `fn` inside the lane. `judge` says what the outcome means for the service's health (it never changes the
 * outcome). `urgent` calls — small ones a person is waiting on — do not queue behind heavy ones, but still wait
 * out a hold.
 */
export async function through<T>(l: Lane, fn: () => Promise<T>, judge: (result: T | undefined, error: unknown) => { v: Verdict; why?: string }, o: { urgent?: boolean } = {}): Promise<T> {
  if (l.holding) await l.holding;
  if (o.urgent) l.active++;
  else if (l.active < l.limit && !l.queue.length) l.active++;
  else await new Promise<void>((r) => l.queue.push(r));
  const cool = l.coolUntil - Date.now();
  if (cool > 0 && !o.urgent) await wait(cool);
  try {
    const r = await fn();
    const j = judge(r, undefined);
    settle(l, j.v, j.why ?? "");
    return r;
  } catch (e) {
    const j = judge(undefined, e);
    settle(l, j.v, j.why ?? (e as Error)?.message ?? "");
    throw e;
  } finally {
    l.active--;
    pump(l);
  }
}

// ───────────── fetch ─────────────

const CONNECT = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|UND_ERR_CONNECT_TIMEOUT|EADDRNOTAVAIL/;
const codeOf = (e: unknown) => {
  const c = (e as { cause?: { code?: string; message?: string }; code?: string } | null) ?? {};
  return `${c.code ?? ""} ${c.cause?.code ?? ""} ${c.cause?.message ?? ""}`;
};
const isTimeout = (e: unknown) => (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
/** The request never left this computer or never reached the service: certain that nothing was processed. */
export const neverSent = (e: unknown) => !isTimeout(e) && CONNECT.test(codeOf(e));

/** Seconds a 429 / 503 asked us to wait, capped. */
function retryAfter(res: Response, fallbackMs: number): number {
  const h = res.headers.get("retry-after");
  if (!h) return fallbackMs;
  const s = Number(h);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(h) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 90_000) : fallbackMs;
}

export type SteadyOpts = {
  /** One clock per attempt. */
  timeoutMs?: number;
  /** Attempts in all (default 3). */
  tries?: number;
  /**
   * read — a free, repeatable read: tried again on any passing failure, including a timeout (once).
   * paid — a call that costs money or starts something: tried again only when the first attempt certainly was not
   *        processed (could not connect, or the service answered 429 / 502 / 503 before doing the work).
   */
  kind?: "read" | "paid";
  urgent?: boolean;
  /** Calls allowed at once on this service to begin with / at most. */
  start?: number; max?: number;
  /** false when a timeout says something about this one request (a slow model), not about the service's load. */
  slowIsLoad?: boolean;
};

/**
 * fetch, through the service's lane, with patient retries. Returns the last Response whatever its status (the caller
 * reads the error body as before); throws the last network error or timeout when no attempt got an answer.
 */
export async function steadyFetch(service: string, url: string, init: RequestInit = {}, o: SteadyOpts = {}): Promise<Response> {
  const host = new URL(url).host;
  const l = lane(service, { start: o.start ?? 4, max: o.max ?? 6, probe: () => reachable(host) });
  const tries = Math.max(1, o.tries ?? 3);
  const paid = o.kind === "paid";
  let timeouts = 0;
  for (let i = 1; ; i++) {
    let res: Response | null = null;
    let err: unknown = null;
    try {
      res = await through(l, () => fetch(url, { ...init, signal: AbortSignal.timeout(o.timeoutMs ?? 120_000) }), (r, e) => {
        if (r) return r.status === 429 ? { v: "busy", why: "HTTP 429" } : r.status >= 502 && r.status <= 504 ? { v: "busy", why: `HTTP ${r.status}` } : { v: r.status >= 400 ? "fail" : "ok" };
        if (isTimeout(e)) return o.slowIsLoad === false ? { v: "fail" } : { v: "slow", why: "no answer in time" };
        return neverSent(e) ? { v: "down", why: codeOf(e).trim() || "no connection" } : { v: "busy", why: codeOf(e).trim() || "connection lost" };
      }, { urgent: o.urgent });
    } catch (e) {
      err = e;
    }
    if (res) {
      const again = res.status === 429 || res.status === 502 || res.status === 503 || (!paid && res.status === 504);
      if (!again || i >= tries) return res;
      const ms = retryAfter(res, jitter(2500 * i * i));
      await res.body?.cancel().catch(() => {});
      await wait(ms);
      continue;
    }
    const again = neverSent(err) || (!paid && (isTimeout(err) ? ++timeouts <= 1 : true));
    if (!again || i >= tries) throw err;
    await wait(jitter(1500 * i * i));
  }
}
