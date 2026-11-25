import { z } from "zod";
import { authed, body, query } from "@/server/http";
import { deploy, discard, guard, message, sessionView, stop, undo } from "@/server/fixer";

export const maxDuration = 60;

/** One piece of work with its events from `from` onwards (the page polls this while the agent works). */
export const GET = authed<{ id: string }>(async ({ auth, req, params }) => {
  guard(auth, req);
  return sessionView(params.id, Math.max(0, Number(query(req).from ?? 0) || 0));
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("message"), text: z.string().min(1).max(8000), mode: z.enum(["look", "work"]).default("work") }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("deploy") }),
  z.object({ action: z.literal("discard") }),
  z.object({ action: z.literal("undo") }),
]);
export const POST = authed<{ id: string }>(async ({ auth, req, params }) => {
  guard(auth, req);
  const a = await body(req, Action);
  if (a.action === "message") return { session: await message(auth, params.id, a.text, a.mode) };
  if (a.action === "stop") return stop(params.id);
  if (a.action === "deploy") return { session: await deploy(params.id) };
  if (a.action === "discard") return { session: await discard(params.id) };
  return { session: await undo(params.id) };
});
