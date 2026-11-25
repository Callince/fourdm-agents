import type { NextRequest } from "next/server";
import { resolveTenant } from "@/server/ingest/tenant";
import { sdkBundle } from "@/server/ingest/sdk";
import { hostname, requestHost, selfOrigin } from "@/server/ingest/net";

/**
 * GET /s/[key]/sdk.js — the tenant's SDK. JavaScript content type, strong ETag (304 on match),
 * five-minute public cache. The script derives its endpoint from its own src, so it works the same
 * from the app origin and from the brand's CNAME (id.brand.com).
 */

type P = { params: Promise<{ key: string }> };

export async function GET(req: NextRequest, { params }: P) {
  const { key } = await params;
  const r = await resolveTenant(key, hostname(requestHost(req)));
  const js = { "content-type": "application/javascript; charset=utf-8", "x-content-type-options": "nosniff" };
  if ("error" in r) {
    return new Response(`/* Audience+: ${r.error === "host_mismatch" ? "this key does not belong to this domain" : "unknown site key"} */\n`, {
      status: 404,
      headers: { ...js, "cache-control": "no-store" },
    });
  }
  let bundle: { body: string; etag: string };
  try {
    bundle = sdkBundle(r.tenant.publicKey, selfOrigin(req));
  } catch (e) {
    console.error("[ingest] sdk build failed:", e);
    return new Response("/* Audience+: SDK temporarily unavailable */\n", { status: 503, headers: { ...js, "cache-control": "no-store", "retry-after": "30" } });
  }
  const headers = {
    ...js,
    etag: bundle.etag,
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
    vary: "Accept-Encoding",
  };
  const inm = req.headers.get("if-none-match");
  if (inm && inm.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(bundle.etag)) return new Response(null, { status: 304, headers });
  return new Response(bundle.body, { status: 200, headers });
}
