import { z } from "zod";
import { tenantRoute, body, bad, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { leadDetail, STATUSES } from "@/server/leads/queries";
import { LeadOpError, updateLead } from "@/server/leads/ops";

type P = { id: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Full lead: scores + evidence, timeline, pre-form engagement from rollups. Contact masked for viewers. */
export const GET = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Lead");
  const lead = await tx([auth.tenantId], (q) => leadDetail(q, auth.tenantId, params.id, { mask: (auth.tenantRole ?? "viewer") === "viewer" }));
  if (!lead) throw notFound("Lead");
  return lead;
});

const Patch = z.object({
  status: z.enum(STATUSES).optional(),
  dealerId: z.string().uuid().optional(),
  autoRoute: z.boolean().optional(),
  note: z.string().trim().min(1).max(1000).optional(),
});

/** Status moves (board drag-drop / "Move to…"), dealer reassignment, notes. Won/Lost go through /outcome. */
export const PATCH = tenantRoute<P>(async ({ auth, req, params }) => {
  if (!UUID.test(params.id)) throw notFound("Lead");
  const input = await body(req, Patch);
  if (!input.status && !input.dealerId && !input.autoRoute && !input.note) throw bad("Nothing to change");
  try {
    const r = await tx([auth.tenantId], (q) => updateLead(q, auth.tenantId, params.id, input, auth.email));
    if (!r) throw notFound("Lead");
    return r;
  } catch (e) {
    if (e instanceof LeadOpError) throw bad(e.message, e.hint);
    throw e;
  }
}, { allow: ["dealer_ops", "analyst"] });
