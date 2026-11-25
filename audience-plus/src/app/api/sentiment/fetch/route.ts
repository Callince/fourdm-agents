import { tenantRoute, query, conflict } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { dryRun, fetchNow } from "@/server/sentiment/jobs";

/** POST ?dryRun=1 → cost estimate only. POST → fetch every enabled source now, then recompute. */
export const POST = tenantRoute(
  async ({ auth, req }) => {
    if (query(req).dryRun === "1") return dryRun(auth.tenantId);
    let out;
    try {
      out = await fetchNow(auth.tenantId);
    } catch (e) {
      if (/already running/.test((e as Error).message)) throw conflict((e as Error).message, "Wait for it to finish, then refresh.");
      throw e;
    }
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sentiment.fetch", "brand_mentions_daily", { results: out.results.map((r) => ({ source: r.source, ok: r.ok, rows: r.rows ?? 0, costUsd: r.costUsd ?? 0 })) }));
    return { results: out.results, headline: out.report?.headline ?? null };
  },
  { min: "analyst" },
);
