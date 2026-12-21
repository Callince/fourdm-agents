import { z } from "zod";
import { tenantRoute, bad, body } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { cached } from "@/server/measure/cache";
import { filtersFromQuery, filtersKey, isLens } from "@/server/measure/perf/lens";
import { isSigMetric, lensSignificance, significanceOf } from "@/server/measure/perf/stats";

/** Is each row of a lens really better or worse than the rest? ?lens=&metric=ctr|cvr|cpa&f.<lens>=… */
export const GET = tenantRoute(async ({ auth, req }) => {
  const sp = req.nextUrl.searchParams;
  const lens = sp.get("lens") ?? "platform", metric = sp.get("metric") ?? "ctr";
  if (!isLens(lens)) throw bad(`Unknown lens "${lens}"`);
  if (!isSigMetric(metric)) throw bad("Significance is tested for ctr, cvr or cpa");
  const s = await scopeOf(auth.tenantId, req);
  const filters = filtersFromQuery(sp);
  return cached(s, "perf.significance", `${lens}|${metric}|${filtersKey(filters)}`, () => lensSignificance(s, { lens, metric, filters }), { fresh: sp.get("fresh") === "1" });
});

const Row = z.object({ key: z.string().max(600), label: z.string().max(600).default(""), impressions: z.number().nonnegative().default(0), clicks: z.number().nonnegative().default(0), conversions: z.number().nonnegative().default(0), spend: z.number().nonnegative().default(0) });
const Body = z.object({ metric: z.enum(["ctr", "cvr", "cpa"]), rows: z.array(Row).min(1).max(2000) });

/** The same test on rows the caller already holds (no days: CPA then uses the Poisson interval). */
export const POST = tenantRoute(async ({ req }) => {
  const input = await body(req, Body);
  return significanceOf(input.rows, input.metric);
});
