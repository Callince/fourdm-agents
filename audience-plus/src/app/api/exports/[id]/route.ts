import { tenantRoute } from "@/server/http";
import { revokeExport } from "@/server/exportaudience/service";

/** Revoke a download link (e.g. it was pasted somewhere it shouldn't have been). The record stays for the audit trail. */
export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => revokeExport(auth.tenantId, params.id, { userId: auth.userId, email: auth.email }), {
  min: "analyst",
});
