import { z } from "zod";
import { tenantRoute, body, query, bad } from "@/server/http";
import { tx } from "@/server/db";
import { boardLeads } from "@/server/leads/queries";
import { createLead, LeadInputError } from "@/server/leads/intake";

/** Board data (lightweight cards). ?status=a,b&band=hot,warm&dealer=<id>|none&q=&since=ISO */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = query(req);
  const items = await tx([auth.tenantId], (q) => boardLeads(q, auth.tenantId, { status: p.status, band: p.band, dealer: p.dealer, q: p.q, since: p.since }));
  return { items, serverTime: new Date().toISOString() };
});

const Create = z.object({
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(200).optional(),
  city: z.string().trim().max(80).optional(),
  region: z.string().trim().max(80).optional(),
  pincode: z.string().trim().max(10).optional(),
  productInterest: z.string().trim().max(120).optional(),
  message: z.string().max(2000).optional(),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").nullish(),
  source: z.enum(["manual", "walk_in", "phone", "whatsapp", "ivr", "web_form", "event"]).default("manual"),
  anonId: z.string().max(120).nullish(),
  consentLeadFollowup: z.boolean().default(true),
});

/** Manual entry (showroom walk-in, phone call) — same intake path as web forms and webhooks. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Create);
  if (!input.phone && !input.email) throw bad("Add a phone number or an email", "Dealers need a way to reach the person.", { phone: "Phone or email is required" });
  try {
    return await createLead(auth.tenantId, { ...input, actor: auth.email });
  } catch (e) {
    if (e instanceof LeadInputError) throw bad(e.message, undefined, e.field ? { [e.field]: e.message } : undefined);
    throw e;
  }
}, { allow: ["dealer_ops", "analyst"] });
