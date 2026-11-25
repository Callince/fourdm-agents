import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { checkMetaCustomAudienceTerms } from "@/server/connect/meta";
import { savedMetaAdAccount, savedMetaToken } from "../saved";

const Input = z.object({
  /** act_1234567890, or the digits. Omit it to use the account already saved for this brand. */
  adAccountId: z.string().max(60).optional(),
  token: z.string().min(1).max(4000).optional(),
  useSaved: z.boolean().optional(),
});

/**
 * The Custom Audience terms trap, detected rather than guessed.
 *
 * Meta refuses every Custom Audience call on an ad account (subcodes 1870034 / 1870090) until
 * somebody accepts the Custom Audience terms for that account, once. This asks Meta directly —
 * during setup, before the first sync — and is what the "Check again" button calls after the
 * person has accepted them. Audience+ never accepts them on anyone's behalf: it is a legal
 * agreement, so the answer is always a link to that account's own terms page.
 *
 * The token is used for one Graph call and dropped; nothing about it is returned. Admin-only.
 */
export const POST = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, Input);
  const token = v.token ?? (await savedMetaToken(auth.tenantId));
  if (!token)
    throw bad(
      "No Meta token to check with",
      "Paste the system-user token above first — we check the terms with the same token that will do the uploading.",
    );
  const account = v.adAccountId ?? (await savedMetaAdAccount(auth.tenantId));
  if (!account) throw bad("No ad account chosen", "Tick the brand's ad account in the list above, then check again.");
  return checkMetaCustomAudienceTerms(token, account);
}, { min: "admin" });
