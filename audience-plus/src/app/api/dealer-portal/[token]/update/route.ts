import { z } from "zod";
import { ApiError, publicRoute, body } from "@/server/http";
import { consumeNonce, issueNonce, portalUpdate } from "@/server/outcomes/portal";
import { assertSameOrigin, portalCtx, portalErr, portalRate } from "@/server/outcomes/portal-http";

/**
 * POST /api/dealer-portal/:token/update — public, token in the path + single-use nonce in the
 * x-portal-nonce header (from the last GET/POST response). Body:
 *   { leadId, action: "contacted" | "visit_scheduled" }
 *   { leadId, action: "won", priceBand, deliveredOn? }   { leadId, action: "lost", lostReason }
 *   { leadId, action: "delivered", deliveredOn }         { leadId, action: "undo" }
 * → { ok, status, changed, nonce }. A stale/used nonce → 409 stale_nonce with a fresh nonce.
 */
const id = z.string().uuid();
const Update = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["contacted", "visit_scheduled"]), leadId: id }),
  z.object({ action: z.literal("won"), leadId: id, priceBand: z.string().trim().min(1).max(60), deliveredOn: z.string().max(10).nullable().optional() }),
  z.object({ action: z.literal("lost"), leadId: id, lostReason: z.string().trim().min(1).max(120) }),
  z.object({ action: z.literal("delivered"), leadId: id, deliveredOn: z.string().max(10) }),
  z.object({ action: z.literal("undo"), leadId: id }),
]);

export const POST = publicRoute<{ token: string }>(async ({ req, params }) => {
  const limited = portalRate(req, params.token, 2);
  if (limited) return limited;
  assertSameOrigin(req);
  const ctx = await portalCtx(req, params.token);
  if (!consumeNonce(ctx, req.headers.get("x-portal-nonce"))) {
    return Response.json(
      { error: { code: "stale_nonce", message: "This page was open too long — refreshing.", nonce: issueNonce(ctx) } },
      { status: 409, headers: { "cache-control": "no-store" } },
    );
  }
  const input = await body(req, Update);
  try {
    const r = await portalUpdate(ctx, input);
    return { ...r, nonce: issueNonce(ctx) };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    portalErr(e);
  }
});
