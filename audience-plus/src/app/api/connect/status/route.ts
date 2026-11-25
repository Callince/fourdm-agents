import { tenantRoute } from "@/server/http";
import { board } from "@/server/connect/state";
import { canSaveConnections } from "@/server/connect/roles";

/**
 * The Connection Manager board: one card per connection, in plain language, plus the single
 * most useful next step. Composed from the same rows Settings already reads — no new state.
 * Readable by any role on the brand (a viewer can see what's connected); saving anything needs
 * admin, which the credential and ad-account APIs enforce.
 */
export const GET = tenantRoute(async ({ auth }) => {
  const b = await board(auth.tenantId, auth.agencyId);
  return { ...b, canSave: canSaveConnections(auth) };
});
