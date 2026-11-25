import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { selfOrigin } from "@/server/ingest/net";

/**
 * GET /api/outcomes/webhook — setup details for the DMS/CRM outcome webhook: URL, signing header,
 * a sample payload and a curl example. ?reveal=1 (admins) also returns the signing secret (audited).
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const reveal = req.nextUrl.searchParams.get("reveal") === "1" && auth.tenantRole === "admin";
  const t = await tx([auth.tenantId], async (q) => {
    const r = await q.one<{ public_key: string; webhook_secret: string }>(`select public_key, webhook_secret from tenants where id = $1`, [auth.tenantId]);
    if (r && reveal) await audit(q, auth, auth.tenantId, "outcomes.webhook_secret_view", "webhook_secret");
    return r;
  });
  if (!t) throw notFound("Brand");
  const url = `${selfOrigin(req)}/api/outcomes/ingest?key=${t.public_key}`;
  const sample = [
    { external_id: "DMS-INV-100231", phone: "+919876543210", dealer_ref: "Voltra Pune Central", status: "won", price: 134500, closed_at: "2026-09-12T11:30:00+05:30", delivered_on: "2026-09-15" },
    { external_id: "DMS-ENQ-88412", email: "asha@example.com", status: "lost", lost_reason: "Bought competitor", closed_at: "2026-09-10" },
    { external_id: "CRM-7781", lead_id: "00000000-0000-0000-0000-000000000000", status: "won", price_band: "₹1.2–1.5L" },
  ];
  const secretVar = reveal ? t.webhook_secret : "<webhook secret>";
  const curl = [
    `BODY='${JSON.stringify(sample.slice(0, 1))}'`,
    `SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac '${secretVar}' | sed 's/^.* //')`,
    `curl -X POST '${url}' -H 'content-type: application/json' -H "x-audience-signature: sha256=$SIG" --data "$BODY"`,
  ].join("\n");
  return {
    url,
    publicKey: t.public_key,
    signatureHeader: "x-audience-signature: sha256=<hex HMAC-SHA256 of the exact raw body, keyed with the webhook secret>",
    secret: reveal ? t.webhook_secret : null,
    secretHint: `${t.webhook_secret.slice(0, 4)}••••${t.webhook_secret.slice(-2)}`,
    canReveal: auth.tenantRole === "admin",
    maxBatch: 500,
    fields: [
      { name: "external_id", required: true, note: "Your DMS/CRM id for this deal — re-sending it is a no-op" },
      { name: "status", required: true, note: "won or lost" },
      { name: "lead_id | phone | email", required: true, note: "At least one. Phone/email are normalised and matched via SHA-256; phone_sha256 / email_sha256 also accepted" },
      { name: "dealer_ref", required: false, note: "Dealer id, name or email — breaks ties between leads" },
      { name: "price | price_band", required: false, note: "Won only. A price (₹) is mapped onto your price bands" },
      { name: "lost_reason", required: false, note: "Lost only" },
      { name: "closed_at", required: false, note: "ISO date/time the deal closed — sets time-to-close" },
      { name: "delivered_on", required: false, note: "YYYY-MM-DD" },
    ],
    sample,
    curl,
    response: { summary: { received: 3, matched: 2, unmatched: 1, duplicate: 0, invalid: 0, error: 0 }, results: [{ index: 0, externalId: "DMS-INV-100231", result: "matched", leadId: "…", matchedBy: "phone" }] },
  };
});
