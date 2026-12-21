import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { brandHistory } from "@/server/measure/brand/history";

/** The score over time up to the end of the period. ?grain=weekly (28-day windows ending each week) | monthly. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const sp = req.nextUrl.searchParams;
  return brandHistory(s, sp.get("grain") === "monthly" ? "monthly" : "weekly", { fresh: sp.get("fresh") === "1" });
});
