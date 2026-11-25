import { ApiError, publicRoute } from "@/server/http";
import { tenantByKey } from "@/server/ingest/tenant";
import { BodyTooLarge, clientIp, jsonError, rateLimit, readBody } from "@/server/ingest/net";
import { verifySignature } from "@/server/ingest/webhooks";
import { MAX_BATCH, ingestOutcomes } from "@/server/outcomes/match";

/**
 * DMS / CRM outcome webhook: POST /api/outcomes/ingest?key=<tenant public key>
 *   header  x-audience-signature: sha256=<hex HMAC-SHA256(webhook secret, raw body)>
 *   body    [ row, … ]  or  { outcomes: [ row, … ] }   (≤ 500 rows)
 *   row     { external_id, status: "won"|"lost", lead_id? | phone? | email? | phone_sha256? | email_sha256?,
 *             dealer_ref?, price? | price_band?, closed_at?, delivered_on?, lost_reason? }
 * 200 { summary: { received, matched, unmatched, duplicate, invalid, error }, results: [{ index, externalId, result, leadId?, matchedBy?, message? }] }
 * Idempotent on external_id: re-sending a row returns "duplicate" and writes nothing.
 */
export const POST = publicRoute(async ({ req }) => {
  const tenant = await tenantByKey(req.nextUrl.searchParams.get("key") ?? "");
  if (!tenant) throw new ApiError(404, "unknown_key", "Unknown key", "Use the brand's public key from Leads → Outcomes → DMS webhook.");
  const wait = rateLimit(`oi|${clientIp(req)}|${tenant.id}`, 5);
  if (wait) return jsonError(429, "rate_limited", "Too many requests", { "retry-after": String(wait) });
  let raw: string;
  try {
    raw = await readBody(req, 1024 * 1024);
  } catch (e) {
    if (e instanceof BodyTooLarge) throw new ApiError(413, "payload_too_large", "Body exceeds 1 MB", `Send at most ${MAX_BATCH} rows per request.`);
    throw new ApiError(400, "bad_body", "Could not read the request body");
  }
  if (!verifySignature(tenant.webhookSecret, raw, req.headers.get("x-audience-signature")))
    throw new ApiError(401, "bad_signature", "Signature missing or invalid", "x-audience-signature must be sha256=<hex HMAC-SHA256 of the exact raw body, keyed with the brand's webhook secret>.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "bad_json", "Body is not valid JSON");
  }
  const rows = Array.isArray(body) ? body : Array.isArray((body as { outcomes?: unknown })?.outcomes) ? (body as { outcomes: unknown[] }).outcomes : null;
  if (!rows) throw new ApiError(400, "bad_request", "Expected an array of outcomes or { outcomes: [...] }");
  if (!rows.length) throw new ApiError(400, "bad_request", "No outcomes in the batch");
  if (rows.length > MAX_BATCH) throw new ApiError(413, "batch_too_large", `At most ${MAX_BATCH} outcomes per request`, "Split the batch.");
  return ingestOutcomes(tenant.id, rows, { source: "webhook", actor: "dms:webhook" });
});
