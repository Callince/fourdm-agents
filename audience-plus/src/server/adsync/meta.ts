import "server-only";
import crypto from "node:crypto";
import { call, PlatformError, RequestLog } from "./http";
import { chunk } from "./identifiers";
import type { Secret } from "@/server/vault";
import type { UploadCtx, UploadResult } from "./google";

/**
 * Meta Custom Audiences via the Graph API.
 *   create act_{id}/customaudiences (subtype CUSTOM, customer_file_source USER_PROVIDED_ONLY)
 *   first sync → POST /{audience}/users; re-sync → POST /{audience}/usersreplace
 *   both with a session (session_id, batch_seq, last_batch_flag) so multi-batch uploads are one unit.
 * Match estimate = approximate_count_lower_bound / uploaded, only when Meta reports a count.
 */

const BATCH = 10_000;
const SCHEMA = ["EMAIL_SHA256", "PHONE_SHA256"];

type GraphErr = { error?: { message?: string; type?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_user_title?: string } };

export function metaConfig(secret: Secret) {
  if (!secret.access_token?.trim() || !secret.ad_account_id?.trim())
    throw new PlatformError("Meta credential is missing the access token or ad account ID", null, "Complete it in Settings → Credentials → Meta Marketing API.");
  const version = (secret.api_version?.trim() || "v21.0").replace(/^(\d)/, "v$1");
  const acct = secret.ad_account_id.trim().replace(/^act_/, "").replace(/\D/g, "");
  if (!acct) throw new PlatformError("Meta ad account ID must look like act_1234567890", null, "Fix it in Settings → Credentials → Meta Marketing API.");
  return { base: `https://graph.facebook.com/${version}`, acct: `act_${acct}`, version, h: { authorization: `Bearer ${secret.access_token.trim()}` } };
}

function mErr(what: string, status: number, j: GraphErr): PlatformError {
  const e = j?.error ?? {};
  const msg = e.error_user_msg || e.message || `HTTP ${status}`;
  let hint = "Check the Meta credential in Settings → Credentials.";
  if (e.code === 190) hint = "The access token is invalid or expired — generate a new system-user token with ads_management.";
  else if (e.code === 200 || e.code === 10 || status === 403) hint = "The token lacks permission on this ad account — give the system user ads_management access to it.";
  else if (/terms|tos/i.test(msg) || e.error_subcode === 1870034 || e.error_subcode === 1870090)
    hint = "Accept the Custom Audience terms for this ad account: business.facebook.com/ads/manage/customaudiences/tos.";
  else if (e.code === 17 || e.code === 4 || e.code === 80003) hint = "Meta rate limit hit — the next scheduled run will retry.";
  return new PlatformError(`Meta ${what} failed: ${msg}${e.code ? ` (code ${e.code}${e.error_subcode ? `/${e.error_subcode}` : ""})` : ""}`, status, hint, j);
}

