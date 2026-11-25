import { tenantRoute, query, bad } from "@/server/http";
import { heatmap, type HeatKind } from "@/server/behaviour/science";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/heatmap?path&bp&kind&days&channel&device */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qs = query(req);
  if (!qs.path || qs.path.length > 200) throw bad("Pick a page", "Pass ?path=/your/page/template");
  const bp = ["mobile", "tablet", "desktop"].includes(qs.bp) ? qs.bp : "desktop";
  const kind = (["click", "rage", "dead", "move", "scroll"].includes(qs.kind) ? qs.kind : "click") as HeatKind;
  return heatmap(auth.tenantId, qs.path, bp, kind, filtersFrom(qs));
});
