import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { SOURCES } from "@/server/connect/catalog";
import { pullFirstParty, pullState } from "@/server/connect";

/** Pull every ready connection now — or only one source ({key}) — in the background. The page follows it through GET /api/connect. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { key } = await body(req, z.object({ key: z.enum(SOURCES.map((s) => s.key) as [string, ...string[]]).optional() }));
  if (pullState(auth.tenantId).running) return { started: false, message: "A pull is already running for this brand." };
  const p = pullFirstParty(auth.tenantId, { only: key ? [key] : undefined, log: (m) => console.log(`[first-party] ${m}`) });
  void p.catch((e) => console.error("[first-party] pull:", (e as Error).message));
  // A pull that is skipped (switched off, nothing connected, no key) answers at once — say why instead of "started".
  const quick = await Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 300))]);
  if (quick?.skipped) return { started: false, message: quick.skipped };
  const label = SOURCES.find((s) => s.key === key)?.label;
  return { started: true, message: label ? `Refreshing ${label}.` : "Pulling the brand's connected accounts." };
}, { min: "analyst" });
