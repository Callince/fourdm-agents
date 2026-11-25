import { tenantRoute } from "@/server/http";
import { getAnalysis } from "@/server/calendar/engine";
import { buildPlaybook, overviewFrom } from "@/server/calendar/playbook";

/** Tiny payload for an Overview card: next purchase occasion per top region with the recommended campaign start. */
export const GET = tenantRoute(async ({ auth }) => {
  const { analysis, events } = await getAnalysis(auth.tenantId);
  return overviewFrom(buildPlaybook(analysis, events, 120), analysis);
});
