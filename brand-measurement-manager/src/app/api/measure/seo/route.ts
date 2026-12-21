import { bad, tenantRoute } from "@/server/http";
import { scopeOf } from "@/server/measure/period";
import { seoAchievements, seoBlock } from "@/server/measure/seo";
import { SEO_BLOCKS, type SeoBlockKey } from "@/components/measure/seo/types";

/** SEO achievements for the brief and the period. ?block=visibility|rankings|pages|traffic_value|authority|ai|brand_impact|attribution|milestones returns one block; ?fresh=1 recomputes. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const sp = req.nextUrl.searchParams;
  const fresh = sp.get("fresh") === "1";
  const block = sp.get("block");
  if (!block) return seoAchievements(s, { fresh });
  if (!(SEO_BLOCKS as readonly string[]).includes(block)) throw bad(`Unknown block "${block}"`, `Use one of: ${SEO_BLOCKS.join(", ")}`);
  return seoBlock(s, block as SeoBlockKey, { fresh });
});
