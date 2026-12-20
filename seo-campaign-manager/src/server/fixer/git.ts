import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, type Changed } from "./store";

/**
 * A local git repository is the Code Fixer's safety net: a commit is taken before the agent touches
 * anything, so "discard" and the automatic roll-back are exact, and every change that went live can be
 * undone later. Nothing is ever pushed anywhere. data/, node_modules/, the build and the Python
 * environment are ignored, so git can never touch the database, uploads or keys.
 */
const IGNORE = ["/data", "/node_modules", "/.next/", "/.next-prev/", "/.venv", "__pycache__/", "*.pyc", "*.tsbuildinfo", ".env*", ".DS_Store", "/samples"];

function git(args: string[], opts: { ok?: number[]; max?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd: ROOT, maxBuffer: opts.max ?? 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } }, (err, stdout, stderr) => {
      const code = (err as { code?: number } | null)?.code ?? 0;
      if (err && !(opts.ok ?? []).includes(code)) return reject(new Error(`git ${args[0]}: ${(stderr || err.message).trim().slice(0, 400)}`));
      resolve(stdout);
    });
  });
}

let ready: Promise<void> | null = null;
/** Make sure the app folder is a repository with the ignore rules in place and at least one commit. */
export function ensureRepo(): Promise<void> {
  return (ready ??= (async () => {
    const gi = path.join(ROOT, ".gitignore");
    const have = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
    const lines = have.split("\n").map((l) => l.trim());
    const missing = IGNORE.filter((p) => !lines.includes(p) && !lines.includes(p.replace(/\/$/, "")));
    if (missing.length) fs.writeFileSync(gi, `${have.replace(/\n*$/, "\n")}\n# Code Fixer: never track data, builds or environments\n${missing.join("\n")}\n`);
    if (!fs.existsSync(path.join(ROOT, ".git"))) await git(["init", "-q", "-b", "main"]);
    await git(["config", "user.name", "Code Fixer"]);
    await git(["config", "user.email", "code-fixer@localhost"]);
    await git(["config", "commit.gpgsign", "false"]);
    const head = await git(["rev-parse", "--verify", "-q", "HEAD"], { ok: [1] });
    if (!head.trim()) {
      await git(["add", "-A"]);
      await git(["commit", "-q", "-m", "Baseline before the Code Fixer's first change", "--allow-empty"]);
    }
  })().catch((e) => {
    ready = null;
    throw e;
  }));
}

/** Whether a restore point is still in the repository: a rebuilt container starts with a new one. False only when the
 *  repository answers and the commit is missing; when git itself fails this rejects, so nothing is taken as gone. */
export const hasCommit = (id: string) => git(["cat-file", "-e", `${id}^{commit}`]).then(() => true, () => git(["rev-parse", "--git-dir"]).then(() => false));

/** Commit whatever is in the folder now (including edits made outside the fixer) and return its id. */
export async function snapshot(message: string): Promise<string> {
  await ensureRepo();
  await git(["add", "-A"]);
  await git(["commit", "-q", "--allow-empty", "-m", message.slice(0, 200)]);
  return (await git(["rev-parse", "HEAD"])).trim();
}
export const head = async () => (await git(["rev-parse", "HEAD"])).trim();

/** Files that differ from `base` right now, with line counts. */
export async function changedSince(base: string): Promise<Changed[]> {
  await git(["add", "-A"]);
  const [names, nums] = await Promise.all([git(["diff", "--cached", "--name-status", "--no-renames", base]), git(["diff", "--cached", "--numstat", "--no-renames", base])]);
  const counts = new Map(nums.split("\n").filter(Boolean).map((l) => { const [a, r, ...p] = l.split("\t"); return [p.join("\t"), { added: Number(a) || 0, removed: Number(r) || 0 }] as const; }));
  return names.split("\n").filter(Boolean).map((l) => {
    const [st, ...p] = l.split("\t");
    const file = p.join("\t");
    return { path: file, status: st.startsWith("A") ? "added" : st.startsWith("D") ? "deleted" : "modified", ...(counts.get(file) ?? { added: 0, removed: 0 }) } as Changed;
  });
}

/** Unified diff of one file (or everything) against `base`, capped for display. */
export async function diffSince(base: string, file?: string, to?: string): Promise<string> {
  if (!to) await git(["add", "-A"]);
  const args = to ? ["diff", "--no-renames", base, to] : ["diff", "--cached", "--no-renames", base];
  if (file) {
    if (file.includes("..") || path.isAbsolute(file)) throw new Error("Not a file of this app");
    args.push("--", file);
  }
  const d = await git(args, { max: 64 * 1024 * 1024 });
  return d.length > 400_000 ? `${d.slice(0, 400_000)}\n… diff cut at 400,000 characters` : d;
}

/** Throw away everything since `base`: tracked files go back, files created since are removed. Ignored paths are never touched. */
export async function resetTo(base: string): Promise<void> {
  await git(["reset", "-q", "--hard", base]);
  await git(["clean", "-fdq"]);
}

/** Record the change that just went live. */
export async function commitChange(message: string): Promise<string> {
  await git(["add", "-A"]);
  await git(["commit", "-q", "--allow-empty", "-m", message.slice(0, 200)]);
  return head();
}

/** Put the files back the way they were before `commit` (as a new change on top, so history is kept). */
export async function revertCommit(commit: string, base: string): Promise<void> {
  await git(["add", "-A"]);
  // Restore exactly the paths that commit touched to their state at `base`.
  const files = (await git(["diff", "--name-only", "--no-renames", base, commit])).split("\n").filter(Boolean);
  for (const f of files) {
    const existed = !!(await git(["ls-tree", "--name-only", base, "--", f])).trim();
    if (existed) await git(["checkout", base, "--", f]);
    else await git(["rm", "-q", "-f", "--ignore-unmatch", "--", f]);
  }
}
