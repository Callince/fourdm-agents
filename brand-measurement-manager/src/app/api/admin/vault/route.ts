import { copyVaultToCore, listSharedKeys } from "@fourdm/core/shared-vault";
import { authed, forbidden } from "@/server/http";
import { sysTx } from "@/server/db";
import { getCredential } from "@/server/vault";

// The one vault (DigitalWorkFactory): this app copies its own stored keys, sealed under the one key, into the
// shared vault, filed by brand. The app decrypts its own rows here; its own vault is left as it is. Agency admins only.
const APP = "brand-measurement";

/** What the shared vault holds for this agency: brand, kind, last four characters, source. Never a value. */
export const GET = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can see the shared vault");
  return { app: APP, keys: await listSharedKeys({ app: APP, appAgencyId: auth.agencyId }) };
});

/** Copy this agency's stored keys from this app into the shared vault. Safe to run again. */
export const POST = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can copy stored keys into the shared vault");
  return copyVaultToCore({ app: APP, appAgencyId: auth.agencyId, actor: auth.email, sysTx, getCredential });
});
