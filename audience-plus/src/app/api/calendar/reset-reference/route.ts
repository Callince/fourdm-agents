import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { resetReference } from "@/server/calendar/store";
import { ResetInput } from "@/server/calendar/schemas";

/** mode "restore" (default): reference events back to their reference values, deleted ones re-added. "missing": only re-add deleted ones. Brand events are untouched. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { mode } = await body(req, ResetInput);
  return tx([auth.tenantId], async (q) => {
    const r = await resetReference(q, auth.tenantId, mode);
    await audit(q, auth, auth.tenantId, "calendar.reset_reference", mode, r);
    return { mode, ...r };
  });
}, { min: "admin" });
