import { z } from "zod";
import { authed, body } from "@/server/http";
import { guard, start } from "@/server/fixer";

export const maxDuration = 60;

/** Start a piece of work: diagnose an error, answer a question about the code, or make a change. */
const Start = z.object({
  kind: z.enum(["error", "feature", "debug", "question"]).default("feature"),
  request: z.string().max(8000).default(""),
  errorId: z.string().nullish(),
  /** look = read-only (diagnose / answer); work = change code. */
  mode: z.enum(["look", "work"]).default("look"),
});
export const POST = authed(async ({ auth, req }) => {
  guard(auth, req);
  const p = await body(req, Start);
  return { session: await start(auth, { kind: p.kind, request: p.request, errorId: p.errorId ?? null, mode: p.mode }) };
});
