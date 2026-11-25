import { z } from "zod";
import { tenantRoute, query, notFound } from "@/server/http";
import { findStudy, getAnalysis, summarize } from "@/server/calendar/engine";
import { familyOf } from "@/server/calendar/types";

const Q = z.object({ event: z.string().trim().min(1).max(100).optional(), region: z.string().trim().min(1).max(80).optional(), fresh: z.enum(["1", "true"]).optional() });

/**
 * Event-study results.
 *  - no params: every study (without daily curves) + the region × festival heatmap + wedding-season effects + data maturity.
 *  - ?event=<family or key>&region=<state>: one study with its daily lift curves (all metrics).
 *  - ?event=<family>: every region's study for that festival, with curves.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = Q.parse(query(req));
  const { analysis } = await getAnalysis(auth.tenantId, { fresh: !!p.fresh });
  if (p.event && p.region) {
    const study = findStudy(analysis, p.event, p.region);
    if (!study) throw notFound(`Study for "${p.event}" in ${p.region}`);
    return { asOf: analysis.asOf, study };
  }
  if (p.event) {
    const fam = familyOf(p.event.toLowerCase());
    const studies = analysis.studies.filter((s) => s.family === fam || s.instances.some((i) => i.key === p.event));
    if (!studies.length) throw notFound(`Studies for "${p.event}"`);
    return { asOf: analysis.asOf, studies };
  }
  const measured = analysis.studies.filter((s) => s.maturity !== "insufficient");
  const rows = [...new Set(measured.map((s) => s.region))];
  const cols = [...new Set(measured.map((s) => s.name))];
  const heatmap = {
    rows, cols,
    data: measured.map((s) => {
      const l = s.metrics[s.researchMetric].phases.ramp;
      return { row: s.region, col: s.name, value: l?.lift ?? 0, lo: l?.lo ?? null, hi: l?.hi ?? null, significant: !!l?.significant, family: s.family };
    }),
  };
  return {
    asOf: analysis.asOf, dataFrom: analysis.dataFrom, dataTo: analysis.dataTo, days: analysis.days, counts: analysis.counts,
    regions: analysis.regions, studies: analysis.studies.map(summarize), heatmap, wedding: analysis.wedding,
  };
});
