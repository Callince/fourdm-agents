import { tenantRoute, query } from "@/server/http";
import { propensityDistribution, propensityStatus, type Kind } from "@/server/behaviour/propensity";

/**
 * GET /api/experience/propensity?days — every model with the verdict of its validity gate, plus the
 * score distribution for each variant that passed. A variant that failed returns its reason and no
 * scores: the UI must say why there is no number rather than show one.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const days = Math.min(365, Math.max(1, Number(query(req).days) || 90));
  const status = await propensityStatus(auth.tenantId);
  const dists: Partial<Record<Kind, Awaited<ReturnType<typeof propensityDistribution>>>> = {};
  for (const kind of ["propensity", "propensity_preform"] as Kind[])
    dists[kind] = await propensityDistribution(auth.tenantId, days, kind);
  return { ...status, days, distributions: dists };
});
