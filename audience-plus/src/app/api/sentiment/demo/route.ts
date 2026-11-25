import { tenantRoute, forbidden } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { seedDemoMentions } from "@/server/sentiment/demo";
import { recompute } from "@/server/sentiment/jobs";

/** Load synthetic demo mentions (demo brands only). */
export const POST = tenantRoute(
  async ({ auth }) => {
    const t = await tx([auth.tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [auth.tenantId]));
    if (!t?.is_demo) throw forbidden("Demo mentions can only be loaded into a demo brand");
    const r = await seedDemoMentions(auth.tenantId);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sentiment.demo", "brand_mentions_daily", r));
    const rep = await recompute(auth.tenantId);
    return { ...r, headline: rep.headline };
  },
  { min: "analyst" },
);
