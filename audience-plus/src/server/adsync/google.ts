import "server-only";
import { call, PlatformError, RequestLog } from "./http";
import { chunk, type HashedRow } from "./identifiers";
import type { Secret } from "@/server/vault";

/**
 * Google Ads Customer Match over the REST interface.
 *   token refresh → find/create CRM user list (CONTACT_INFO) → OfflineUserDataJob
 *   (:create → :addOperations in ≤10k batches, removeAll first on a re-sync → :run).
 * The job runs asynchronously at Google (often hours). Match rate is Google's own
 * user_list.match_rate_percentage when it reports one; otherwise it stays unknown.
 */

export type UploadCtx = { log: RequestLog; secret: Secret; audienceName: string; description: string; externalId: string | null; rows: HashedRow[] };
export type UploadResult = { externalId: string; uploaded: number; received: number | null; invalid: number | null; matchRate: number | null; notes: string[] };

const BATCH = 10_000;
const digits = (s: string | undefined) => (s ?? "").replace(/\D/g, "");

export function googleConfig(secret: Secret) {
  const missing = ["client_id", "client_secret", "refresh_token", "customer_id"].filter((k) => !secret[k]?.trim());
  if (missing.length) throw new PlatformError(`Google Ads credential is missing: ${missing.join(", ")}`, null, "Complete it in Settings → Credentials → Google Ads.");
  // The legacy Google Ads API still wants the retired developer-token header on every call, so
  // this one route can't run without a token someone already had. Nothing to apply for: Google
  // retired developer tokens on 9 September 2026, and closed this route to new Customer Match
  // integrations on 1 April 2026. Say so, and name the routes that do work.
  if (!secret.developer_token?.trim())
    throw new PlatformError(
      "This older Google Ads API route needs a developer token, and none is saved",
      null,
      "Nothing to apply for — Google retired developer tokens on 9 September 2026, and closed Google Ads API Customer Match to new integrations on 1 April 2026. Switch this brand to Connections → Google Data Manager (a service-account key), the file export, or Windsor.ai.",
    );
  const version = (secret.api_version?.trim() || "v21").replace(/^(\d)/, "v$1");
  return {
    cid: digits(secret.customer_id),
    loginCid: digits(secret.login_customer_id) || undefined,
    base: `https://googleads.googleapis.com/${version}`,
    version,
  };
}

export async function googleToken(log: RequestLog, secret: Secret): Promise<string> {
  const r = await call<{ access_token?: string; error?: string; error_description?: string }>(log, "POST", "https://oauth2.googleapis.com/token", {
    form: { client_id: secret.client_id, client_secret: secret.client_secret, refresh_token: secret.refresh_token, grant_type: "refresh_token" },
  });
  if (!r.ok || !r.json?.access_token) {
    const why = r.json?.error === "invalid_grant" ? "the refresh token was revoked or expired" : r.json?.error_description || r.json?.error || `HTTP ${r.status}`;
    throw new PlatformError(`Google OAuth token refresh failed: ${why}`, r.status, "Generate a new refresh token (with the adwords scope) and update Settings → Credentials → Google Ads.");
  }
  return r.json.access_token;
}

type GErr = { error?: { code?: number; message?: string; status?: string; details?: { errors?: { message?: string; errorCode?: Record<string, string>; location?: unknown }[] }[] } };

function gErr(what: string, status: number, j: GErr): PlatformError {
  const errs = (j?.error?.details ?? []).flatMap((d) => d.errors ?? []);
  const codes = errs.map((e) => Object.values(e.errorCode ?? {})[0]).filter(Boolean);
  const msg = errs.map((e) => e.message).filter(Boolean).slice(0, 3).join("; ") || j?.error?.message || `HTTP ${status}`;
  let hint = "Check the Google Ads credential and account access in Settings → Credentials.";
  if (codes.includes("DEVELOPER_TOKEN_NOT_APPROVED") || /developer token/i.test(msg)) hint = "Google's wording is out of date: since 9 September 2026 this is the Cloud project's API access level, not your token, and Customer Match on this API has been closed to new integrations since 1 April 2026. Switch to Connections → Google Data Manager, the file export, or Windsor.ai.";
  else if (codes.includes("USER_PERMISSION_DENIED") || status === 403) hint = "The OAuth user can't access this customer ID. If access is through a manager account, set its ID as Manager (MCC) ID.";
  else if (codes.some((c) => /CUSTOMER_NOT_ALLOWLISTED|TERMS|POLICY/i.test(c))) hint = "This account isn't eligible for Customer Match yet (policy / terms). Check Audience manager in Google Ads.";
  else if (status === 404) hint = "The API version in the credential may be sunset — set API version to a current one (e.g. v21).";
  return new PlatformError(`Google Ads ${what} failed: ${msg}${codes.length ? ` [${codes.slice(0, 3).join(", ")}]` : ""}`, status, hint, j);
}

