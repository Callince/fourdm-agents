import "server-only";
import { call, PlatformError, RequestLog } from "./http";
import { chunk } from "./identifiers";
import type { Secret } from "@/server/vault";
import type { UploadCtx, UploadResult } from "./google";

/**
 * LinkedIn Matched Audiences (stretch, "on request"). Implemented against the versioned
 * Marketing API DMP segments endpoints with hashed emails only (SHA256_EMAIL). Without a
 * credential the destination is 'blocked'; LinkedIn requires Marketing Developer Platform
 * access for the app, so a 403 is reported with that fix.
 */

const VERSION = "202509";
const BATCH = 5_000;

export function linkedinConfig(secret: Secret) {
  if (!secret.access_token?.trim() || !secret.ad_account_id?.trim())
    throw new PlatformError("LinkedIn sync isn't set up — not yet supported without credentials (available on request)", null, "Add a LinkedIn Matched Audiences credential in Settings → Credentials, or ask us to enable it.");
  const id = secret.ad_account_id.trim().replace(/^urn:li:sponsoredAccount:/, "").replace(/\D/g, "");
  if (!id) throw new PlatformError("LinkedIn ad account ID must look like urn:li:sponsoredAccount:123 or 123", null, "Fix it in Settings → Credentials.");
  return {
    id,
    urn: `urn:li:sponsoredAccount:${id}`,
    h: { authorization: `Bearer ${secret.access_token.trim()}`, "LinkedIn-Version": VERSION, "X-Restli-Protocol-Version": "2.0.0" },
  };
}

type LiErr = { message?: string; status?: number; serviceErrorCode?: number; code?: string };
function lErr(what: string, status: number, j: LiErr): PlatformError {
  const msg = j?.message || `HTTP ${status}`;
  const hint =
    status === 401
      ? "The LinkedIn access token expired (they last 60 days) — refresh it in Settings → Credentials."
      : status === 403
        ? "The LinkedIn app needs Marketing Developer Platform / Audiences access and rw_dmp_segments scope."
        : "Check the LinkedIn credential in Settings → Credentials.";
  return new PlatformError(`LinkedIn ${what} failed: ${msg}`, status, hint, j);
}

export async function uploadLinkedIn(ctx: UploadCtx): Promise<UploadResult> {
  const { log } = ctx;
  const cfg = linkedinConfig(ctx.secret);
  const notes: string[] = ["LinkedIn sync is in beta (hashed email only)"];
  let id = ctx.externalId;
  if (!id) {
    const r = await call<LiErr>(log, "POST", "https://api.linkedin.com/rest/dmpSegments", {
      headers: cfg.h,
      json: { name: ctx.audienceName, sourcePlatform: "LIST_UPLOAD", account: cfg.urn, type: "USER", destinations: [{ destination: "LINKEDIN" }] },
    });
    if (!r.ok) throw lErr("DMP segment create", r.status, r.json);
    id = r.headers.get("x-restli-id") || r.headers.get("x-linkedin-id");
    if (!id) throw new PlatformError("LinkedIn created the segment but returned no id", r.status, "Try again; if it repeats, contact support.");
    notes.push(`Created DMP segment ${id}`);
  }
  const rows = ctx.rows.filter((r) => r.email);
  let sent = 0;
  for (const [i, b] of chunk(rows, BATCH).entries()) {
    const r = await call<LiErr>(log, "POST", `https://api.linkedin.com/rest/dmpSegments/${encodeURIComponent(id)}/users`, {
      headers: { ...cfg.h, "X-RestLi-Method": "BATCH_CREATE" },
      json: { elements: b.map((x) => ({ action: "ADD", userIds: [{ idType: "SHA256_EMAIL", idValue: x.email }] })) },
      timeoutMs: 120_000,
    });
    if (!r.ok) throw lErr(`user upload (batch ${i + 1})`, r.status, r.json);
    sent += b.length;
  }
  notes.push("LinkedIn reports matched counts only in Campaign Manager — match rate unknown");
  return { externalId: id, uploaded: sent, received: sent, invalid: null, matchRate: null, notes };
}

export async function testLinkedInCreds(secret: Secret): Promise<{ ok: boolean; message: string }> {
  const log = new RequestLog();
  const cfg = linkedinConfig(secret);
  const r = await call<{ name?: string; status?: string } & LiErr>(log, "GET", `https://api.linkedin.com/rest/adAccounts/${cfg.id}`, { headers: cfg.h });
  if (!r.ok) throw lErr("ad account read", r.status, r.json);
  return { ok: true, message: `Connected to LinkedIn ad account "${r.json?.name ?? cfg.id}" (${r.json?.status ?? "status unknown"}). Matched Audiences sync is beta.` };
}
