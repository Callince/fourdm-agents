import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { dismissInboxItem } from "@/server/outcomes/match";

/** DELETE /api/outcomes/inbox/:id — dismiss an unmatched outcome (e.g. a walk-in sale with no lead). */
export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw notFound("Inbox item");
  const ok = await tx([auth.tenantId], (q) => dismissInboxItem(q, auth.tenantId, params.id, auth.email));
  if (!ok) throw notFound("Pending inbox item");
  return { ok: true };
}, { allow: ["dealer_ops", "analyst"] });
