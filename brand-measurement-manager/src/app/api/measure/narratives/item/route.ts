import { z } from "zod";
import { body, notFound, tenantRoute } from "@/server/http";
import { NARRATIVE_THEMES } from "@/lib/measure";
import { scopeOf } from "@/server/measure/period";
import { correctNarrative } from "@/server/measure/narratives/classify";

const KEYS = NARRATIVE_THEMES.map((t) => t.key) as [string, ...string[]];
const short = z.string().trim().max(120).optional();
const Put = z.object({ entity_key: z.string().min(1).max(1000), theme: z.enum(KEYS).optional(), sub_theme: short, hook: short, offer: short, tone: short, cta: short });

/** A manual correction of one ad's classification. It applies to every ad with the same message and is kept as method "manual". */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Put);
  const { entity_key, ...patch } = input;
  const r = await correctNarrative(await scopeOf(auth.tenantId, req), entity_key, patch);
  if (!r.updated) throw notFound("Classified ad");
  return r;
}, { min: "analyst" });
