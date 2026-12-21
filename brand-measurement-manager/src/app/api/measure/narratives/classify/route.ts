import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { classifyJob, startClassify } from "@/server/measure/narratives/classify";

/** The newest classification job of the brief, with its live log. */
export const GET = tenantRoute(async ({ auth, req }) => ({ job: await classifyJob(await scopeOf(auth.tenantId, req)) }));

const Start = z.object({ force: z.boolean().optional() });
/** Classify the brief's ad messages again in the background. `force` re-asks the model about uncertain messages. Manual corrections are kept. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Start);
  return { job: await startClassify(await scopeOf(auth.tenantId, req), { force: input.force }) };
}, { min: "analyst" });
