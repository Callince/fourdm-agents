import { tenantRoute, bad } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { filtersFromQuery, isLens } from "@/server/measure/perf/lens";
import { exportLens } from "@/server/measure/perf/export";
import type { LensRow } from "@/lib/measure";

/** The current lens table as a file: ?lens=&f.<lens>=…&sort=&format=xlsx|csv */
export const GET = tenantRoute(async ({ auth, req }) => {
  const sp = req.nextUrl.searchParams;
  const lens = sp.get("lens") ?? "platform";
  if (!isLens(lens)) throw bad(`Unknown lens "${lens}"`);
  const s = await scopeOf(auth.tenantId, req);
  return exportLens(s, { lens, filters: filtersFromQuery(sp), sort: (sp.get("sort") || undefined) as keyof LensRow | undefined }, sp.get("format") === "csv" ? "csv" : "xlsx");
});
