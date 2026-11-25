import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { board, retestAll } from "@/server/connect/state";

/**
 * Re-test every connection this brand has, in one press. Each test is the platform's own
 * cheapest authenticated call and runs outside any transaction; results are written by the
 * existing test paths, so Settings shows the same statuses straight away.
 */
export const POST = tenantRoute(async ({ auth }) => {
  const results = await retestAll(auth.tenantId);
  await tx([auth.tenantId], (q) =>
    audit(q, auth, auth.tenantId, "connect.retest_all", "connections", { tested: results.length, failed: results.filter((r) => !r.ok).length }),
  );
  const b = await board(auth.tenantId, auth.agencyId);
  return { results, ...b };
}, { min: "admin" });
