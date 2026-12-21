import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../db";

/**
 * Code Fixer state lives in plain files under data/fixer — not in the database — because it must be
 * readable while the app is being rebuilt and restarted, and by the detached deploy script.
 *   errors.json            the error inbox
 *   settings.json          model, effort, budget, how the agent signs in
 *   sessions/<id>.json     one piece of work (a fix, a feature, a question)
 *   sessions/<id>.ndjson   everything the agent said and did, one event per line
 *   sessions/<id>.deploy.json / .deploy.log   written by scripts/fixer-deploy.sh
 */
export const ROOT = process.cwd();
export const DIR = path.join(DATA_DIR, "fixer");
const SESS = path.join(DIR, "sessions");
const ensure = () => fs.mkdirSync(SESS, { recursive: true });

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
function writeJson(file: string, v: unknown) {
  ensure();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1));
  fs.renameSync(tmp, file);
}

// ── settings ──
export type FixerSettings = {
  /** Model the developer agent runs on. */
  model: string;
  effort: "medium" | "high" | "xhigh" | "max";
  /** Most one piece of work may spend before it stops and asks. */
  budgetUsd: number;
  /** api_key: the app's stored Anthropic key. claude_login: the Claude Code login on this computer. */
  auth: "api_key" | "claude_login";
  /** Show the pop-up when a new error is caught. */
  popups: boolean;
};
export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — strongest, for fixes and features" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — faster and cheaper" },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2 — most capable, most expensive" },
];
const DEFAULTS: FixerSettings = { model: "claude-opus-5-5", effort: "high", budgetUsd: 8, auth: "api_key", popups: true };
export const getSettings = (): FixerSettings => ({ ...DEFAULTS, ...readJson<Partial<FixerSettings>>(path.join(DIR, "settings.json"), {}) });
export function saveSettings(p: Partial<FixerSettings>): FixerSettings {
  const cur = getSettings();
  const next: FixerSettings = {
    model: MODELS.some((m) => m.id === p.model) ? p.model! : cur.model,
    effort: (["medium", "high", "xhigh", "max"] as const).includes(p.effort as never) ? p.effort! : cur.effort,
    budgetUsd: typeof p.budgetUsd === "number" && p.budgetUsd >= 0.5 && p.budgetUsd <= 100 ? Math.round(p.budgetUsd * 100) / 100 : cur.budgetUsd,
    auth: p.auth === "claude_login" || p.auth === "api_key" ? p.auth : cur.auth,
    popups: typeof p.popups === "boolean" ? p.popups : cur.popups,
  };
  writeJson(path.join(DIR, "settings.json"), next);
  return next;
}

// ── errors ──
export type ErrorKind = "code" | "credit" | "key" | "network";
export type FixError = {
  id: string; fingerprint: string; kind: ErrorKind;
  /** server | browser | agent | model | data */
  source: string;
  /** The route, page or step it happened in. */
  where: string;
  message: string; stack: string | null;
  count: number; firstAt: string; lastAt: string;
  status: "new" | "seen" | "fixing" | "fixed" | "ignored";
  sessionId: string | null;
};
const ERR_FILE = () => path.join(DIR, "errors.json");
export const listErrors = (): FixError[] => readJson<FixError[]>(ERR_FILE(), []);
const saveErrors = (list: FixError[]) => writeJson(ERR_FILE(), list.slice(0, 200));

