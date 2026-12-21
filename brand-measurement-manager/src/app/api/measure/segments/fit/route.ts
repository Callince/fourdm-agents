import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { fitJob, startFit } from "@/server/measure/segments/fit";
import { storedFit } from "@/server/measure/segments";

/** The newest fit job for this brief, period and comparison, with its live log, and the stored result's headline. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const [job, st] = await Promise.all([fitJob(s), storedFit(s)]);
  return { job, result: st ? { fit_id: st.fit.id, fitted: st.result.fitted, level: st.fit.level, method: st.fit.method, chosen: st.fit.chosen, segments: st.result.segments.length, ms: st.fit.ms, created_at: st.fit.created_at } : null };
});

const Start = z.object({ fast: z.boolean().optional() });

/** Fit (or refit) the segments in the background. Poll GET for the log. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Start);
  const s = await scopeOf(auth.tenantId, req);
  return { job: await startFit(s, { fast: !!input.fast }) };
}, { min: "analyst" });
