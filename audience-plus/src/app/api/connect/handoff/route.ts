import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { buildHandoff } from "@/server/connect/handoff";
import { CONN_BY_KEY, type ConnKey } from "@/server/connect/catalog";

const Input = z.object({
  conn: z.string().max(40),
  adAccountId: z.string().max(60).optional(),
  customerId: z.string().max(40).optional(),
});

/**
 * "Ask someone else to do this" — writes the request for the brand's ad-ops person or agency:
 * exactly what to send back, where to click, and a line telling them not to send passwords.
 * Audience+ sends no email; the user copies the text or opens their own mail/WhatsApp app.
 */
export const POST = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, Input);
  if (!(v.conn in CONN_BY_KEY)) throw bad("Unknown connection", "Pick one of the connections on the board.");
  const brand = await tx([auth.tenantId], (q) => q.one<{ name: string; domain: string | null }>(`select name, domain from tenants where id = $1`, [auth.tenantId]));
  return buildHandoff({
    conn: v.conn as ConnKey,
    brandName: brand?.name ?? "our brand",
    website: brand?.domain ?? undefined,
    requesterName: auth.name,
    adAccountId: v.adAccountId,
    customerId: v.customerId,
  });
});
