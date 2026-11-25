import { tenantRoute, body, query } from "@/server/http";
import { z } from "zod";
import { cachedPatterns, gatherPatterns, summarisePatterns } from "@/server/behaviour/patterns";
import { filtersFrom } from "@/server/behaviour/service";

/** GET /api/experience/patterns — the cached summary, or the patterns alone if none was generated. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const cached = await cachedPatterns(auth.tenantId);
  if (cached) return cached;
  const f = filtersFrom(query(req));
  return { days: f.days, patterns: await gatherPatterns(auth.tenantId, f), claims: [], narrative: null, model: null, generatedAt: null, note: "Not generated yet.", dropped: 0 };
});

const Body = z.object({ days: z.number().int().min(1).max(365).optional(), channel: z.string().optional(), device: z.string().optional() });

/** POST /api/experience/patterns — regenerate. Costs a model call, so it is never automatic. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const b = await body(req, Body);
  return summarisePatterns(auth.tenantId, filtersFrom({ days: String(b.days ?? 90), channel: b.channel ?? "all", device: b.device ?? "all" }));
}, { min: "analyst" });
