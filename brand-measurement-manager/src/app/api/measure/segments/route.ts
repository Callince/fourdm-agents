import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { segmentBoard } from "@/server/measure/segments";

/** The Segments & nurture board for a brief and a period: data depth, the stored fit, learnings, nurture, the job in flight. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return segmentBoard(s, auth.tenantRole !== "viewer");
});
