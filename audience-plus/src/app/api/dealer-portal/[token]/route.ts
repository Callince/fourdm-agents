import { publicRoute } from "@/server/http";
import { portalView } from "@/server/outcomes/portal";
import { portalCtx, portalErr, portalRate } from "@/server/outcomes/portal-http";

/**
 * GET /api/dealer-portal/:token — public (the link is the credential). The dealer's open leads,
 * masked to first name + last initial, the price bands / lost reasons to pick from, the last 14
 * days of their close-outs, and a fresh single-use nonce for the next update.
 */
export const GET = publicRoute<{ token: string }>(async ({ req, params }) => {
  const limited = portalRate(req, params.token);
  if (limited) return limited;
  const ctx = await portalCtx(req, params.token);
  try {
    return await portalView(ctx);
  } catch (e) {
    portalErr(e);
  }
});
