import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { nurtureProgramme } from "@/server/measure/segments/nurture";

/** The continuous nurture programme built from the fitted segments of this period. */
export const GET = tenantRoute(async ({ auth, req }) => nurtureProgramme(await scopeOf(auth.tenantId, req)));
