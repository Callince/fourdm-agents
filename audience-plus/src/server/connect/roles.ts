/**
 * Who may do what on the Connection Manager. The API wrappers enforce roles
 * (`tenantRoute(..., { min: "admin" })`); these two helpers are the same rule in one place so
 * the UI can disable what a viewer can't do, and so scripts/connect-test.mts can assert it.
 *
 * Reading the board is deliberately open to any role on the brand: a dealer-ops user or an
 * analyst should be able to see why a number is missing without having to ask. Saving a
 * credential, choosing an ad account or re-testing is admin-only.
 */

export type RoleLike = { role?: string | null; tenantRole?: string | null };

/** Any role on the brand can see the board (no secrets are in it). */
export const canReadConnections = (a: RoleLike) => !!a.tenantRole;

/** Saving a credential or changing which account a brand syncs to. */
export const canSaveConnections = (a: RoleLike) => a.tenantRole === "admin" || a.role === "agency_admin";
