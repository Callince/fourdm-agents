import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * SDK delivery. The source is src/sdk/audience-sdk.js (readable, plain ES2019); `node --import tsx
 * scripts/ingest-build-sdk.mts` writes the minified audience-sdk.min.js next to it, which is served
 * whenever it is at least as new as the source. Each tenant gets the same code wrapped with its key.
 */

const DIR = path.join(process.cwd(), "src/sdk");
const g = globalThis as unknown as { __apSdk?: { mtime: number; code: string } };

/** Fallback when no fresh minified build exists: drop comment-only lines and indentation (string-safe). */
function strip(src: string) {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (!line || line.startsWith("//")) continue;
    if (line.startsWith("/*") && !line.includes("*/")) {
      inBlock = true;
      continue;
    }
    if (line.startsWith("/*") && line.endsWith("*/")) continue;
    out.push(line);
  }
  return out.join("\n");
}

export function sdkCode(): string {
  const src = path.join(DIR, "audience-sdk.js");
  const min = path.join(DIR, "audience-sdk.min.js");
  const sStat = fs.statSync(src);
  const mStat = fs.existsSync(min) ? fs.statSync(min) : null;
  const useMin = !!mStat && mStat.mtimeMs >= sStat.mtimeMs;
  const mtime = useMin ? mStat!.mtimeMs : sStat.mtimeMs;
  if (g.__apSdk && g.__apSdk.mtime === mtime) return g.__apSdk.code;
  const code = useMin ? fs.readFileSync(min, "utf8") : strip(fs.readFileSync(src, "utf8"));
  g.__apSdk = { mtime, code };
  return code;
}

export function sdkBundle(publicKey: string, base: string) {
  const boot = JSON.stringify({ key: publicKey, base, v: 1 }).replace(/</g, "\\u003c");
  const body =
    `/*! Audience+ SDK — first-party, consent-gated. */\n` +
    `;(function(){if(window.audience&&window.audience.__v)return;var BOOT=${boot};\n${sdkCode()}\n})();\n`;
  const etag = `"${crypto.createHash("sha1").update(body).digest("hex").slice(0, 24)}"`;
  return { body, etag };
}
