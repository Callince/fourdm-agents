import "server-only";
import { tx } from "@/server/db";
import { getCredential } from "@/server/vault";

/**
 * The Meta token already in this brand's vault, for the "check again" paths — re-inspecting the
 * connection, and re-asking Meta whether the Custom Audience terms have been accepted since.
 *
 * Read inside a transaction, used for a Graph call outside it (never await the network inside a
 * tx), and never returned to the browser: the routes that call this only ever send back the
 * inspection result, which carries a last-4 mask at most.
 */
export async function savedMetaToken(tenantId: string): Promise<string | null> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "meta_ads"));
  const token = cred?.secret?.access_token?.trim();
  return token || null;
}

/** The ad account saved alongside it (act_…), so "check again" needs no arguments. */
export async function savedMetaAdAccount(tenantId: string): Promise<string | null> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "meta_ads"));
  const id = cred?.secret?.ad_account_id?.trim();
  return id || null;
}
