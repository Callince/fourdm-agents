import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, sys, sysOne } from "./db";
import { hashPassword } from "./auth";

/**
 * Password reset without email (this app sends none).
 *
 * Proof of ownership is access to the machine the app runs on: asking for a reset writes a one-time code to a file
 * in the app's data folder that only the account running the app can read. Whoever can open that file can set a new
 * password; nobody else can. The code works once, for 15 minutes, with at most five wrong tries, and only one code is
 * alive at a time. The file also lists the sign-in emails of the workspace, because the usual reason a correct
 * password "doesn't match" is that it is being typed against the wrong email.
 */
export const RESET_FILE = path.join(DATA_DIR, "password-reset.txt");
const TTL_MIN = 15;
const g = globalThis as unknown as { __pamReset?: { hash: string; until: number; tries: number } | null; __pamResetAsked?: number[] };
const sha = (s: string) => crypto.createHash("sha256").update(s).digest();
const clean = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Start a reset: write a fresh code to the file. Returns the file's path. At most six requests in 15 minutes. */
export async function requestReset(): Promise<{ file: string; minutes: number }> {
  const now = Date.now();
  const asked = (g.__pamResetAsked ??= []).filter((t) => t > now - 15 * 60_000);
  if (asked.length >= 6) throw new Error("too_many");
  g.__pamResetAsked = [...asked, now];
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
  const raw = Array.from(crypto.randomBytes(10), (b) => alphabet[b % alphabet.length]).join("");
  const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
  g.__pamReset = { hash: sha(clean(code)).toString("hex"), until: now + TTL_MIN * 60_000, tries: 0 };
  const users = await sys<{ email: string; name: string; role: string }>(`select email, name, role from users order by created_at`).catch(() => []);
  const until = new Date(now + TTL_MIN * 60_000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  const text = [
    "Performance Audit Manager — password reset",
    "",
    `Reset code:  ${code}`,
    `Valid until: ${until} (${TTL_MIN} minutes), for one use.`,
    "",
    "Sign-in emails in this workspace:",
    ...(users.length ? users.map((u) => `  ${u.email}   (${u.name}, ${u.role.replace(/_/g, " ")})`) : ["  (none yet — open the login page to set the workspace up)"]),
    "",
    "Type the code on the login page with the email whose password you want to change.",
    "If you did not ask for this, ignore it: nothing changes unless the code is used.",
    "",
  ].join("\n");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(RESET_FILE, text, { mode: 0o600 });
  fs.chmodSync(RESET_FILE, 0o600);
  console.log(`[auth] a password reset was asked for — the code is in ${RESET_FILE}`);
  return { file: RESET_FILE, minutes: TTL_MIN };
}

export type ResetOutcome = { ok: true; userId: string } | { ok: false; reason: "no_code" | "expired" | "wrong_code" | "locked" | "no_user" };

/** Finish a reset: check the code, set the new password, sign every existing session of that user out. */
export async function confirmReset(email: string, code: string, password: string): Promise<ResetOutcome> {
  const r = g.__pamReset;
  if (!r) return { ok: false, reason: "no_code" };
  if (r.until < Date.now()) { g.__pamReset = null; return { ok: false, reason: "expired" }; }
  if (r.tries >= 5) { g.__pamReset = null; return { ok: false, reason: "locked" }; }
  const got = sha(clean(code)), want = Buffer.from(r.hash, "hex");
  if (!crypto.timingSafeEqual(got, want)) {
    r.tries++;
    if (r.tries < 5) return { ok: false, reason: "wrong_code" };
    g.__pamReset = null; // the fifth wrong try cancels the code
    try { fs.unlinkSync(RESET_FILE); } catch {}
    return { ok: false, reason: "locked" };
  }
  // The code is right. A wrong email does not use it up — the file lists the right ones.
  const u = await sysOne<{ id: string }>(`select id from users where email = $1`, [email]);
  if (!u) return { ok: false, reason: "no_user" };
  await sys(`update users set password_hash = $2 where id = $1`, [u.id, hashPassword(password)]);
  await sys(`delete from sessions where user_id = $1`, [u.id]);
  g.__pamReset = null;
  try { fs.unlinkSync(RESET_FILE); } catch {}
  console.log("[auth] a password was reset with the one-time code; that user's other sessions were signed out");
  return { ok: true, userId: u.id };
}
