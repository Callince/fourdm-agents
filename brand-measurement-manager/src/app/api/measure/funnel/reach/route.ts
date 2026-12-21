import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { exactReach } from "@/server/measure/funnel/reach";

export const maxDuration = 300;

/** Ask the platforms for reach de-duplicated over exactly the chosen dates. Answers honestly when that is not possible. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return exactReach(auth.tenantId, s.period);
}, { min: "analyst" });
