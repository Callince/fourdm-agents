import { z } from "zod";
import { body, tenantRoute, unprocessable } from "@/server/http";
import { ConnectError } from "@/server/connect/google";
import { TASKS, type TaskKey } from "@/server/llm";
import { modelRoutes, setModelRoute } from "@/server/settings";

export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ task: z.enum(Object.keys(TASKS) as [TaskKey, ...TaskKey[]]), provider: z.enum(["openrouter", "anthropic"]).optional(), model: z.string().trim().max(120).optional(), reset: z.boolean().optional() }));
  try {
    await setModelRoute(auth.tenantId, input.task, input.reset || !input.provider || !input.model ? null : { provider: input.provider, model: input.model });
  } catch (e) {
    // A first-party task cannot be routed to OpenRouter: said plainly, nothing is saved.
    if (e instanceof ConnectError) throw unprocessable(e.message, e.hint);
    throw e;
  }
  return { routes: await modelRoutes(auth.tenantId) };
}, { min: "admin" });
