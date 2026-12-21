import { tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { brandScore } from "@/server/measure/brand";

/** The brand connect score for a brief and a period: composite, pillars, signals, change, what moved it, how to read it. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  return brandScore(s, { fresh: req.nextUrl.searchParams.get("fresh") === "1" });
});
