import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { changeDocument } from "@/server/plan";

/** A preview of the change document (the full list is in the .docx / .xlsx downloads). */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const d = await changeDocument(auth.tenantId, c);
  const kinds = new Map<string, number>();
  for (const x of d.changes) kinds.set(x.kind, (kinds.get(x.kind) ?? 0) + 1);
  return { total: d.changes.length, by_owner: d.by_owner, by_kind: [...kinds.entries()].map(([kind, changes]) => ({ kind, changes })).sort((a, b) => b.changes - a.changes), missing: d.missing, sample: d.changes.filter((x) => x.current).slice(0, 12) };
});
