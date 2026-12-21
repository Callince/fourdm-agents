import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { suggestPlan } from "@/server/measure/funnel/plan";

export const maxDuration = 300;

/** Proposed segments from the campaigns that ran in the period (one per platform × funnel stage × audience type). Nothing is saved. */
export const GET = tenantRoute(async ({ auth, req }) => suggestPlan(await scopeOf(auth.tenantId, req)));
