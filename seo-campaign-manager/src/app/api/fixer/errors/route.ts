import { z } from "zod";
import { authed, body, notFound } from "@/server/http";
import { guard } from "@/server/fixer";
import { clearErrors, getSettings, listErrors, patchError, recordError } from "@/server/fixer/store";

/** The inbox, for the pop-up: only what an admin on this computer may see; anyone else gets an empty list. */
export const GET = authed(async ({ auth, req }) => {
  try {
    guard(auth, req);
  } catch {
    return { enabled: false, popups: false, errors: [] };
  }
  return { enabled: true, popups: getSettings().popups, errors: listErrors().filter((e) => e.status === "new").slice(0, 20) };
});

/** A browser-side error (error boundary, window.onerror, a failed request). Any signed-in user's browser may report. */
const Report = z.object({ where: z.string().max(300), message: z.string().min(1).max(2000), stack: z.string().max(8000).nullish(), source: z.enum(["browser", "request"]).default("browser") });
export const POST = authed(async ({ req }) => {
  const r = await body(req, Report);
  const e = recordError({ source: r.source, where: r.where, message: r.message, stack: r.stack ?? null });
  return { id: e?.id ?? null };
});

const Patch = z.object({ id: z.string(), status: z.enum(["seen", "ignored", "new", "fixed"]) });
export const PATCH = authed(async ({ auth, req }) => {
  guard(auth, req);
  const p = await body(req, Patch);
  const e = patchError(p.id, { status: p.status });
  if (!e) throw notFound("That error");
  return { error: e };
});

/** Clear everything already dealt with (fixed and ignored). */
export const DELETE = authed(async ({ auth, req }) => {
  guard(auth, req);
  clearErrors();
  return { ok: true };
});
