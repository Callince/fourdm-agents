import { tenantRoute, query, conflict } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { planCollection } from "@/server/s2s/collect";
import { collectionState, startCollection } from "@/server/s2s/background";

/**
 * POST /api/s2s/collect?dryRun=1 — the plan and estimated cost, nothing called.
 * POST /api/s2s/collect          — start a market-visibility collection in the background (then a recompute);
 *                                   poll GET /api/s2s for lastCollection / collecting.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const dry = ["1", "true", "yes"].includes((query(req).dryRun ?? "").toLowerCase());
  const plan = await planCollection(auth.tenantId);
  if (dry) return { dryRun: true, plan };
  if (collectionState(auth.tenantId)) throw conflict("A collection is already running for this brand", "Wait for it to finish — the page updates when it does.");
  if (!plan.calls.length) return { dryRun: false, started: false, plan };
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "s2s.collect", "search_visibility", { estCostUsd: plan.estCostUsd, calls: plan.calls.map((c) => ({ endpoint: c.endpoint, count: c.count })) }));
  startCollection(auth.tenantId);
  return { dryRun: false, started: true, plan };
}, { min: "analyst" });
