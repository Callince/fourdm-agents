import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { aiJob, aiRuns, startAiRun } from "@/server/measure/seo/aipipe";

/** The AI-answers pipeline: the job in progress (its log), and the latest runs with each stage's status. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return { job: await aiJob(s), runs: await aiRuns(s.tenantId, s.campaignId) };
});

/** Start a pipeline run (or return the one already in progress). */
export const POST = tenantRoute(async ({ auth, req }) => ({ job: await startAiRun(await scopeOf(auth.tenantId, req)) }), { min: "analyst" });