export async function uploadMeta(ctx: UploadCtx): Promise<UploadResult> {
  const { log } = ctx;
  const cfg = metaConfig(ctx.secret);
  const notes: string[] = [];

  let id = ctx.externalId && /^\d+$/.test(ctx.externalId) ? ctx.externalId : null;
  const existed = !!id;
  if (id) {
    // make sure it still exists (deleted audiences must be recreated, not silently "synced")
    const chk = await call<{ id?: string } & GraphErr>(log, "GET", `${cfg.base}/${id}?fields=id`, { headers: cfg.h });
    if (!chk.ok) {
      if (chk.status === 404 || chk.json?.error?.code === 100) {
        notes.push(`Audience ${id} no longer exists at Meta — creating a new one`);
        id = null;
      } else throw mErr("audience lookup", chk.status, chk.json);
    }
  }
  if (!id) {
    const r = await call<{ id?: string } & GraphErr>(log, "POST", `${cfg.base}/${cfg.acct}/customaudiences`, {
      headers: cfg.h,
      json: { name: ctx.audienceName, subtype: "CUSTOM", description: ctx.description.slice(0, 250), customer_file_source: "USER_PROVIDED_ONLY" },
    });
    if (!r.ok || !r.json?.id) throw mErr("custom audience create", r.status, r.json);
    id = r.json.id;
    notes.push(`Created Custom Audience ${id}`);
  }

  const replace = existed && id === ctx.externalId;
  const endpoint = replace ? "usersreplace" : "users";
  const data = ctx.rows.map((r) => [r.email ?? "", r.phone ?? ""]);
  const batches = chunk(data, BATCH);
  const sessionId = parseInt(crypto.randomBytes(6).toString("hex"), 16);
  let received = 0;
  let invalid = 0;
  for (const [i, b] of batches.entries()) {
    const r = await call<{ num_received?: number; num_invalid_entries?: number; invalid_entry_samples?: unknown } & GraphErr>(log, "POST", `${cfg.base}/${id}/${endpoint}`, {
      headers: cfg.h,
      json: {
        payload: { schema: SCHEMA, data: b },
        session: { session_id: sessionId, batch_seq: i + 1, last_batch_flag: i === batches.length - 1, estimated_num_total: data.length },
      },
      timeoutMs: 120_000,
    });
    if (!r.ok) throw mErr(`${endpoint} upload (batch ${i + 1}/${batches.length})`, r.status, r.json);
    received += Number(r.json?.num_received ?? 0);
    invalid += Number(r.json?.num_invalid_entries ?? 0);
  }
  if (replace) notes.push("Re-sync: audience replaced via usersreplace");

  const st = await call<{ approximate_count_lower_bound?: number; approximate_count_upper_bound?: number; operation_status?: { code?: number; description?: string } } & GraphErr>(
    log,
    "GET",
    `${cfg.base}/${id}?fields=approximate_count_lower_bound,approximate_count_upper_bound,operation_status`,
    { headers: cfg.h },
  );
  let matchRate: number | null = null;
  if (st.ok) {
    const lb = Number(st.json?.approximate_count_lower_bound);
    if (Number.isFinite(lb) && lb > 0 && ctx.rows.length) {
      matchRate = Math.min(1, lb / ctx.rows.length);
      notes.push(`Meta approximate audience size ≥ ${lb.toLocaleString("en-IN")} (match estimate = lower bound ÷ uploaded)`);
    } else notes.push("Meta hasn't reported an audience size yet (processing takes up to a few hours) — match rate unknown");
    if (st.json?.operation_status?.description) notes.push(`Meta status: ${st.json.operation_status.description}`);
  }
  return { externalId: id!, uploaded: received || ctx.rows.length, received, invalid, matchRate, notes };
}

export async function testMetaCreds(secret: Secret): Promise<{ ok: boolean; message: string }> {
  const log = new RequestLog();
  const cfg = metaConfig(secret);
  const me = await call<{ id?: string; name?: string } & GraphErr>(log, "GET", `${cfg.base}/me?fields=id,name`, { headers: cfg.h });
  if (!me.ok) throw mErr("token check (/me)", me.status, me.json);
  const acct = await call<{ id?: string; name?: string; account_status?: number; currency?: string } & GraphErr>(log, "GET", `${cfg.base}/${cfg.acct}?fields=id,name,account_status,currency`, {
    headers: cfg.h,
  });
  if (!acct.ok) throw mErr(`ad account read (${cfg.acct})`, acct.status, acct.json);
  const active = acct.json?.account_status === 1;
  return {
    ok: active,
    message: active
      ? `Connected as ${me.json?.name ?? me.json?.id} (${cfg.version}); ad account "${acct.json?.name}" is active.`
      : `Token works, but ad account "${acct.json?.name ?? cfg.acct}" has status ${acct.json?.account_status} (not active) — audiences can't be used until it is.`,
  };
}
