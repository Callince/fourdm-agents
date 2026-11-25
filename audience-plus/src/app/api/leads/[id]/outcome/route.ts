import { z } from "zod";
import { tenantRoute, body, notFound } from "@/server/http";
import { recordOutcome } from "@/server/leads/outcomes";

type P = { id: string };

const Outcome = z.discriminatedUnion("converted", [
  z.object({ converted: z.literal(true), priceBand: z.string().trim().min(1, "Pick a price band").max(60), note: z.string().max(1000).optional() }),
  z.object({ converted: z.literal(false), lostReason: z.string().trim().min(1, "Pick a reason").max(120), note: z.string().max(1000).optional() }),
]);

/** Won/lost with price band or lost reason; time-to-close is computed from the lead's creation. Feeds the scoring model. */
export const POST = tenantRoute<P>(async ({ auth, req, params }) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.id)) throw notFound("Lead");
  const input = await body(req, Outcome);
  const r = await recordOutcome(auth.tenantId, params.id, input, auth.email);
  if (!r) throw notFound("Lead");
  return r;
}, { allow: ["dealer_ops", "analyst"] });
