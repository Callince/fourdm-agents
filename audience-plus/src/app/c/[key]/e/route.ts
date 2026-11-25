import type { NextRequest } from "next/server";
import { EnvelopeSchema, MAX_EVENTS, processBatch } from "@/server/ingest/collector";
import { loadConfig } from "@/server/ingest/tenant";
import { anonFromCookie, collectorOptions, collectorPrelude, idCookie, sessionCookie, sessionFromCookie } from "@/server/ingest/route-kit";
import { BodyTooLarge, acceptableContentType, clientIp, json, jsonError, rateLimit, readBody, requestHost } from "@/server/ingest/net";

/**
 * POST /c/[key]/e — event batch. Accepts application/json and text/plain (sendBeacon, and the SDK
 * uses it for fetch too so no preflight is needed). ≤100 events, ≤64KB. Idempotent on event_id.
 * 202 { accepted, duplicates, dropped, reasons, lead? }.
 * Cookies are set here, server-side: _aud_s (session, always) and a refreshed _aud_id
 * (identity, only while analytics consent stands; cleared if the grant was withdrawn).
 */

type P = { params: Promise<{ key: string }> };

export async function POST(req: NextRequest, { params }: P) {
  const { key } = await params;
  const pre = await collectorPrelude(req, key);
  if (!pre.ok) return pre.res;
  const { tenant, cors } = pre;

  if (!acceptableContentType(req)) return jsonError(415, "unsupported_media_type", "Send application/json or text/plain", cors);

  const wait = rateLimit(`${clientIp(req)}|${tenant.id}`);
  if (wait) return jsonError(429, "rate_limited", "Too many requests", { ...cors, "retry-after": String(wait) });

  let raw: string;
  try {
    raw = await readBody(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return jsonError(413, "payload_too_large", "Body exceeds 64KB — send smaller batches", cors);
    return jsonError(400, "bad_body", "Could not read the request body", cors);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw || "null");
  } catch {
    return jsonError(400, "bad_json", "Body is not valid JSON", cors);
  }
  const env = EnvelopeSchema.safeParse(data);
  if (!env.success) return jsonError(400, "bad_envelope", `Invalid batch: ${env.error.issues[0]?.path.join(".") || "body"} ${env.error.issues[0]?.message ?? ""}`.trim(), cors);
  if (env.data.events.length > MAX_EVENTS) return jsonError(413, "batch_too_large", `At most ${MAX_EVENTS} events per batch`, cors);

  try {
    const cfg = await loadConfig(tenant);
    const anonId = anonFromCookie(req);
    const r = await processBatch({ tenant, cfg, anonId, session: sessionFromCookie(req), headers: req.headers }, env.data, { selfHost: requestHost(req) });
    const cookies = [sessionCookie(req, tenant, r.session)];
    if (anonId) cookies.push(idCookie(req, tenant, r.consent ? anonId : null)); // roll the 400-day window, or clear a stale id
    const body: Record<string, unknown> = { accepted: r.accepted, duplicates: r.duplicates, dropped: r.dropped, reasons: r.reasons };
    if (r.lead) body.lead = r.lead;
    return json(body, 202, cors, cookies);
  } catch (e) {
    console.error("[ingest] batch failed:", e);
    return jsonError(500, "internal", "Could not store events — retry later", { ...cors, "retry-after": "5" });
  }
}

export async function OPTIONS(req: NextRequest, { params }: P) {
  return collectorOptions(req, (await params).key, "POST, OPTIONS");
}
