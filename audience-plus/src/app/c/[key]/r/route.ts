import type { NextRequest } from "next/server";
import { loadConfig } from "@/server/ingest/tenant";
import { anonFromCookie, collectorOptions, collectorPrelude, sessionFromCookie } from "@/server/ingest/route-kit";
import { BodyTooLarge, acceptableContentType, clientIp, json, jsonError, rateLimit, readBody } from "@/server/ingest/net";
import { REPLAY_MAX_BYTES, ReplayBody, storeReplayChunk } from "@/server/behaviour/replay";

/**
 * POST /c/[key]/r — one session-replay chunk (rrweb events, masked in the browser, re-scrubbed here).
 * Only for visitors with live analytics + experience grants, in a session the SDK sampled, while the
 * brand's replay sample rate is above zero. ≤256KB per chunk. Idempotent on (session, seq).
 * 202 { ok, stored } or 202 { ok: false, reason }.
 */

type P = { params: Promise<{ key: string }> };

export async function POST(req: NextRequest, { params }: P) {
  const { key } = await params;
  const pre = await collectorPrelude(req, key);
  if (!pre.ok) return pre.res;
  const { tenant, cors } = pre;
  if (!acceptableContentType(req)) return jsonError(415, "unsupported_media_type", "Send application/json or text/plain", cors);
  // A replay chunk costs more of the shared budget than an event batch.
  const wait = rateLimit(`bx|${clientIp(req)}|${tenant.id}`, 4);
  if (wait) return jsonError(429, "rate_limited", "Too many requests", { ...cors, "retry-after": String(wait) });

  let data: unknown;
  try {
    data = JSON.parse((await readBody(req, REPLAY_MAX_BYTES)) || "null");
  } catch (e) {
    if (e instanceof BodyTooLarge) return jsonError(413, "payload_too_large", "Replay chunk exceeds 256KB — flush more often", cors);
    return jsonError(400, "bad_json", "Body is not valid JSON", cors);
  }
  const input = ReplayBody.safeParse(data);
  if (!input.success) return jsonError(400, "bad_chunk", `Invalid chunk: ${input.error.issues[0]?.path.join(".") || "body"} ${input.error.issues[0]?.message ?? ""}`.trim(), cors);
  try {
    const cfg = await loadConfig(tenant);
    const r = await storeReplayChunk({ tenant, cfg, anonId: anonFromCookie(req), session: sessionFromCookie(req), ua: req.headers.get("user-agent") || "" }, input.data);
    return json(r, 202, cors);
  } catch (e) {
    console.error("[behaviour] replay chunk failed:", e);
    return jsonError(500, "internal", "Could not store the recording chunk — retry later", { ...cors, "retry-after": "15" });
  }
}

export async function OPTIONS(req: NextRequest, { params }: P) {
  return collectorOptions(req, (await params).key, "POST, OPTIONS");
}