export function classify(message: string): ErrorKind {
  if (/no credit|insufficient (credit|balance|funds)|out of credit|payment required|\b402\b|quota|exceeded your current|credit balance is too low|billing/i.test(message)) return "credit";
  if (/rejected the api key|invalid (api )?key|api key (is )?(invalid|missing)|unauthori[sz]ed|\b401\b|no (anthropic|openrouter|apify|windsor)[^.]* key/i.test(message)) return "key";
  if (/couldn't reach|could not reach|ECONN|ENOTFOUND|EAI_AGAIN|timed out|did not answer|closed the connection|network/i.test(message)) return "network";
  return "code";
}

export const scrub = (s: string) => s.replace(/sk-[A-Za-z0-9_-]{12,}/g, "sk-•••").replace(/(api[_-]?key|token|secret|password)=([^&\s"']+)/gi, "$1=•••");

/** Add to the inbox (or count a repeat). Never throws — an error recorder must not cause errors. */
export function recordError(e: { source: string; where: string; message: string; stack?: string | null }): FixError | null {
  try {
    const message = scrub(String(e.message ?? "").trim()).slice(0, 1500);
    if (!message) return null;
    const stack = e.stack ? scrub(String(e.stack)).split("\n").slice(0, 30).join("\n").slice(0, 5000) : null;
    const frame = stack?.split("\n").find((l) => /\bat\b|File "/.test(l) && !/node_modules|node:internal/.test(l))?.trim() ?? "";
    const fingerprint = crypto.createHash("sha1").update(`${e.source}|${message.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<id>").replace(/\d+/g, "#")}|${frame.replace(/:\d+:\d+/g, "")}`).digest("hex").slice(0, 16);
    const list = listErrors();
    const now = new Date().toISOString();
    const hit = list.find((x) => x.fingerprint === fingerprint);
    if (hit) {
      hit.count++;
      hit.lastAt = now;
      hit.where = e.where || hit.where;
      // It happened again after being marked fixed: that fix did not hold.
      if (hit.status === "fixed" && Date.now() - +new Date(hit.firstAt) > 0) hit.status = "new";
      saveErrors([hit, ...list.filter((x) => x !== hit)]);
      return hit;
    }
    const row: FixError = { id: crypto.randomUUID(), fingerprint, kind: classify(message), source: e.source, where: String(e.where ?? "").slice(0, 200), message, stack, count: 1, firstAt: now, lastAt: now, status: "new", sessionId: null };
    saveErrors([row, ...list]);
    return row;
  } catch {
    return null;
  }
}
export function patchError(id: string, p: Partial<Pick<FixError, "status" | "sessionId">>): FixError | null {
  const list = listErrors();
  const hit = list.find((x) => x.id === id);
  if (!hit) return null;
  Object.assign(hit, p);
  saveErrors(list);
  return hit;
}
export function clearErrors(status: FixError["status"][] = ["fixed", "ignored"]) {
  saveErrors(listErrors().filter((x) => !status.includes(x.status)));
}

// ── sessions ──
export type SessionStatus =
  | "diagnosing" | "diagnosed"      // read-only look; a diagnosis is ready
  | "working" | "review"            // the agent is changing code; changes are waiting for a decision
  | "deploying" | "live"            // checks + build + restart; running in the app
  | "failed" | "stopped" | "discarded" | "rolled_back" | "answered";
export type Changed = { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number };
export type Session = {
  id: string; title: string;
  kind: "error" | "feature" | "debug" | "question";
  request: string; errorId: string | null;
  status: SessionStatus;
  /** Claude Code's own session id — follow-ups resume it, so the agent keeps what it learnt. */
  claudeSessionId: string | null;
  /** Commit taken before the agent touched anything; "discard" and automatic roll-back return to it. */
  snapshot: string | null;
  /** Commit of the change once it is live. */
  commit: string | null;
  changed: Changed[];
  /** The agent's last full answer (diagnosis, or summary of the change). */
  summary: string;
  note: string | null;
  costUsd: number; turns: number; model: string;
  by: string; createdAt: string; updatedAt: string;
};
const file = (id: string, ext = "json") => path.join(SESS, `${id}.${ext}`);
const validId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

export function createSession(p: Pick<Session, "title" | "kind" | "request" | "errorId" | "by" | "model"> & { status: SessionStatus }): Session {
  const now = new Date().toISOString();
  const s: Session = { id: crypto.randomUUID(), claudeSessionId: null, snapshot: null, commit: null, changed: [], summary: "", note: null, costUsd: 0, turns: 0, createdAt: now, updatedAt: now, ...p };
  writeJson(file(s.id), s);
  return s;
}
export const getSession = (id: string): Session | null => (validId(id) ? readJson<Session | null>(file(id), null) : null);
export function patchSession(id: string, p: Partial<Session>): Session | null {
  const s = getSession(id);
  if (!s) return null;
  const next = { ...s, ...p, updatedAt: new Date().toISOString() };
  writeJson(file(id), next);
  return next;
}
export function listSessions(limit = 60): Session[] {
  ensure();
  return fs.readdirSync(SESS).filter((f) => f.endsWith(".json") && !f.includes(".deploy")).map((f) => readJson<Session | null>(path.join(SESS, f), null)).filter((s): s is Session => !!s)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

// ── events ──
export type FixEvent = {
  t: string;
  /** say: the agent speaking · tool: something it did · result: what came back (errors only kept in full)
   *  user: what the person asked · note: the app's own step messages · error: something went wrong */
  kind: "say" | "tool" | "result" | "user" | "note" | "error";
  text: string;
  /** For tools: Read / Edit / Write / Bash / Grep / Glob. */
  tool?: string;
  /** For tools that touch one file. */
  file?: string;
  ok?: boolean;
};
export function addEvent(id: string, e: Omit<FixEvent, "t">) {
  if (!validId(id)) return;
  ensure();
  fs.appendFileSync(file(id, "ndjson"), JSON.stringify({ t: new Date().toISOString(), ...e, text: scrub(e.text).slice(0, 12000) }) + "\n");
}
export function readEvents(id: string, from = 0): { events: FixEvent[]; next: number } {
  if (!validId(id)) return { events: [], next: 0 };
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(file(id, "ndjson"), "utf8").split("\n").filter(Boolean);
  } catch {}
  const events = lines.slice(from).map((l) => { try { return JSON.parse(l) as FixEvent; } catch { return null; } }).filter((e): e is FixEvent => !!e);
  return { events, next: lines.length };
}

// ── deploy status (written by scripts/fixer-deploy.sh) ──
export type DeployState = { state: "running" | "live" | "failed" | "rolled_back"; step: string; steps: { name: string; ok: boolean | null; at: string; detail?: string }[]; error: string | null; startedAt: string; finishedAt: string | null };
export const deployFile = (id: string) => file(id, "deploy.json");
export const deployLog = (id: string) => file(id, "deploy.log");
export const getDeploy = (id: string): DeployState | null => (validId(id) ? readJson<DeployState | null>(deployFile(id), null) : null);
export function deployLogTail(id: string, chars = 6000): string {
  try {
    const t = fs.readFileSync(deployLog(id), "utf8");
    return scrub(t.slice(-chars));
  } catch {
    return "";
  }
}
