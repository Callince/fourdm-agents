import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { TASKS, type TaskKey } from "@/server/llm";
import { modelRoutes, setModelRoute } from "@/server/settings";

export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ task: z.enum(Object.keys(TASKS) as [TaskKey, ...TaskKey[]]), provider: z.enum(["openrouter", "anthropic"]).optional(), model: z.string().trim().max(120).optional(), reset: z.boolean().optional() }));
  await setModelRoute(auth.tenantId, input.task, input.reset || !input.provider || !input.model ? null : { provider: input.provider, model: input.model });
  return { routes: await modelRoutes(auth.tenantId) };
}, { min: "admin", workspace: true });
