import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { controlAgent, controlBuild } from "@/server/agents/pipeline";
import { AGENT_ORDER, type AgentKey } from "@/server/agents/types";

/** Stop, resume or cancel the whole run — or, with `agent`, one agent of it. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), action: z.enum(["stop", "resume", "cancel"]), agent: z.string().optional() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (input.agent) {
    if (!AGENT_ORDER.includes(input.agent as AgentKey)) return Response.json({ error: { message: "Unknown agent" } }, { status: 400 });
    return controlAgent(auth.tenantId, c.id, input.agent as AgentKey, input.action);
  }
  return controlBuild(auth.tenantId, c.id, input.action);
}, { min: "analyst" });
