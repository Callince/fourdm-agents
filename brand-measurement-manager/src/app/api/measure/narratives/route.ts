import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { narrativeBoard } from "@/server/measure/narratives";
import { classifyJob } from "@/server/measure/narratives/classify";

export const maxDuration = 300;

/** The narratives board: themes, the theme × platform matrix with verdicts, hooks / offers / tones, every classified ad. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const [board, job] = await Promise.all([narrativeBoard(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" }), classifyJob(s)]);
  return { ...board, job, campaign: { id: s.campaign.id, name: s.campaign.name, is_demo: s.campaign.is_demo }, can_edit: auth.tenantRole === "admin" || auth.tenantRole === "analyst" };
});
