import { tenantRoute, bad } from "@/server/http";
import { testGoogleAds, testMeta } from "@/server/adsync";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

/** Test the brand's ACTIVE source for a platform (OAuth login, manual token or Windsor). */
export const POST = tenantRoute<{ platform: string }>(async ({ auth, params }) => {
  if (params.platform !== "google" && params.platform !== "meta") throw bad("Unknown platform");
  const r = params.platform === "google" ? await testGoogleAds(auth.tenantId) : await testMeta(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, `ads.${params.platform}.test`, params.platform, { ok: r.ok }));
  return r;
}, { min: "admin" });
