import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { controlBuild } from "@/server/agents/pipeline";

/** Stop the running workflow, resume a stopped one, or cancel the whole run. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), action: z.enum(["stop", "resume", "cancel", "override"]) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  return controlBuild(auth.tenantId, c.id, input.action, auth.name || auth.email);
}, { min: "analyst" });
