import { tenantRoute, notFound } from "@/server/http";
import { benchmarkView } from "@/server/benchmarks/service";

/**
 * The active brand's benchmark view: opt-in status, category, and per metric its own value, the
 * peer pool's rounded p25 / median / p75 (only when the pool passes every publication rule),
 * its percentile band and a plain-English comparison. Never returns another brand's value.
 */
export const GET = tenantRoute(async ({ auth }) => {
  const view = await benchmarkView(auth.tenantId);
  if (!view) throw notFound("Brand");
  return { ...view, canManage: auth.tenantRole === "admin" };
});
