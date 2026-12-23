import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The Python bridge. Every heavy calculation, crawl and model lives in ./python/cgm and is
 * reached as:   <python> -m scm <command>   with one JSON object on stdin.
 *
 *  stdout — exactly one JSON document: {"ok": true, "data": …} or {"ok": false, "error": "…"}
 *  stderr — free-form progress lines; each is forwarded to onLog (shown in the builder's work log)
 *
 * Python is the project's own venv (./.venv) — never the system interpreter.
 */

export const PY_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), "python");
export function pythonBin() {
  if (process.env.CGM_PYTHON) return process.env.CGM_PYTHON;
  const venv = path.join(/*turbopackIgnore: true*/ process.cwd(), ".venv", "bin", "python");
  return fs.existsSync(venv) ? venv : "python3";
}

export class PyError extends Error {}

/** Thrown when the user stops the run an agent belongs to. */
export class Stopped extends Error {
  constructor() {
    super("Stopped by the user");
  }
}

export function runPy<T = unknown>(command: string, input: unknown, opts: { timeoutMs?: number; onLog?: (line: string) => void; signal?: AbortSignal } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Stopped());
    const child = spawn(pythonBin(), ["-m", "cgm", command], {
      cwd: PY_DIR,
      // PYTHONUTF8: on Windows Python reads piped stdin as cp1252, so ₹, —, ” arrive garbled (and lxml then refuses them).
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONWARNINGS: "ignore", PYTHONUTF8: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      detached: true, // its own process group, so a stop also ends the crawler / browser it started
    });
    const killAll = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch {}
      }
    };
    const onAbort = () => {
      killAll();
      reject(new Stopped());
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const out: Buffer[] = [];
    let errTail = "";
    let buf = "";
    // The time limit counts only time the computer was awake. The service runs on a laptop that sleeps and wakes in
    // short "dark wakes": a plain timer counted the sleep too, so a command started just before the lid closed was killed
    // the moment the computer woke (the status board's "timed out after 240s" was always logged right after a sleep).
    const limit = opts.timeoutMs ?? 300_000;
    const TICK = 1000;
    let awake = 0, lastTick = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const gap = now - lastTick;
      lastTick = now;
      awake += gap > 30_000 ? TICK : gap;     // a gap this long is the computer asleep, not the command working
      if (awake < limit) return;
      clearInterval(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      killAll();
      reject(new PyError(`python ${command} timed out after ${Math.round(limit / 1000)}s`));
    }, TICK);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    let logStopped = false;
    child.stderr.on("data", (d: Buffer) => {
      if (logStopped) return;
      buf += d.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) {
        const s = l.trim();
        if (!s) continue;
        errTail = (errTail + "\n" + s).slice(-2000);
        // This runs inside a stream event, where a throw would be an uncaught exception. An agent's log throws Stopped
        // once its run is stopped: end the command as a stop would. Any other error from a log callback is ignored.
        try {
          opts.onLog?.(s);
        } catch (e) {
          if (!(e instanceof Stopped)) continue;
          logStopped = true;
          clearInterval(timer);
          opts.signal?.removeEventListener("abort", onAbort);
          killAll();
          return reject(new Stopped());
        }
      }
    });
    child.on("error", (e) => {
      clearInterval(timer);
      reject(new PyError(`couldn't start python (${pythonBin()}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearInterval(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (opts.signal?.aborted) return reject(new Stopped());
      const text = Buffer.concat(out).toString("utf8").trim();
      let j: { ok?: boolean; data?: T; error?: string } | null = null;
      try {
        j = JSON.parse(text);
      } catch {
        const i = text.lastIndexOf('\n{"ok"');
        if (i >= 0) {
          try {
            j = JSON.parse(text.slice(i + 1));
          } catch {}
        }
      }
      if (j?.ok) return resolve(j.data as T);
      reject(new PyError(j?.error ?? `python ${command} exited ${code}: ${errTail.split("\n").slice(-3).join(" | ") || "no output"}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input ?? {}));
  });
}
