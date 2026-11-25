import { z } from "zod";
import { tenantRoute, body, conflict, notFound } from "@/server/http";
import { matchInboxItem } from "@/server/outcomes/match";

type P = { id: string };
const Match = z.object({ leadId: z.string().uuid("Pick a lead") });

/** POST /api/outcomes/inbox/:id/match { leadId } — attach an unmatched outcome to a lead (via recordOutcome). */
export const POST = tenantRoute<P>(async ({ auth, req, params }) => {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw notFound("Inbox item");
  const { leadId } = await body(req, Match);
  const r = await matchInboxItem(auth.tenantId, params.id, leadId, auth.email);
  if ("error" in r) {
    if (r.error === "not_found") throw notFound("Inbox item");
    if (r.error === "no_lead") throw notFound("Lead");
    throw conflict("This outcome was already matched or dismissed");
  }
  return r;
}, { allow: ["dealer_ops", "analyst"] });
