import { tenantRoute, query } from "@/server/http";
import { segmentMembers } from "@/server/segments/service";

/** Cohort table: truncated anon ids + behavioural columns + consent badge. Never PII. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const page = Math.max(1, Math.min(10_000, Number(query(req).page) || 1));
  return segmentMembers(auth.tenantId, params.id, page);
});
