import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { SaveZ } from "@/server/segments/schemas";
import { listSegments, saveRuleSegment, saveClusterSegments } from "@/server/segments/service";

export const GET = tenantRoute(async ({ auth }) => ({ items: await listSegments(auth.tenantId) }));

/** Save a rule segment, or selected clusters from a discovery run as separate segments. */
export const POST = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, SaveZ);
    const t = auth.tenantId;
    if (input.kind === "rule") {
      const r = await saveRuleSegment(t, auth, input);
      await tx([t], (q) => audit(q, auth, t, "segments.create", r.id, { kind: "rule", name: input.name, size: r.size }));
      return { saved: [{ id: r.id, name: input.name, size: r.size, consented: r.consented }], naming: r.naming };
    }
    const r = await saveClusterSegments(t, auth, input);
    await tx([t], (q) => audit(q, auth, t, "segments.create", r.saved.map((s) => s.id).join(","), { kind: "cluster", clusters: input.clusters, names: r.saved.map((s) => s.name) }));
    return r;
  },
  { min: "analyst" },
);
