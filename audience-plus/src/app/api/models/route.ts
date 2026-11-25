import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { TASKS, ANTHROPIC_MODELS, resolveRoute, providerKey, type TaskKey } from "@/server/llm";
import { audit } from "@/server/audit";

export const GET = tenantRoute(async ({ auth }) => {
  const keys = { openrouter: !!(await providerKey(auth.tenantId, "openrouter")), anthropic: !!(await providerKey(auth.tenantId, "anthropic")) };
  const tasks = await Promise.all(
    (Object.keys(TASKS) as TaskKey[]).map(async (k) => ({ key: k, ...TASKS[k], current: await resolveRoute(auth.tenantId, k) })),
  );
  return { tasks, anthropicModels: ANTHROPIC_MODELS, keys };
});

const Route = z.object({ provider: z.enum(["openrouter", "anthropic"]), model: z.string().trim().min(3).max(120) });

export const PUT = tenantRoute(async ({ req, auth }) => {
  const { tasks } = await body(req, z.object({ tasks: z.record(z.string(), Route) }));
  for (const [k, r] of Object.entries(tasks)) {
    const def = TASKS[k as TaskKey];
    if (!def) throw bad(`Unknown task ${k}`);
    if (def.lockedProvider && r.provider !== def.lockedProvider) throw bad(`${def.label} is locked to the Anthropic path`, "This is the quality floor for causal reasoning — only the model can change.");
    if (r.provider === "anthropic" && !r.model.startsWith("claude-")) throw bad(`“${r.model}” isn't an Anthropic model id`);
  }
  await tx([auth.tenantId], async (q) => {
    await q.q(`update tenants set settings = jsonb_set(settings, '{llm}', coalesce(settings->'llm', '{}'::jsonb) || jsonb_build_object('tasks', $2::jsonb)) where id = $1`, [auth.tenantId, JSON.stringify(tasks)]);
    await audit(q, auth, auth.tenantId, "settings.models", "llm", tasks);
  });
  return { ok: true };
}, { min: "admin" });
