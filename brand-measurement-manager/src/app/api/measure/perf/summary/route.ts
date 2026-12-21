import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { cached } from "@/server/measure/cache";
import { perfSummary } from "@/server/measure/perf/summary";

/** Campaigns & spend for the brief and the period: KPIs with change, pacing, platforms, mediums, every campaign, trend. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return cached(s, "perf.summary", s.compareMode, () => perfSummary(s), { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
