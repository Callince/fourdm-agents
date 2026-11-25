import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { resolveTenant } from "@/server/ingest/tenant";
import { hostname, requestHost } from "@/server/ingest/net";

/**
 * GET /s/[key]/rec.js — the session recorder (vendored @rrweb/record, MIT). The main SDK loads it
 * lazily, and only for a sampled session whose visitor granted analytics + experience consent, so
 * pages that are not recorded never download it. Wrapped so a host page's AMD/CommonJS globals
 * can't capture it: it always lands on window.rrwebRecord.
 */

type P = { params: Promise<{ key: string }> };
const g = globalThis as unknown as { __apRec?: { body: string; etag: string } };

function bundle() {
  if (g.__apRec) return g.__apRec;
  const src = fs.readFileSync(path.join(process.cwd(), "src/sdk/vendor/rrweb-record.min.js"), "utf8");
  const body = `;(function(){var module,exports,define;\n${src}\n}).call(window);\n`;
  return (g.__apRec = { body, etag: `"${crypto.createHash("sha1").update(body).digest("hex").slice(0, 24)}"` });
}

export async function GET(req: NextRequest, { params }: P) {
  const { key } = await params;
  const r = await resolveTenant(key, hostname(requestHost(req)));
  const js = { "content-type": "application/javascript; charset=utf-8", "x-content-type-options": "nosniff" };
  if ("error" in r) return new Response("/* Audience+: unknown site key */\n", { status: 404, headers: { ...js, "cache-control": "no-store" } });
  let b: { body: string; etag: string };
  try {
    b = bundle();
  } catch (e) {
    console.error("[behaviour] recorder bundle missing:", e);
    return new Response("/* Audience+: recorder unavailable */\n", { status: 503, headers: { ...js, "cache-control": "no-store", "retry-after": "60" } });
  }
  const headers = { ...js, etag: b.etag, "cache-control": "public, max-age=86400", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  const inm = req.headers.get("if-none-match");
  if (inm && inm.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(b.etag)) return new Response(null, { status: 304, headers });
  return new Response(b.body, { status: 200, headers });
}
