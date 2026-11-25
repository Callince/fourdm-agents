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
const g = globalThis as unknown as { __scmAwake?: { holders: Map<number, string>; seq: number; child: ChildProcess | null } };
const s = (g.__scmAwake ??= { holders: new Map(), seq: 0, child: null });
const OFF = process.env.SCM_SCHEDULER === "off" || process.platform !== "darwin";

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

const HOSTS = ["connectors.windsor.ai", "openrouter.ai", "api.anthropic.com"];
export async function isOnline(): Promise<boolean> {
  if (process.env.SCM_PROVIDERS === "off") return true;
  // Name lookups only — nothing is sent to these services. One answer is enough.
  const r = await Promise.allSettled(HOSTS.map((h) => Promise.race([dns.lookup(h), new Promise((_, rej) => setTimeout(() => rej(new Error("slow")), 4000))])));
  return r.some((x) => x.status === "fulfilled");
}

let waiting: Promise<boolean> | null = null;
/** Resolves true as soon as the network answers, false if it has not within `maxMs`. Returns at once when online. */
export function waitOnline(maxMs = 45 * 60_000): Promise<boolean> {
  if (waiting) return waiting;
  waiting = (async () => {
    if (await isOnline()) return true;
    const t0 = Date.now();
    console.log("[awake] the network is not reachable (asleep or offline) — waiting for it instead of using up attempts");
    while (Date.now() - t0 < maxMs) {
      await new Promise((r) => setTimeout(r, 10_000));
      if (await isOnline()) {
        console.log(`[awake] the network is back after ${Math.round((Date.now() - t0) / 1000)}s — carrying on`);
        return true;
      }
    }
    console.log("[awake] the network did not come back in time");
    return false;
  })().finally(() => { waiting = null; });
  return waiting;
}
export const isUnreachable = (e: unknown) => /couldn't reach|could not reach|fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network/i.test((e as Error)?.message ?? "");
