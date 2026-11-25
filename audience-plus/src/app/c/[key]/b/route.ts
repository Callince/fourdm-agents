import type { NextRequest } from "next/server";
import { loadConfig } from "@/server/ingest/tenant";
import { anonFromCookie, collectorOptions, collectorPrelude, sessionFromCookie } from "@/server/ingest/route-kit";
import { BodyTooLarge, acceptableContentType, clientIp, json, jsonError, rateLimit, readBody } from "@/server/ingest/net";
import { BehaviourBody, processBehaviour } from "@/server/behaviour/ingest";

/**
 * POST /c/[key]/b — Experience analytics batch for one page view (clicks with element + offset,
 * frustration signals, section attention, field timing, scroll, web vitals, a sparse pointer grid).
 * ≤64KB, text/plain or JSON. The consented tier needs live analytics + experience grants (checked
 * server-side); the anonymous tier writes day-level counters only and ignores cookies.
 * Never sets cookies. 202 { tier, accepted, dropped, reason? }.
 */

type P = { params: Promise<{ key: string }> };

export async function POST(req: NextRequest, { params }: P) {
  const { key } = await params;
  const pre = await collectorPrelude(req, key);
  if (!pre.ok) return pre.res;
  const { tenant, cors } = pre;
  if (!acceptableContentType(req)) return jsonError(415, "unsupported_media_type", "Send application/json or text/plain", cors);
  const wait = rateLimit(`bx|${clientIp(req)}|${tenant.id}`);
  if (wait) return jsonError(429, "rate_limited", "Too many requests", { ...cors, "retry-after": String(wait) });

  let data: unknown;
  try {
    data = JSON.parse((await readBody(req)) || "null");
  } catch (e) {
    if (e instanceof BodyTooLarge) return jsonError(413, "payload_too_large", "Body exceeds 64KB — send smaller batches", cors);
    return jsonError(400, "bad_json", "Body is not valid JSON", cors);
  }
  const input = BehaviourBody.safeParse(data);
  if (!input.success) return jsonError(400, "bad_batch", `Invalid batch: ${input.error.issues[0]?.path.join(".") || "body"} ${input.error.issues[0]?.message ?? ""}`.trim(), cors);

  try {
    const cfg = await loadConfig(tenant);
    const anon = input.data.tier === "anon";
    const r = await processBehaviour(
      { tenant, cfg, anonId: anon ? null : anonFromCookie(req), session: anon ? null : sessionFromCookie(req), ua: req.headers.get("user-agent") || "" },
      input.data,
    );
    return json(r, 202, cors);
  } catch (e) {
    console.error("[behaviour] batch failed:", e);
    return jsonError(500, "internal", "Could not store behaviour — retry later", { ...cors, "retry-after": "10" });
  }
}

export async function OPTIONS(req: NextRequest, { params }: P) {
  return collectorOptions(req, (await params).key, "POST, OPTIONS");
}
