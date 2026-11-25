import type { NextRequest } from "next/server";
import { loadConfig, tenantByKey } from "@/server/ingest/tenant";
import { BodyTooLarge, clientIp, json, jsonError, rateLimit, readBody } from "@/server/ingest/net";
import {
  fetchMetaLeads, ingestWebhookItems, normalizeAds, normalizeIvr, normalizeWhatsApp, pendingMetaLeadIds, safeEqual, verifySignature,
  whatsappSecrets, type NormalizedItem,
} from "@/server/ingest/webhooks";

/**
 * Server-to-server webhooks: POST /api/ingest/webhook/{whatsapp|ivr|ads}?key=<public_key>
 *
 * Authentication (all over the RAW body, before parsing):
 *  - generic:  x-audience-signature: sha256=<hex HMAC-SHA256(webhook_secret, body)>
 *  - whatsapp: X-Hub-Signature-256 with the WhatsApp app secret when one is saved (Meta signs every delivery);
 *              otherwise the generic signature is required.
 *  - ads:      the generic signature, Meta's X-Hub-Signature-256 (app secret), or Google's `google_key`
 *              field equal to the tenant's webhook secret (Google lead forms can't sign).
 * GET with hub.mode=subscribe answers Meta's verification challenge (whatsapp, ads).
 * 200 { received, stored, duplicates, leads:[…] } — Meta retries anything that isn't 2xx.
 */

type P = { params: Promise<{ source: string }> };
const SOURCES = new Set(["whatsapp", "ivr", "ads"]);

export async function GET(req: NextRequest, { params }: P) {
  const { source } = await params;
  const sp = req.nextUrl.searchParams;
  if (!SOURCES.has(source) || source === "ivr") return jsonError(404, "not_found", "Unknown webhook source");
  const tenant = await tenantByKey(sp.get("key") ?? "");
  if (!tenant) return jsonError(404, "unknown_key", "Unknown site key");
  if (sp.get("hub.mode") !== "subscribe") return jsonError(400, "bad_request", "Expected hub.mode=subscribe");
  const token = sp.get("hub.verify_token");
  const { verifyToken } = await whatsappSecrets(tenant.id);
  if (!safeEqual(token, verifyToken) && !safeEqual(token, tenant.webhookSecret)) return jsonError(403, "forbidden", "Verify token does not match");
  return new Response(sp.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: P) {
  const { source } = await params;
  if (!SOURCES.has(source)) return jsonError(404, "not_found", "Unknown webhook source");
  const tenant = await tenantByKey(req.nextUrl.searchParams.get("key") ?? "");
  if (!tenant) return jsonError(404, "unknown_key", "Unknown site key", {});
  const wait = rateLimit(`wh|${clientIp(req)}|${tenant.id}`, 1);
  if (wait) return jsonError(429, "rate_limited", "Too many requests", { "retry-after": String(wait) });

  let raw: string;
  try {
    raw = await readBody(req, 256 * 1024);
  } catch (e) {
    if (e instanceof BodyTooLarge) return jsonError(413, "payload_too_large", "Body exceeds 256KB");
    return jsonError(400, "bad_body", "Could not read the request body");
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonError(400, "bad_json", "Body is not valid JSON");
  }

  const generic = verifySignature(tenant.webhookSecret, raw, req.headers.get("x-audience-signature"));
  let authed = generic;
  if (!authed && (source === "whatsapp" || source === "ads")) {
    const { appSecret } = await whatsappSecrets(tenant.id);
    authed = verifySignature(appSecret, raw, req.headers.get("x-hub-signature-256"));
  }
  if (!authed && source === "ads") {
    const gk = (body as { google_key?: unknown })?.google_key;
    authed = typeof gk === "string" && safeEqual(gk, tenant.webhookSecret);
  }
  if (!authed) return jsonError(401, "bad_signature", "Signature missing or invalid");

  try {
    const cfg = await loadConfig(tenant);
    let items: NormalizedItem[] = [];
    let note: string | null = null;
    if (source === "whatsapp") items = normalizeWhatsApp(body);
    else if (source === "ivr") items = normalizeIvr(body);
    else {
      items = normalizeAds(body);
      const pending = pendingMetaLeadIds(body);
      if (pending.length) {
        const f = await fetchMetaLeads(tenant.id, pending); // network call — outside any transaction
        items = items.concat(normalizeAds({ leads: f.leads }));
        note = f.error;
      }
    }
    const r = await ingestWebhookItems(tenant, cfg, items);
    return json({ ...r, ...(note ? { warning: note } : {}) }, 200);
  } catch (e) {
    console.error(`[ingest] webhook ${source} failed:`, e);
    return jsonError(500, "internal", "Could not process the webhook — it will be retried");
  }
}
