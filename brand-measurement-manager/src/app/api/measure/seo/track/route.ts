import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { startTrack, trackJob } from "@/server/measure/seo/track";

/** The latest "Update rankings" job of the brief (its log lines while it runs, its result when done). */
export const GET = tenantRoute(async ({ auth, req }) => ({ job: await trackJob(await scopeOf(auth.tenantId, req)) }));

/** Start "Update rankings" (or return the run already in progress). */
export const POST = tenantRoute(async ({ auth, req }) => ({ job: await startTrack(await scopeOf(auth.tenantId, req)) }), { min: "analyst" });
