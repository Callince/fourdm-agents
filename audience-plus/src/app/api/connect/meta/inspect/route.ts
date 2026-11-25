import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { inspectMetaToken } from "@/server/connect/meta";
import { savedMetaToken } from "../saved";

const Input = z.object({
  /** The token being pasted. Omit it (with useSaved) to re-check the one already saved. */
  token: z.string().min(1).max(4000).optional(),
  useSaved: z.boolean().optional(),
});

/**
 * Check a pasted Meta token against Meta before anything is saved: what kind of token it is, which
 * business and app it came from, whether it carries ads_management, when (or whether) it expires,
 * and every ad account it can actually see — with name, id, currency, status and whether the
 * Custom Audience terms are accepted. That list is what the user ticks; an ad account ID is never
 * typed. When the list is empty we say which of the three causes it is.
 *
 * `useSaved: true` re-runs the same inspection against the token already in the vault, so the card
 * can re-check after a change at Meta without asking anyone to paste it again.
 *
 * The token is used for those Graph calls and dropped — never stored here, never logged, and only
 * a last-4 mask is returned. Admin-only, because it handles a live secret.
 */
export const POST = tenantRoute(async ({ req, auth }) => {
  const { token, useSaved } = await body(req, Input);
  const use = token ?? (useSaved ? await savedMetaToken(auth.tenantId) : null);
  if (!use)
    throw bad(
      useSaved ? "No Meta token is saved for this brand yet" : "Paste a token first",
      "Generate a system-user token in Business settings → Users → System users, then paste it here.",
    );
  return inspectMetaToken(use);
}, { min: "admin" });
