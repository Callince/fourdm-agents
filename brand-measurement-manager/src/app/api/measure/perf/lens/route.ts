import { tenantRoute, bad } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { cached } from "@/server/measure/cache";
import { filtersFromQuery, filtersKey, isLens, lensRows } from "@/server/measure/perf/lens";
import type { LensRow } from "@/lib/measure";

/** Paid delivery grouped by a lens: ?lens=&by2=&f.<lens>=a|b&sort=&limit= */
export const GET = tenantRoute(async ({ auth, req }) => {
  const sp = req.nextUrl.searchParams;
  const lens = sp.get("lens") ?? "platform", by2 = sp.get("by2") || undefined;
  if (!isLens(lens)) throw bad(`Unknown lens "${lens}"`);
  if (by2 && !isLens(by2)) throw bad(`Unknown second lens "${by2}"`);
  const s = await scopeOf(auth.tenantId, req);
  const filters = filtersFromQuery(sp);
  const sort = (sp.get("sort") || undefined) as keyof LensRow | undefined;
  const limit = Number(sp.get("limit")) || undefined;
  return cached(s, "perf.lens", `${lens}|${by2 ?? ""}|${filtersKey(filters)}|${sort ?? ""}|${limit ?? ""}`,
    () => lensRows(s, { lens, by2: by2 as typeof lens | undefined, filters, sort, limit }), { fresh: sp.get("fresh") === "1" });
});
