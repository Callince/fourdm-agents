import type { NextRequest } from "next/server";
import { publicRoute, ApiError } from "@/server/http";
import { loadConfig, tenantByKey } from "@/server/ingest/tenant";
import { BodyTooLarge, clientIp, rateLimit, readBody } from "@/server/ingest/net";
import { verifySignature } from "@/server/ingest/webhooks";
import { S2SBatch, ingestServerEvents } from "@/server/ingest/notag/events";

/**
 * POST /api/ingest/import/events?key=<public_key> — server-to-server event ingestion.
 *
 * Authentication: the same signature the other server-to-server webhooks use, over the RAW body —
 *   x-audience-signature: sha256=<hex HMAC-SHA256(brand webhook secret, body)>
 * The public key identifies the brand; the signature is what authorises the call. There is no
 * bearer token and no cookie: this endpoint is meant for a backend, not a browser.
 *
 * Body (≤256KB, ≤500 events):
 *   {
 *     "notice_version": 3,                    // optional, defaults to the brand's current notice
 *     "consent_source": "checkout, step 3",   // where the person was told what is collected
 *     "events": [{
 *       "idempotency_key": "order-8841-view",  // required; a retry with the same key changes nothing
 *       "type": "product_view",                // must be a type the brand has switched on
 *       "ts": "2026-09-20T10:04:00Z",          // optional; up to 400 days old
 *       "url": "https://brand.com/models/x",
 *       "session_id": "…",                     // optional; one per person per day is derived
 *       "payload": { "product": "Volt X" },
 *       "identity": { "phone": "+919876543210" },    // or email, or a known anon_id
 *       "consent": { "analytics": true, "marketing": false }
 *     }]
 *   }
 *
 * 200 { summary, results } — per-event `accepted | duplicate | dropped` with a reason. An event for
 * someone with no analytics consent is dropped, never stored: the gate is the same one the browser
 * collector applies, and sending consent.analytics:false wins over an older grant on record.
 * Errors use the internal API contract shape: { error: { code, message, hint, fields, requestId } }.
 */

export const POST = publicRoute(async ({ req }: { req: NextRequest }) => {
  const tenant = await tenantByKey(req.nextUrl.searchParams.get("key") ?? "");
  if (!tenant) throw new ApiError(404, "unknown_key", "Unknown site key", "Use the brand's public key from Settings → Install.");

  const wait = rateLimit(`s2s|${clientIp(req)}|${tenant.id}`, 1);
  if (wait) throw new ApiError(429, "rate_limited", "Too many requests", `Retry in ${wait}s, or send fewer, larger batches.`);

  let raw: string;
  try {
    raw = await readBody(req, 256 * 1024);
  } catch (e) {
    if (e instanceof BodyTooLarge) throw new ApiError(413, "payload_too_large", "Body exceeds 256KB", "Split the batch.");
    throw new ApiError(400, "bad_body", "Could not read the request body");
  }
  if (!verifySignature(tenant.webhookSecret, raw, req.headers.get("x-audience-signature"))) {
    throw new ApiError(401, "bad_signature", "Signature missing or invalid", "Send x-audience-signature: sha256=<hex HMAC-SHA256 of the raw body with this brand's webhook secret>.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "bad_json", "Body is not valid JSON");
  }
  // A ZodError here becomes a 422 with per-field messages, via the publicRoute wrapper.
  const batch = S2SBatch.parse(parsed);

  const cfg = await loadConfig(tenant);
  return ingestServerEvents(tenant, cfg, batch);
});
