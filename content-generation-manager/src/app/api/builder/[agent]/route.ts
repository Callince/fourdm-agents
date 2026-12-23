import { notFound, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_ORDER, type AgentKey } from "@/server/agents/types";

export const GET = tenantRoute<{ agent: string }>(async ({ auth, req, params }) => {
  if (!AGENT_ORDER.includes(params.agent as AgentKey)) throw notFound("Agent");
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const r = await tx([auth.tenantId], (q) => q.one(`select agent, status, output, markdown, mode, model, provider, finished_at, error, log from agent_runs where campaign_id = $1 and agent = $2`, [c.id, params.agent]));
  return r ?? { agent: params.agent, status: "idle", output: null, markdown: null, log: [] };
});
