import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { learningsOf } from "@/server/measure/segments/nurture";

/** The audience learnings that passed their sample and significance gates, with their evidence. */
export const GET = tenantRoute(async ({ auth, req }) => learningsOf(await scopeOf(auth.tenantId, req)));