function headers(token: string, secret: Secret, loginCid?: string) {
  return { authorization: `Bearer ${token}`, "developer-token": secret.developer_token ?? "", ...(loginCid ? { "login-customer-id": loginCid } : {}) };
}

async function findList(log: RequestLog, base: string, cid: string, h: Record<string, string>, name: string): Promise<string | null> {
  const query = `SELECT user_list.resource_name FROM user_list WHERE user_list.name = '${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  const r = await call<{ results?: { userList?: { resourceName?: string } }[] } & GErr>(log, "POST", `${base}/customers/${cid}/googleAds:search`, { headers: h, json: { query } });
  if (!r.ok) throw gErr("user list lookup", r.status, r.json);
  return r.json?.results?.[0]?.userList?.resourceName ?? null;
}

async function listStats(log: RequestLog, base: string, cid: string, h: Record<string, string>, rn: string) {
  const query = `SELECT user_list.size_for_search, user_list.size_for_display, user_list.match_rate_percentage FROM user_list WHERE user_list.resource_name = '${rn}'`;
  const r = await call<{ results?: { userList?: { sizeForSearch?: string; sizeForDisplay?: string; matchRatePercentage?: number } }[] } & GErr>(log, "POST", `${base}/customers/${cid}/googleAds:search`, { headers: h, json: { query } });
  if (!r.ok) return null; // stats are best-effort; the upload itself already succeeded
  return r.json?.results?.[0]?.userList ?? null;
}

export async function uploadGoogle(ctx: UploadCtx): Promise<UploadResult> {
  const { log, secret } = ctx;
  const cfg = googleConfig(secret);
  const token = await googleToken(log, secret);
  const h = headers(token, secret, cfg.loginCid);
  const notes: string[] = [];

  // 1 ── user list
  let rn = ctx.externalId && ctx.externalId.startsWith(`customers/${cfg.cid}/userLists/`) ? ctx.externalId : null;
  const existed = !!rn || !!(rn = await findList(log, cfg.base, cfg.cid, h, ctx.audienceName));
  if (!rn) {
    const r = await call<{ results?: { resourceName?: string }[] } & GErr>(log, "POST", `${cfg.base}/customers/${cfg.cid}/userLists:mutate`, {
      headers: h,
      json: {
        operations: [
          {
            create: {
              name: ctx.audienceName,
              description: ctx.description.slice(0, 250),
              membershipLifeSpan: 540,
              crmBasedUserList: { uploadKeyType: "CONTACT_INFO", dataSourceType: "FIRST_PARTY" },
            },
          },
        ],
      },
    });
    if (!r.ok || !r.json?.results?.[0]?.resourceName) throw gErr("user list create", r.status, r.json);
    rn = r.json.results[0].resourceName!;
    notes.push(`Created Customer Match list ${rn}`);
  }

  // 2 ── offline user data job
  const job = await call<{ resourceName?: string } & GErr>(log, "POST", `${cfg.base}/customers/${cfg.cid}/offlineUserDataJobs:create`, {
    headers: h,
    json: {
      job: {
        type: "CUSTOMER_MATCH_USER_LIST",
        customerMatchUserListMetadata: { userList: rn, consent: { adUserData: "GRANTED", adPersonalization: "GRANTED" } },
      },
    },
  });
  if (!job.ok || !job.json?.resourceName) throw gErr("offline job create", job.status, job.json);
  const jobRn = job.json.resourceName;

  // 3 ── operations (replace semantics on a re-sync: removeAll must be the first operation)
  const ops = ctx.rows.map((r) => ({
    create: { userIdentifiers: [...(r.email ? [{ hashedEmail: r.email }] : []), ...(r.phone ? [{ hashedPhoneNumber: r.phone }] : [])] },
  }));
  const all: unknown[] = existed ? [{ removeAll: true }, ...ops] : ops;
  if (existed) notes.push("Re-sync: list membership replaced (removeAll + fresh upload)");
  const batches = chunk(all, BATCH);
  let failed = new Set<number>();
  let offset = 0;
  for (const [bi, b] of batches.entries()) {
    const r = await call<{ partialFailureError?: { message?: string; details?: { errors?: { location?: { fieldPathElements?: { fieldName?: string; index?: number }[] }; message?: string }[] }[] } } & GErr>(
      log,
      "POST",
      `${cfg.base}/${jobRn}:addOperations`,
      { headers: h, json: { enablePartialFailure: true, operations: b }, timeoutMs: 120_000 },
    );
    if (!r.ok) throw gErr(`addOperations (batch ${bi + 1}/${batches.length})`, r.status, r.json);
    const pf = r.json?.partialFailureError;
    if (pf) {
      for (const e of (pf.details ?? []).flatMap((d) => d.errors ?? [])) {
        const idx = e.location?.fieldPathElements?.find((f) => f.fieldName === "operations")?.index;
        if (typeof idx === "number") failed.add(offset + idx);
      }
      if (!failed.size) failed = new Set([-1]);
      notes.push(`Batch ${bi + 1}: partial failure — ${String(pf.message ?? "").slice(0, 200)}`);
    }
    offset += b.length;
  }

  // 4 ── run (asynchronous at Google)
  const run = await call<GErr>(log, "POST", `${cfg.base}/${jobRn}:run`, { headers: h, json: {} });
  if (!run.ok) throw gErr("offline job run", run.status, run.json);
  notes.push(`Job ${jobRn.split("/").pop()} running at Google — matching usually takes 6–48h`);

  // 5 ── Google's own match rate / size, if it reports them yet
  const st = await listStats(log, cfg.base, cfg.cid, h, rn);
  const mr = typeof st?.matchRatePercentage === "number" && st.matchRatePercentage > 0 ? st.matchRatePercentage / 100 : null;
  if (st?.sizeForSearch) notes.push(`Google reports list size for Search ≈ ${st.sizeForSearch}`);
  if (mr === null) notes.push("Match rate not reported by Google yet — shown as unknown");

  const invalid = failed.has(-1) ? null : failed.size;
  return { externalId: rn, uploaded: ctx.rows.length - (invalid ?? 0), received: ctx.rows.length, invalid, matchRate: mr, notes };
}

export async function testGoogleCreds(secret: Secret): Promise<{ ok: boolean; message: string }> {
  const log = new RequestLog();
  const cfg = googleConfig(secret);
  const token = await googleToken(log, secret);
  const r = await call<{ resourceNames?: string[] } & GErr>(log, "GET", `${cfg.base}/customers:listAccessibleCustomers`, { headers: headers(token, secret) });
  if (!r.ok) throw gErr("listAccessibleCustomers", r.status, r.json);
  const ids = (r.json?.resourceNames ?? []).map((x) => x.split("/").pop());
  const reach = ids.includes(cfg.cid) || (cfg.loginCid && ids.includes(cfg.loginCid));
  return {
    ok: !!reach,
    message: reach
      ? `Connected (${cfg.version}). Token refresh OK; ${ids.length} accessible customer(s) including ${cfg.loginCid && !ids.includes(cfg.cid) ? `manager ${cfg.loginCid}` : cfg.cid}.`
      : `Token refresh OK, but customer ${cfg.cid} isn't among the ${ids.length} accessible customer(s)${ids.length ? ` (${ids.slice(0, 5).join(", ")})` : ""}. Set the Manager (MCC) ID if access is via a manager account.`,
  };
}
