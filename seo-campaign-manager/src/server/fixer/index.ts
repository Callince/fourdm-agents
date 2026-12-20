import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import type { Auth } from "../auth";
import { ApiError, bad, conflict, forbidden, notFound } from "../http";
import { APP } from "./app";
import { claudeBin, claudeVersion, firstPrompt, reapInterrupted, running, runTurn, stopTurn, type Mode } from "./claude";
import { changedSince, diffSince, hasCommit, head, resetTo, revertCommit, snapshot } from "./git";
import {
  addEvent, createSession, deployFile, deployLog, deployLogTail, DIR, getDeploy, getSession, getSettings, listErrors, listSessions, patchError, patchSession, readEvents, ROOT,
  type Session,
} from "./store";

/**
 * Code Fixer — the application's own developer. See claude.ts (the agent), git.ts (restore points),
 * scripts/fixer-deploy.mjs (build, restart, roll back) and store.ts (the files it keeps).
 *
 * It can rewrite this application, so it is open only to the workspace's agency admins, and only when
 * the app is being used on the computer it runs on (localhost). A copy deployed to a server refuses,
 * unless FIXER_ALLOW_REMOTE=1 is set there on purpose. There the app has no login of its own (everyone the
 * Apps Dashboard lets through is signed in as the agency admin), so the dashboard decides: only its admins,
 * marked by the x-forwarded-admin header its gateway sets on every request (overwriting any the browser sent).
 */
export function guard(auth: Auth, req: NextRequest) {
  if (process.env.FIXER === "off") throw forbidden("The Code Fixer is switched off on this installation");
  if (auth.role !== "agency_admin") throw forbidden("Only a workspace admin can use the Code Fixer");
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  if (!local && process.env.FIXER_ALLOW_REMOTE !== "1") throw forbidden("The Code Fixer only works on the computer the application runs on (open it at localhost)");
  if (!local && req.headers.get("x-forwarded-admin") !== "1") throw forbidden("Only an Apps Dashboard admin can use the Code Fixer");
  reapInterrupted();
}

/** Bring a session up to date with what the detached deploy script has written. */
export function reconcile(s: Session): Session {
  if (s.status !== "deploying") return s;
  const d = getDeploy(s.id);
  if (!d) return s;
  if (d.state === "live") {
    const undo = s.note === "undo";
    addEvent(s.id, { kind: "note", text: undo ? "The change has been undone and the application restarted." : "The change is live: built, restarted and healthy." });
    if (s.errorId) patchError(s.errorId, { status: undo ? "seen" : "fixed" });
    return patchSession(s.id, { status: undo ? "rolled_back" : "live", commit: (d as { commit?: string }).commit ?? s.commit, note: undo ? "Undone at your request." : null })!;
  }
  if (d.state === "failed") {
    addEvent(s.id, { kind: "error", text: d.error ?? "Going live failed." });
    return patchSession(s.id, { status: "review", note: d.error ?? "Going live failed. The application is running as before; the changes are still here." })!;
  }
  if (d.state === "rolled_back") {
    addEvent(s.id, { kind: "error", text: d.error ?? "Rolled back." });
    if (s.errorId) patchError(s.errorId, { status: "seen" });
    return patchSession(s.id, { status: "rolled_back", changed: [], note: d.error })!;
  }
  // The script died without finishing (computer restarted mid-deploy).
  if (Date.now() - +new Date(d.startedAt) > 30 * 60e3) return patchSession(s.id, { status: "review", note: "Going live was interrupted. Check the application, then try again." })!;
  return s;
}

const busy = () => listSessions(200).map(reconcile).find((s) => s.status === "working" || s.status === "review" || s.status === "deploying");

export async function overview(tenantId: string | null) {
  void tenantId;
  const sessions = listSessions(60).map(reconcile);
  const bin = claudeBin();
  return {
    app: { name: APP.name },
    agent: { installed: !!bin, version: await claudeVersion(), running: running()?.id ?? null },
    settings: getSettings(),
    errors: listErrors(),
    sessions: sessions.map((s) => ({ id: s.id, title: s.title, kind: s.kind, status: s.status, changed: s.changed.length, costUsd: s.costUsd, createdAt: s.createdAt, updatedAt: s.updatedAt, by: s.by })),
    open: busy()?.id ?? null,
  };
}

export function sessionView(id: string, from: number) {
  const raw = getSession(id);
  if (!raw) throw notFound("That piece of work");
  const s = reconcile(raw);
  const ev = readEvents(id, from);
  const d = getDeploy(id);
  return { session: s, events: ev.events, next: ev.next, running: running()?.id === id, deploy: d && (s.status === "deploying" || d.state !== "live" || true) ? { ...d, log: d.state === "failed" || d.state === "rolled_back" ? deployLogTail(id, 3000) : "" } : null };
}

const titleOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 90) || "Untitled";

/** Start a new piece of work. `mode` look = diagnose / answer only; work = go straight to changing code. */
export async function start(auth: Auth, p: { kind: Session["kind"]; request: string; errorId?: string | null; mode: Mode }) {
  const err = p.errorId ? listErrors().find((e) => e.id === p.errorId) ?? null : null;
  if (p.errorId && !err) throw notFound("That error");
  if (!err && !p.request.trim()) throw bad("Say what you want done");
  if (p.mode === "work") {
    const b = busy();
    if (b) throw conflict(`“${b.title}” has changes that are not live yet`, "Put them live or discard them first, so two sets of changes never mix.");
  }
  const s = createSession({ title: titleOf(err ? `Fix: ${err.message}` : p.request), kind: err ? "error" : p.kind, request: p.request.trim().slice(0, 8000), errorId: err?.id ?? null, by: auth.name || auth.email, model: getSettings().model, status: p.mode === "work" ? "working" : "diagnosing" });
  addEvent(s.id, { kind: "user", text: err ? `Look into this error: ${err.message}${p.request.trim() ? `\n\n${p.request.trim()}` : ""}` : p.request.trim() });
  try {
    await runTurn(s.id, p.mode, firstPrompt(s, err), auth.tenantId);
  } catch (e) {
    patchSession(s.id, { status: "failed", note: (e as Error).message });
    addEvent(s.id, { kind: "error", text: (e as Error).message });
  }
  return getSession(s.id)!;
}

