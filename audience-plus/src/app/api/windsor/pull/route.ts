import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { pullAdPerformance } from "@/server/windsor";
import { pullFirstParty } from "@/server/firstparty/pull";

/**
 * Pull everything this brand has selected in Windsor: ad spend AND website/search data.
 *
 * Run in sequence rather than in parallel. Each pull makes several Windsor calls and writes through
 * PGlite, which serializes transactions — running both at once just makes each slower and holds a
 * write lock longer than necessary.
 */
export const POST = tenantRoute(async ({ auth }) => {
  const ads = await pullAdPerformance(auth.tenantId);
  const site = await pullFirstParty(auth.tenantId);
  const r = {
    ok: ads.ok && site.ok,
    rows: ads.rows + site.rows,
    ads: { ok: ads.ok, rows: ads.rows, messages: ads.messages },
    site: { ok: site.ok, rows: site.rows, messages: site.messages },
    messages: [...ads.messages, ...site.messages],
  };
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "windsor.pull", "windsor", { ok: r.ok, rows: r.rows }));
  return r;
}, { min: "analyst" });
