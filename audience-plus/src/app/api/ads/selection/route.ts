import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { patchAds } from "@/server/ads";
import { audit } from "@/server/audit";

const Input = z.discriminatedUnion("platform", [
  z.object({
    platform: z.literal("google"),
    source: z.enum(["oauth", "manual", "windsor"]),
    connectionId: z.string().uuid().optional(),
    customerId: z.string().regex(/^[\d-]{6,}$/).optional(),
    loginCustomerId: z.string().regex(/^[\d-]*$/).optional(),
    accountName: z.string().max(200).optional(),
    windsorAccount: z.string().max(60).optional(),
    windsorAck: z.boolean().optional(),
  }),
  z.object({
    platform: z.literal("meta"),
    source: z.enum(["oauth", "manual"]),
    connectionId: z.string().uuid().optional(),
    adAccountId: z.string().regex(/^(act_)?\d{5,}$/).optional(),
    accountName: z.string().max(200).optional(),
  }),
]);

/** Which credential source and ad account this brand syncs audiences to. */
export const PUT = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, Input);
  if (v.platform === "google") {
    if (v.source === "windsor" && !v.windsorAck) throw bad("Acknowledge that raw contact data will be shared with Windsor.ai for hashing", "Tick the acknowledgement to use the Windsor.ai fallback.");
    await patchAds(auth.tenantId, {
      google: {
        source: v.source,
        ...(v.connectionId ? { connectionId: v.connectionId } : {}),
        ...(v.customerId ? { customerId: v.customerId.replace(/\D/g, ""), loginCustomerId: (v.loginCustomerId ?? "").replace(/\D/g, ""), accountName: v.accountName } : {}),
        ...(v.windsorAccount ? { windsorAccount: v.windsorAccount } : {}),
        ...(v.source === "windsor" ? { windsorAck: { by: auth.email, at: new Date().toISOString() } } : {}),
      },
    });
  } else {
    await patchAds(auth.tenantId, {
      meta: {
        source: v.source,
        ...(v.connectionId ? { connectionId: v.connectionId } : {}),
        ...(v.adAccountId ? { adAccountId: v.adAccountId.startsWith("act_") ? v.adAccountId : `act_${v.adAccountId}`, accountName: v.accountName } : {}),
      },
    });
  }
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, `ads.${v.platform}.source`, v.source, { ...v, windsorAck: undefined }));
  return { ok: true };
}, { min: "admin" });
