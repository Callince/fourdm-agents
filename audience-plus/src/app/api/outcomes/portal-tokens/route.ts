import { z } from "zod";
import { tenantRoute, body, bad, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { selfOrigin } from "@/server/ingest/net";
import { issuePortalToken, listPortalTokens, portalUrl, revokePortalTokens, shareText, waUrl } from "@/server/outcomes/portal";
import { getOutcomeSettings } from "@/server/outcomes/settings";

/**
 * Dealer close-out links.
 *   GET                                   → { items: [{ dealerId, name, city, phone, active, token: { id, link, expiresAt, lastUsedAt, useCount, updateCount } | null }], ttlDays }
 *   POST { dealerId, ttlDays? }           → create or rotate one dealer's link → { dealerId, link, expiresAt, rotated, waText, waUrl }
 *   POST { all: true, ttlDays? }          → create links for every active dealer that has none → { created }
 *   DELETE ?dealerId=<uuid>               → revoke → { revoked }
 */
const opts = { allow: ["dealer_ops", "analyst"] as ("dealer_ops" | "analyst")[] };

export const GET = tenantRoute(async ({ auth, req }) =>
  tx([auth.tenantId], async (q) => ({
    items: await listPortalTokens(q, auth.tenantId, selfOrigin(req)),
    ttlDays: (await getOutcomeSettings(q, auth.tenantId)).portalTtlDays,
  })), opts);

const Create = z.union([
  z.object({ dealerId: z.string().uuid("Pick a dealer"), ttlDays: z.number().int().min(1).max(365).optional() }),
  z.object({ all: z.literal(true), ttlDays: z.number().int().min(1).max(365).optional() }),
]);

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Create);
  const origin = selfOrigin(req);
  return tx([auth.tenantId], async (q) => {
    const s = await getOutcomeSettings(q, auth.tenantId);
    const ttl = input.ttlDays ?? s.portalTtlDays;
    const brand = (await q.one<{ name: string }>(`select name from tenants where id = $1`, [auth.tenantId]))?.name ?? "Brand";
    if ("all" in input) {
      const missing = (await listPortalTokens(q, auth.tenantId, origin)).filter((d) => d.active && !d.token);
      for (const d of missing) await issuePortalToken(q, auth.tenantId, d.dealerId, { ttlDays: ttl, actor: auth.email });
      await audit(q, auth, auth.tenantId, "outcomes.portal_link_bulk_create", "dealers", { created: missing.length, ttlDays: ttl });
      return { created: missing.length };
    }
    const r = await issuePortalToken(q, auth.tenantId, input.dealerId, { ttlDays: ttl, actor: auth.email });
    if (!r) throw notFound("Dealer");
    if (!r.dealer.active) throw bad(`${r.dealer.name} is inactive`, "Reactivate the dealer before sharing a close-out link.");
    await audit(q, auth, auth.tenantId, r.rotated ? "outcomes.portal_link_rotate" : "outcomes.portal_link_create", r.dealer.id, { dealer: r.dealer.name, ttlDays: ttl, tokenId: r.tokenId });
    const link = portalUrl(origin, r.token);
    const text = shareText(brand, r.dealer.name, link);
    return { dealerId: r.dealer.id, tokenId: r.tokenId, link, expiresAt: r.expiresAt, rotated: r.rotated, waText: text, waUrl: waUrl(text, r.dealer.phone) };
  });
}, opts);

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const dealerId = req.nextUrl.searchParams.get("dealerId") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(dealerId)) throw bad("Pass ?dealerId=<dealer id>");
  return tx([auth.tenantId], async (q) => {
    const n = await revokePortalTokens(q, auth.tenantId, dealerId, auth.email);
    if (!n) throw notFound("Active link for this dealer");
    await audit(q, auth, auth.tenantId, "outcomes.portal_link_revoke", dealerId, { revoked: n });
    return { revoked: n };
  });
}, opts);
