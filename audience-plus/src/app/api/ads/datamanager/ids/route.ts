import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { dmStatus, probeDm, saveDmConfig } from "@/server/adsync/google-dm";
import { parseGoogleIds } from "@/server/connect/google/ids";

/**
 * "Paste the Google Ads link" — instead of reading a customer ID and an audience ID off two
 * different Google screens and retyping them.
 *
 * Two modes, and the first one is the default:
 *   apply: false  → read the paste, say back in words what was understood, save nothing.
 *   apply: true   → check the ids against Google with a validate-only probe FIRST, then save.
 *
 * When the probe fails on the audience itself, the audience id is not saved — it is the thing
 * that was wrong. When it fails earlier (the API is off, the service account has no access), the
 * ids are saved anyway, because they are not what is broken and the user would only retype them.
 */

const Input = z.object({
  text: z.string().min(1, "Paste the Google Ads link, or the account number").max(20_000, "That's a lot of text — paste just the link or the IDs"),
  apply: z.boolean().optional(),
});

export const POST = tenantRoute(
  async ({ req, auth }) => {
    const v = await body(req, Input);
    const before = await dmStatus(auth.tenantId);
    const parse = parseGoogleIds(v.text, { customerId: before.operatingAccountId, audienceId: before.audienceId });

    if (!v.apply) return { parse, applied: false, verified: null, status: before };

    const operatingAccountId = parse.customerId ?? before.operatingAccountId;
    const loginAccountId = parse.loginCustomerId ?? before.loginAccountId;
    const audienceId = parse.audienceId ?? before.audienceId;

    // Verify before saving, wherever we can: key saved + both ids present.
    const verified =
      before.keySaved && operatingAccountId && audienceId
        ? await probeDm(auth.tenantId, { operatingAccountId, loginAccountId: loginAccountId ?? null, audienceId })
        : null;

    const audienceIsTheProblem = !!verified && !verified.ok && verified.failure?.step === "audience";
    await saveDmConfig(
      auth.tenantId,
      {
        ...(operatingAccountId ? { operatingAccountId } : {}),
        ...(parse.loginCustomerId ? { loginAccountId: parse.loginCustomerId } : {}),
        ...(audienceId && !audienceIsTheProblem ? { audienceId } : {}),
      },
      auth.email,
    );
    await tx([auth.tenantId], (q) =>
      audit(q, auth, auth.tenantId, "ads.google_data_manager.ids", operatingAccountId ?? "google_data_manager", {
        operatingAccountId,
        loginAccountId,
        audienceId: audienceIsTheProblem ? null : audienceId,
        verified: verified?.ok ?? null,
        source: "pasted link",
      }),
    );
    return {
      parse,
      applied: true,
      /** Deliberately null when nothing could be checked yet — never a guess dressed as a pass. */
      verified,
      audienceRejected: audienceIsTheProblem,
      status: await dmStatus(auth.tenantId),
    };
  },
  { min: "admin" },
);
