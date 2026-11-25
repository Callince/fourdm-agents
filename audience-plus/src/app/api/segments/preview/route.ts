import { tenantRoute, body } from "@/server/http";
import { PreviewZ } from "@/server/segments/schemas";
import { previewRules, discoverClusters } from "@/server/segments/service";

/** Preview size & composition before saving: a rule definition, or cluster discovery (k optional → auto by silhouette). */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, PreviewZ);
  if (input.kind === "rule") return previewRules(auth.tenantId, input.definition);
  return { kind: "cluster", ...(await discoverClusters(auth.tenantId, { k: input.k })) };
});