/** A follow-up in the same conversation: the agent keeps everything it has already learnt. */
export async function message(auth: Auth, id: string, text: string, mode: Mode) {
  const s0 = getSession(id);
  if (!s0) throw notFound("That piece of work");
  const s = reconcile(s0);
  if (s.status === "deploying") throw conflict("It is going live right now — wait for that to finish");
  if (!text.trim()) throw bad("Write a message first");
  if (mode === "work") {
    const b = busy();
    if (b && b.id !== id) throw conflict(`“${b.title}” has changes that are not live yet`, "Put them live or discard them first.");
    // Work that already went live starts a fresh restore point for its next change.
    if (s.status === "live" || s.status === "rolled_back" || s.status === "discarded") patchSession(id, { snapshot: null, commit: null, changed: [] });
  }
  addEvent(id, { kind: "user", text: text.trim() });
  try {
    await runTurn(id, mode, text.trim().slice(0, 8000), auth.tenantId);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw conflict((e as Error).message);
  }
  return getSession(id)!;
}

export function stop(id: string) {
  if (!stopTurn(id)) throw conflict("Nothing is running for this piece of work");
  return { ok: true };
}

/** Throw the un-deployed changes away: the code returns to the restore point exactly. */
export async function discard(id: string) {
  const s = getSession(id);
  if (!s) throw notFound("That piece of work");
  if (running()?.id === id) throw conflict("Stop the developer agent first");
  if (reconcile(s).status === "deploying") throw conflict("It is going live right now");
  if (!s.snapshot) throw conflict("There is nothing to discard");
  // A redeploy rebuilds the folder: the restore point and the changes made on top of it are both gone already.
  const kept = await hasCommit(s.snapshot);
  if (kept) await resetTo(s.snapshot);
  addEvent(id, { kind: "note", text: kept ? "The changes were discarded. The code is back to the restore point." : "Discarded. The application was rebuilt since, so these changes were already gone." });
  if (s.errorId) patchError(s.errorId, { status: "seen" });
  return patchSession(id, { status: "discarded", changed: [], note: null })!;
}

function launchDeploy(s: Session, snap: string, messageText: string) {
  for (const f of [deployFile(s.id), deployLog(s.id)]) fs.rmSync(f, { force: true });
  const child = spawn(process.execPath, [path.join(ROOT, "scripts/fixer-deploy.mjs"), s.id, APP.label, String(APP.port), APP.health, snap, path.join(DIR, "sessions"), messageText], {
    cwd: ROOT, detached: true, stdio: "ignore", env: { ...process.env, ANTHROPIC_API_KEY: "" },
  });
  child.unref();
}

/** Approve: type-check, build, restart, health-check — and roll back by itself if the app does not come up. */
export async function deploy(id: string) {
  const s0 = getSession(id);
  if (!s0) throw notFound("That piece of work");
  const s = reconcile(s0);
  if (running()) throw conflict("Wait for the developer agent to finish first");
  if (s.status !== "review" || !s.snapshot) throw conflict("There are no changes waiting to go live");
  if (!(await hasCommit(s.snapshot))) throw conflict("These changes are no longer on this computer", "The application was rebuilt since they were made.");
  const changed = await changedSince(s.snapshot);
  if (!changed.length) throw conflict("There are no changes to put live");
  patchSession(id, { status: "deploying", changed, note: null });
  addEvent(id, { kind: "note", text: "Going live: type check, build, restart, health check. The application will be unavailable for a few seconds during the restart." });
  launchDeploy(s, s.snapshot, `Code Fixer: ${s.title}`);
  return getSession(id)!;
}

/** Undo a change that is live: the files it touched go back, then the same build-restart-check runs. */
export async function undo(id: string) {
  const s = getSession(id);
  if (!s) throw notFound("That piece of work");
  if (s.status !== "live" || !s.commit || !s.snapshot) throw conflict("Only a change that is live can be undone");
  if (running() || busy()) throw conflict("Finish or discard the changes in progress first");
  if (!(await hasCommit(s.commit)) || !(await hasCommit(s.snapshot))) throw conflict("These changes are no longer on this computer", "The application was rebuilt since they were made.");
  const before = await snapshot(`Before undoing: ${s.title}`);
  await revertCommit(s.commit, s.snapshot);
  if (!(await changedSince(before)).length) throw conflict("Those files have not changed since — there is nothing to undo");
  patchSession(id, { status: "deploying", note: "undo" });
  addEvent(id, { kind: "note", text: "Undoing: the files this change touched are back as they were. Building and restarting…" });
  launchDeploy(s, before, `Code Fixer: undo — ${s.title}`);
  return getSession(id)!;
}

export async function diff(id: string, file?: string) {
  const s = getSession(id);
  if (!s?.snapshot) throw notFound("Changes");
  const live = s.status === "live" && s.commit;
  if (!(await hasCommit(live ? s.commit! : s.snapshot))) throw conflict("These changes are no longer on this computer", "The application was rebuilt since they were made.");
  return { diff: await diffSince(s.snapshot, file, live ? s.commit! : undefined), file: file ?? null, against: live ? "as it went live" : "current files", head: await head().catch(() => null) };
}
