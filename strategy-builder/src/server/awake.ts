import "server-only";
import { spawn, type ChildProcess } from "node:child_process";
import dns from "node:dns/promises";

/**
 * Two guards against the computer going to sleep under a long job (measured 2026-11-18: a build and a data pull lost
 * every model and Windsor call for hours while the Mac slept and woke without a network).
 *
 *  keepAwake(reason)  — while at least one build or pull holds it, macOS is asked not to idle-sleep (`caffeinate`).
 *                       It ends with the last holder, or with this process. A closed lid on battery still sleeps:
 *                       that is what the second guard is for.
 *  waitOnline()       — a call that failed because nothing could be reached waits here until the network answers
 *                       again (at most `maxMs`), so a sleep costs time, not attempts.
 */
const g = globalThis as unknown as { __sbAwake?: { holders: Map<number, string>; seq: number; child: ChildProcess | null } };
const s = (g.__sbAwake ??= { holders: new Map(), seq: 0, child: null });
const OFF = process.env.SB_SCHEDULER === "off" || process.platform !== "darwin";

export function keepAwake(reason: string): () => void {
  const id = ++s.seq;
  s.holders.set(id, reason);
  if (!OFF && !s.child) {
    try {
      // -i no idle sleep, -s no system sleep on mains power, -w ends by itself if this server goes away
      const c = spawn("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
      c.on("error", () => { if (s.child === c) s.child = null; });
      c.on("exit", () => { if (s.child === c) s.child = null; });
      c.unref();
      s.child = c;
      console.log(`[awake] keeping the computer awake: ${reason}`);
    } catch {}
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    s.holders.delete(id);
    if (!s.holders.size && s.child) {
      s.child.kill();
      s.child = null;
      console.log("[awake] nothing is running — the computer may sleep again");
    }
  };
}

const HOSTS = ["openrouter.ai", "api.anthropic.com", "api.apify.com", "www.google.com"];
type Net = { offlineSince: number | null; lastBack: number | null; pauses: number; probe: (() => Promise<boolean>) | null };
const n = ((globalThis as unknown as { __sbNet?: Net }).__sbNet ??= { offlineSince: null, lastBack: null, pauses: 0, probe: null });

/** Tests only: replace the network probe (null puts the real one back). */
export function setOnlineProbe(fn: (() => Promise<boolean>) | null) {
  n.probe = fn;
}

export async function isOnline(): Promise<boolean> {
  if (n.probe) return n.probe();
  if (process.env.SB_PROVIDERS === "off" && process.env.SB_NET_CHECK !== "on") return true;
  // Name lookups only — nothing is sent to these services. One answer is enough.
  const r = await Promise.allSettled(HOSTS.map((h) => Promise.race([dns.lookup(h), new Promise((_, rej) => setTimeout(() => rej(new Error("slow")), 4000))])));
  return r.some((x) => x.status === "fulfilled");
}

/** What the builder shows: is the app paused for the network right now, and since when. */
export const networkState = () => ({ offline: n.offlineSince != null, since: n.offlineSince ? new Date(n.offlineSince).toISOString() : null, last_back: n.lastBack ? new Date(n.lastBack).toISOString() : null, pauses: n.pauses });

let waiting: Promise<boolean> | null = null;
/**
 * PAUSE until the network answers again. A network that is down is never an error in this app: whatever was about to
 * run waits here — for as long as it takes (a day at most) — and then carries on from the same step. Returns true
 * when online (at once if it already is), false only if the wait was given up after `maxMs`.
 */
export function waitOnline(maxMs = 24 * 3600_000): Promise<boolean> {
  if (waiting) return waiting;
  waiting = (async () => {
    if (await isOnline()) return true;
    const t0 = Date.now();
    n.offlineSince = t0;
    n.pauses++;
    console.log("[awake] the network is not reachable (asleep or offline) — paused, waiting for it to return");
    let step = 3000;
    while (Date.now() - t0 < maxMs) {
      await new Promise((r) => setTimeout(r, step));
      step = Math.min(15_000, step + 2000);
      if (await isOnline()) {
        // a network that has just come back is often not usable for a few seconds
        await new Promise((r) => setTimeout(r, n.probe ? 0 : 4000));
        if (!(await isOnline())) continue;
        console.log(`[awake] the network is back after ${Math.round((Date.now() - t0) / 1000)}s — carrying on`);
        n.offlineSince = null;
        n.lastBack = Date.now();
        return true;
      }
    }
    console.log("[awake] the network did not come back in time");
    n.offlineSince = null;
    return false;
  })().finally(() => { waiting = null; });
  return waiting;
}

/**
 * Wait for the network before a step that needs it, telling the work log once. Ends early (throws nothing, returns
 * false) if `signal` is aborted — a paused run can still be stopped by the user.
 */
export async function whenOnline(log?: (m: string) => void, signal?: AbortSignal): Promise<boolean> {
  if (await isOnline()) return true;
  log?.("Paused — the network is not reachable. Waiting for it to return; nothing is lost and no attempt is used up.");
  const t0 = Date.now();
  const back = await Promise.race([waitOnline(), new Promise<boolean>((res) => signal?.addEventListener("abort", () => res(false), { once: true }))]);
  if (back && !signal?.aborted) log?.(`The network is back after ${Math.round((Date.now() - t0) / 1000)}s — carrying on from where it paused.`);
  return back && !signal?.aborted;
}
export const isUnreachable = (e: unknown) => /couldn't reach|could not reach|fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network/i.test((e as Error)?.message ?? "");
