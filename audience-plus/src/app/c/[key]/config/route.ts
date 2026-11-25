import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { loadConfig, publicConfig } from "@/server/ingest/tenant";
import { collectorOptions, collectorPrelude } from "@/server/ingest/route-kit";
import { jsonError, selfOrigin } from "@/server/ingest/net";

/**
 * GET /c/[key]/config — what the SDK needs to render the notice and instrument the page:
 * enabled categories + event types, custom rules, the itemized notice (generated from exactly
 * what is enabled), banner settings and notice_version. Public, cacheable for a minute.
 */

type P = { params: Promise<{ key: string }> };

export async function GET(req: NextRequest, { params }: P) {
  const { key } = await params;
  const pre = await collectorPrelude(req, key);
  if (!pre.ok) return pre.res;
  try {
    const cfg = await loadConfig(pre.tenant);
    const body = JSON.stringify(publicConfig(pre.tenant, cfg, selfOrigin(req)));
    const etag = `"${crypto.createHash("sha1").update(body).digest("hex").slice(0, 20)}"`;
    const headers = {
      ...pre.cors,
      etag,
      "cache-control": "public, max-age=60, stale-while-revalidate=300",
      "x-content-type-options": "nosniff",
    };
    const inm = req.headers.get("if-none-match");
    if (inm && inm.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { status: 200, headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
  } catch (e) {
    console.error("[ingest] config failed:", e);
    return jsonError(500, "internal", "Could not load the site configuration", pre.cors);
  }
}

export async function OPTIONS(req: NextRequest, { params }: P) {
  const { key } = await params;
  return collectorOptions(req, key, "GET, OPTIONS");
}
