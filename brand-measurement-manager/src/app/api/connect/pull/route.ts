import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { pullHistory, pullJob, startPull } from "@/server/connect/api";

/** State of the brand's "Pull data now" job (null when none has run since the server started). */
export const GET = tenantRoute(async ({ auth }) => ({ job: pullJob(auth.tenantId), history: await pullHistory(auth.tenantId) }));

const Input = z.object({ days: z.number().int().min(1).max(486).optional(), scope: z.enum(["brief", "brief_history"]).optional() });

/** Start a pull for every ready connection. Returns at once; poll GET for progress and the result. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { days, scope } = await body(req, Input);
  return { job: startPull(auth.tenantId, days, "manual", scope) };
}, { min: "analyst" });
