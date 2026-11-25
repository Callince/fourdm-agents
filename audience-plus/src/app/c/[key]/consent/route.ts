import type { NextRequest } from "next/server";
import { ConsentBody, ConsentVersionError, recordConsent } from "@/server/ingest/collector";
import { loadConfig } from "@/server/ingest/tenant";
import { anonFromCookie, collectorOptions, collectorPrelude, idCookie, sessionCookie, sessionFromCookie } from "@/server/ingest/route-kit";
import { BodyTooLarge, acceptableContentType, clientIp, json, jsonError, rateLimit, readBody } from "@/server/ingest/net";

/**
 * POST /c/[key]/consent — { notice_version, choices: { analytics, marketing, lead_followup }, source? }
 * Records one consent_records row per purpose. Granting analytics mints the durable first-party
 * id (_aud_id, HttpOnly, 400 days) via Set-Cookie; refusing/withdrawing it deletes the cookie.
 * 200 { ok, consent, notice_version, identified }.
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

  let data: unknown;
  try {
    data = JSON.parse((await readBody(req, 8 * 1024)) || "null");
  } catch (e) {
    if (e instanceof BodyTooLarge) return jsonError(413, "payload_too_large", "Body exceeds 8KB", cors);
    return jsonError(400, "bad_json", "Body is not valid JSON", cors);
  }
  const input = ConsentBody.safeParse(data);
  if (!input.success) return jsonError(422, "validation_failed", `${input.error.issues[0]?.path.join(".") || "body"}: ${input.error.issues[0]?.message ?? "invalid"}`, cors);

  try {
    const cfg = await loadConfig(tenant);
    const hadId = anonFromCookie(req);
    const r = await recordConsent({ tenant, cfg, anonId: hadId, session: sessionFromCookie(req) }, input.data);
    const cookies = [sessionCookie(req, tenant, r.session)];
    if (r.anonId) cookies.push(idCookie(req, tenant, r.anonId));
    else if (r.clearId) cookies.push(idCookie(req, tenant, null));
    return json({ ok: true, consent: input.data.choices, notice_version: input.data.notice_version, current_notice_version: r.noticeVersion, identified: !!r.anonId }, 200, cors, cookies);
  } catch (e) {
    if (e instanceof ConsentVersionError) return jsonError(409, "unknown_notice_version", e.message, cors);
    console.error("[ingest] consent failed:", e);
    return jsonError(500, "internal", "Could not record consent — retry", cors);
  }
}

export async function OPTIONS(req: NextRequest, { params }: P) {
  return collectorOptions(req, (await params).key, "POST, OPTIONS");
}
