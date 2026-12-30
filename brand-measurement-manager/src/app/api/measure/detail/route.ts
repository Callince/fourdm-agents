import { bad, tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { cardDetail } from "@/server/measure/detail";
import { detailKey } from "@/components/measure/detail-types";

/** What is behind one headline card (?k=perf.spend) for a brief and a period: the trend and the breakdowns. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const k = detailKey(req.nextUrl.searchParams.get("k"));
  if (!k) throw bad("There is no such card");
  return cardDetail(await scopeOf(auth.tenantId, req), k.group, k.name);
});
