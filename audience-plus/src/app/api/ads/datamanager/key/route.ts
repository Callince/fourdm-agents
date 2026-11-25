import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { PlatformError } from "@/server/adsync/http";
import { dmStatus, removeDmKey, saveDmKey } from "@/server/adsync/google-dm";

/**
 * The pasted Google service-account JSON key. It goes straight into the tenant vault; the
 * private key is never echoed, logged or audited — only the masked address and project id.
 */
const Input = z.object({ json: z.string().min(40, "Paste the whole JSON key file").max(20_000, "That's larger than any service-account key — paste just the .json file") });

export const POST = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, Input);
  let saved: Awaited<ReturnType<typeof saveDmKey>>;
  try {
    saved = await saveDmKey(auth.tenantId, v.json);
  } catch (e) {
    if (e instanceof PlatformError) throw bad(e.message, e.hint);
    throw e;
  }
  await tx([auth.tenantId], (q) =>
    audit(q, auth, auth.tenantId, "ads.google_data_manager.key.save", saved.clientEmailMasked ?? "service account", { projectId: saved.projectId }),
  );
  // clientEmail is returned in full exactly once per save: the marketer must paste it into
  // Google Ads → Admin → Access and security for the upload to be allowed at all.
  return { ...saved, status: await dmStatus(auth.tenantId) };
}, { min: "admin" });

export const DELETE = tenantRoute(async ({ auth }) => {
  await removeDmKey(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "ads.google_data_manager.key.remove", "service account", {}));
  return dmStatus(auth.tenantId);
}, { min: "admin" });
