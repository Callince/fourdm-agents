import { tenantRoute, bad } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { cached } from "@/server/measure/cache";
import { campaignDetail } from "@/server/measure/perf/campaign";

/** One ad campaign in the period: ?platform=&campaign= */
export const GET = tenantRoute(async ({ auth, req }) => {
  const sp = req.nextUrl.searchParams;
  const platform = sp.get("platform") ?? "", campaign = sp.get("campaign") ?? "";
  if (!platform || !campaign) throw bad("Name the campaign", "Give ?platform= and ?campaign=.");
  const s = await scopeOf(auth.tenantId, req);
  return cached(s, "perf.campaign", `${s.compareMode}|${platform}|${campaign}`, () => campaignDetail(s, platform, campaign), { fresh: sp.get("fresh") === "1" });
});
