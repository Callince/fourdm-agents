import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { ANTHROPIC_MODELS, keyStatus, modelRoutes } from "@/server/settings";

export const GET = tenantRoute(async ({ auth }) => {
  const [keys, routes, usage] = await Promise.all([
    keyStatus(auth.tenantId), modelRoutes(auth.tenantId),
    tx([auth.tenantId], (q) => q.q(`select task, provider, model, count(*)::int calls, sum(tokens_in)::int tokens_in, sum(tokens_out)::int tokens_out, sum(cost_usd)::float cost_usd, max(at) last_at
                                      from llm_usage where tenant_id = $1 and at > now() - interval '30 days' group by 1,2,3 order by sum(cost_usd) desc nulls last`, [auth.tenantId])),
  ]);
  return { keys, routes, usage, anthropicModels: ANTHROPIC_MODELS, off: process.env.SB_LLM === "off", tools_off: process.env.SB_PROVIDERS === "off" };
}, { workspace: true });
