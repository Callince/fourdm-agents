import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The Python bridge. Every heavy calculation, crawl and model lives in ./python/pcm and is
 * reached as:   <python> -m pcm <command>   with one JSON object on stdin.
 *
 *  stdout — exactly one JSON document: {"ok": true, "data": …} or {"ok": false, "error": "…"}
 *  stderr — free-form progress lines; each is forwarded to onLog (shown in the builder's work log)
 *
 * Python is the project's own venv (./.venv) — never the system interpreter.
 */

export const PY_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), "python");
export function pythonBin() {
  if (process.env.PCM_PYTHON) return process.env.PCM_PYTHON;
  const venv = path.join(/*turbopackIgnore: true*/ process.cwd(), ".venv", "bin", "python");
  return fs.existsSync(venv) ? venv : "python3";
}

export class PyError extends Error {}

export function runPy<T = unknown>(command: string, input: unknown, opts: { timeoutMs?: number; onLog?: (line: string) => void } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    // PCM_DEADLINE: when this process will be killed (epoch seconds). Long paid calls (Apify) fit inside it and hand
    // back what they collected, instead of being killed with everything they had read.
    const deadline = Math.floor((Date.now() + (opts.timeoutMs ?? 300_000)) / 1000);
    const child = spawn(pythonBin(), ["-m", "pcm", command], {
      cwd: PY_DIR,
      // PYTHONUTF8: on Windows Python reads piped stdin as cp1252, so ₹, —, ” arrive garbled (and lxml then refuses them).
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONWARNINGS: "ignore", PYTHONUTF8: "1", PCM_DEADLINE: String(deadline) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let errTail = "";
    let buf = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new PyError(`python ${command} timed out after ${Math.round((opts.timeoutMs ?? 300_000) / 1000)}s`));
    }, opts.timeoutMs ?? 300_000);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) {
        const s = l.trim();
        if (!s) continue;
        errTail = (errTail + "\n" + s).slice(-2000);
        opts.onLog?.(s);
      }
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new PyError(`couldn't start python (${pythonBin()}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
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
