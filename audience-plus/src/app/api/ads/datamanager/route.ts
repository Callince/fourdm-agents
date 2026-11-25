import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { dmStatus, saveDmConfig } from "@/server/adsync/google-dm";

/**
 * Google Data Manager setup for one brand. Google closed Customer Match uploads through the Ads
 * API to new integrations on 1 April 2026 — this is the route Google now supports.
 * Never returns the service-account private key.
 */
export const GET = tenantRoute(async ({ auth }) => dmStatus(auth.tenantId));

const Patch = z
  .object({
    operatingAccountId: z.string().trim().regex(/^[\d-\s]{8,20}$/, "A Google Ads customer id is 10 digits, like 123-456-7890").optional(),
    loginAccountId: z.string().trim().regex(/^[\d-\s]{0,20}$/, "A manager (MCC) id is 10 digits, like 987-654-3210").nullable().optional(),
    audienceId: z.string().trim().regex(/^\d{4,20}$/, "An audience ID is the number shown in Google Ads → Audience manager").optional(),
    termsAccepted: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

/** Save the account ids, the audience id, the terms acknowledgement, and whether this route is live. */
export const PUT = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, Patch);
  if (v.active === true) {
    const s = await dmStatus(auth.tenantId);
    const after = { ...s, ...v };
    if (!s.keySaved) throw bad("Paste the service-account JSON key before switching this route on", "Step 3 on the Google Data Manager card.");
    if (!(v.operatingAccountId ?? s.operatingAccountId)) throw bad("Add the Google Ads customer id before switching this route on", "It's the 10-digit number at the top right of Google Ads.");
    if (!(v.audienceId ?? s.audienceId)) throw bad("Add the Customer Match audience ID before switching this route on", "Google Ads → Tools → Audience manager → open your Customer list → copy its audience ID.");
    if (!(v.termsAccepted ?? after.termsAccepted)) throw bad("Tick the Customer Match terms acknowledgement before switching this route on", "Google requires the acknowledgement on every upload.");
  }
  const row = await saveDmConfig(auth.tenantId, v, auth.email);
  await tx([auth.tenantId], (q) =>
    audit(q, auth, auth.tenantId, "ads.google_data_manager.config", row.audience_id ?? "google_data_manager", {
      active: row.active,
      operatingAccountId: row.operating_account_id,
      loginAccountId: row.login_account_id,
      audienceId: row.audience_id,
      termsAccepted: !!row.terms_ack_at,
    }),
  );
  return dmStatus(auth.tenantId);
}, { min: "admin" });
