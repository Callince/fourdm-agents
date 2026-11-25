import "server-only";
import { tx, type Q } from "@/server/db";
import { getCredential, type Secret } from "@/server/vault";
import { buildAudience, type AudienceCounts, type HashedRow, type Platform } from "./identifiers";
import { PlatformError, RequestLog, type LogEntry } from "./http";
import { uploadGoogle, testGoogleCreds, type UploadCtx, type UploadResult } from "./google";
import { uploadMeta, testMetaCreds } from "./meta";
import { uploadLinkedIn, testLinkedInCreds } from "./linkedin";
import { adsSettings, oauthSecret } from "@/server/oauth";
import { testWindsor, windsorKey } from "@/server/windsor";
import { buildRawAudience, uploadGoogleViaWindsor } from "./windsor-google";
import { dmActive, loadDmSetup, testDataManager, uploadGoogleViaDataManager, type DmSetup } from "./google-dm";

/**
 * Where a platform's credential comes from, per brand (Settings → Ad accounts):
 *   oauth     — a client login signed in with Google / Facebook + the brand's chosen ad account
 *   manual    — the token credential in Settings → Credentials (original path; the default)
 *   windsor   — Google only, opt-in: Customer Match via Windsor.ai actions (raw values hashed by Windsor)
 *   google_data_manager — Google only: Customer Match via Google's Data Manager API with a service account.
 *               The only route Google still supports for a new integration (the Ads API path
 *               closed to new Cloud projects on 1 April 2026), so it is checked first.
 * oauth and manual produce the SAME credential object, so the upload code is unchanged.
 */
type Source =
  | { kind: "oauth" | "manual"; secret: Secret | null; label: string; error?: string }
  | { kind: "windsor"; key: string | null; account: string | null; error?: string; label: string }
  | { kind: "google_data_manager"; dm: DmSetup; error?: string; label: string };

async function resolveSource(tenantId: string, platform: Platform): Promise<Source> {
  // One tiny query when the route is off, so nothing below changes cost or behaviour.
  if (platform === "google_ads" && (await dmActive(tenantId))) {
    const dm = await loadDmSetup(tenantId);
    return { kind: "google_data_manager", dm, error: dm.error, label: dm.label };
  }
  const ads = await adsSettings(tenantId);
  if (platform === "google_ads" && ads.google?.source === "windsor") {
    const key = await windsorKey(tenantId);
    const account = ads.google.windsorAccount ?? null;
    const error = !ads.google.windsorAck ? "The Windsor.ai Customer Match fallback hasn't been acknowledged" : !key ? "No Windsor.ai API key saved" : !account ? "No Google Ads account chosen for the Windsor.ai fallback" : undefined;
    return { kind: "windsor", key, account, error, label: `Windsor.ai · account ${account ?? "—"}` };
  }
  const src = platform === "google_ads" ? ads.google?.source : platform === "meta" ? ads.meta?.source : undefined;
  if (src === "oauth" && platform !== "linkedin") {
    try {
      const o = await oauthSecret(tenantId, platform);
      return { kind: "oauth", secret: o?.secret ?? null, label: o?.label ?? "Signed-in account", error: o ? undefined : "No signed-in account chosen for this brand" };
    } catch (e) {
      return { kind: "oauth", secret: null, label: "Signed-in account", error: (e as Error).message };
    }
  }
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, PLATFORMS[platform].credKind));
  return { kind: "manual", secret: cred?.secret ?? null, label: "Manual token credential" };
}

/**
 * One sync run: segment → hashed, consent-filtered identifiers → ad platform.
 * DB reads in one tx, network outside any tx, results written in another tx.
 * Every run writes sync_runs (counts + request log, and `via` = the source kind that produced it:
 * 'google_data_manager' | 'windsor' | 'oauth' | 'manual') and updates sync_destinations.
 * Failures are loud: status 'error' + a critical alert. Missing credentials: 'blocked' + alert.
 */

export const PLATFORMS: Record<Platform, { label: string; credKind: string; ids: string }> = {
  google_ads: { label: "Google Ads Customer Match", credKind: "google_ads", ids: "hashed email + phone" },
  meta: { label: "Meta Custom Audiences", credKind: "meta_ads", ids: "hashed email + phone" },
  linkedin: { label: "LinkedIn Matched Audiences (beta)", credKind: "linkedin_ads", ids: "hashed email" },
};

export type SyncOutcome = {
  runId: string;
  destinationId: string;
  status: "ok" | "warning" | "error" | "blocked";
  counts: AudienceCounts;
  uploaded: number;
  matchRate: number | null;
  error: string | null;
  hint: string | null;
  log: LogEntry[];
};

const running = new Set<string>();

async function upsertAlert(q: Q, tenantId: string, a: { kind: string; title: string; detail: string; key: string }) {
  await q.q(
    `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key)
     values ($1,$2,'critical',$3,$4,'/campaigns',$5)
     on conflict (tenant_id, dedupe_key) where resolved_at is null
     do update set kind = excluded.kind, title = excluded.title, detail = excluded.detail, severity = excluded.severity, created_at = now()`,
    [tenantId, a.kind, a.title, a.detail.slice(0, 1000), a.key],
  );
}

async function tenantCc(q: Q, tenantId: string): Promise<string> {
  const t = await q.one<{ settings: { default_country_code?: string } }>(`select settings from tenants where id = $1`, [tenantId]);
  return String(t?.settings?.default_country_code ?? "91").replace(/\D/g, "") || "91";
}

export async function runSync(tenantId: string, destinationId: string, opts: { trigger?: "manual" | "schedule" } = {}): Promise<SyncOutcome> {
  if (running.has(destinationId)) throw new PlatformError("A sync for this destination is already running", 409, "Wait for it to finish, then check the run history.");
  running.add(destinationId);
  const log = new RequestLog();
  try {
    // ── resolve the credential source first (its own short transactions, no network) ──
    const pre = await tx([tenantId], (q) => q.one<{ platform: Platform }>(`select platform from sync_destinations where tenant_id = $1 and id = $2`, [tenantId, destinationId]));
    if (!pre) throw new PlatformError("Sync destination not found", 404);
    const source = await resolveSource(tenantId, pre.platform);

    // ── read phase (one tx) ──
    const prep = await tx([tenantId], async (q) => {
      const d = await q.one<{ id: string; platform: Platform; segment_id: string; external_audience_id: string | null; seg_name: string; seg_desc: string | null; seg_status: string }>(
        `select d.id, d.platform, d.segment_id, d.external_audience_id, s.name seg_name, s.description seg_desc, s.status seg_status
           from sync_destinations d join segments s on s.id = d.segment_id where d.tenant_id = $1 and d.id = $2`,
        [tenantId, destinationId],
      );
      if (!d) return null;
      const cc = await tenantCc(q, tenantId);
      const raw = source.kind === "windsor" ? await buildRawAudience(q, tenantId, d.segment_id, cc) : null;
      const { rows, counts } = raw ? { rows: [] as HashedRow[], counts: raw.counts } : await buildAudience(q, tenantId, d.segment_id, d.platform, cc);
      const run = await q.one<{ id: string }>(
        `insert into sync_runs (tenant_id, destination_id, status, eligible, excluded_no_consent, excluded_no_identifier)
         values ($1,$2,'running',$3,$4,$5) returning id`,
        [tenantId, destinationId, counts.eligible, counts.excluded_no_consent, counts.excluded_no_identifier],
      );
      await q.q(`update sync_destinations set status = 'running' where id = $1`, [destinationId]);
      return { d, secret: source.kind === "windsor" || source.kind === "google_data_manager" ? null : source.secret, rows, raw: raw?.members ?? null, counts, runId: run!.id };
    });
    if (!prep) throw new PlatformError("Sync destination not found", 404);
    const { d, secret, rows, raw, counts, runId } = prep;
    log.note(`Credential source: ${source.label}`);
    log.note(
      `Segment "${d.seg_name}": ${counts.members} members → ${counts.eligible} eligible, ${counts.excluded_no_consent} excluded (no marketing consent), ` +
        `${counts.excluded_no_identifier} excluded (no hashed identifier); ${counts.uploadable} unique hashed identities${opts.trigger === "schedule" ? " · scheduled run" : ""}`,
    );

    let status: SyncOutcome["status"] = "ok";
    let error: string | null = null;
    let hint: string | null = null;
    let result: UploadResult | null = null;

    const uploadCount = source.kind === "windsor" ? (raw?.length ?? 0) : rows.length;
    if (source.error || (source.kind !== "windsor" && source.kind !== "google_data_manager" && !secret)) {
      status = "blocked";
      error = source.error ?? `No ${PLATFORMS[d.platform].label} credential connected`;
      hint =
        source.kind === "google_data_manager"
          ? (source.dm.hint ?? "Finish the Google Data Manager card in Settings → Ad accounts, then press Test.")
          : d.platform === "linkedin"
            ? "LinkedIn sync is available on request — add a LinkedIn Matched Audiences credential in Settings → Credentials."
            : source.kind === "manual"
              ? `Sign in under Settings → Ad accounts, or add a token in Settings → Credentials → ${PLATFORMS[d.platform].label}.`
              : "Finish the connection in Settings → Ad accounts, then run Test connection.";
    } else if (!uploadCount) {
      status = "warning";
      error = `Nothing to upload: 0 eligible members (${counts.excluded_no_consent} lacked marketing consent, ${counts.excluded_no_identifier} had no hashed identifier)`;
      hint = "Grow marketing consent or identified visitors in this segment; nothing was sent.";
    } else {
      // ── network phase (no tx held) ──
      const ctx: UploadCtx = {
        log,
        secret: (secret ?? {}) as Secret,
        audienceName: `Audience+ · ${d.seg_name} · ${d.segment_id.slice(0, 8)}`.slice(0, 120),
        description: d.seg_desc ?? `Synced from Audience+ segment ${d.seg_name}`,
        externalId: d.external_audience_id,
        rows: rows as HashedRow[],
      };
      try {
        if (source.kind === "google_data_manager") {
          result = await uploadGoogleViaDataManager({
            log, key: source.dm.key!, cfg: source.dm.cfg!, termsAccepted: source.dm.termsAccepted,
            tenantId, destinationId, segmentId: d.segment_id, rows: rows as HashedRow[], defaultCc: await tx([tenantId], (q) => tenantCc(q, tenantId)),
          });
        } else if (source.kind === "windsor") {
          result = await uploadGoogleViaWindsor({
            log, key: source.key!, account: source.account!, tenantId, destinationId,
            audienceName: ctx.audienceName, description: ctx.description, externalId: d.external_audience_id, members: raw ?? [],
          });
        } else result = d.platform === "google_ads" ? await uploadGoogle(ctx) : d.platform === "meta" ? await uploadMeta(ctx) : await uploadLinkedIn(ctx);
        for (const n of result.notes) log.note(n);
        if (result.invalid) log.note(`${result.invalid} identifier row(s) rejected by the platform`);
      } catch (e) {
        status = "error";
        error = (e as Error).message;
        hint = e instanceof PlatformError ? (e.hint ?? null) : "Unexpected error — check the request log below.";
        log.note(`FAILED: ${error}`);
      }
    }

    // ── write phase ──
    await tx([tenantId], async (q) => {
      await q.q(
        `update sync_runs set finished_at = now(), status = $2, uploaded = $3, received = $4, invalid = $5, match_rate = $6, error = $7, log = $8, via = $9 where id = $1`,
        [runId, status, result?.uploaded ?? 0, result?.received ?? null, result?.invalid ?? null, result?.matchRate ?? null, error ? `${error}${hint ? ` — ${hint}` : ""}` : null, JSON.stringify(log.entries), source.kind],
      );
      await q.q(
        `update sync_destinations set status = $2, last_error = $3, external_audience_id = coalesce($4, external_audience_id),
            last_sync_at = case when $2 in ('ok','warning') then now() else last_sync_at end,
            match_rate = case when $2 = 'ok' then coalesce($5, match_rate) else match_rate end,
            uploaded = case when $2 = 'ok' then $6 else uploaded end
          where id = $1`,
        [destinationId, status, error ? `${error}${hint ? ` — ${hint}` : ""}` : null, result?.externalId ?? null, result?.matchRate ?? null, result?.uploaded ?? 0],
      );
      const key = `sync:${destinationId}`;
      if (status === "error" || status === "blocked") {
        await upsertAlert(q, tenantId, {
          kind: status === "error" ? "sync_failed" : "sync_blocked",
          title: status === "error" ? `${PLATFORMS[d.platform].label} sync failed for "${d.seg_name}"` : `${PLATFORMS[d.platform].label} sync blocked for "${d.seg_name}"`,
          detail: `${error}${hint ? ` — ${hint}` : ""}`,
          key,
        });
      } else {
        await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [tenantId, key]);
      }
    });

    return { runId, destinationId, status, counts, uploaded: result?.uploaded ?? 0, matchRate: result?.matchRate ?? null, error, hint, log: log.entries };
  } finally {
    running.delete(destinationId);
  }
}

// ───────────── Test connection (Settings) ─────────────

async function withCred(tenantId: string, kind: string, label: string, fn: (s: Secret) => Promise<{ ok: boolean; message: string }>) {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, kind));
  if (!cred) return { ok: false, message: `No ${label} credential saved yet — add it in Settings → Credentials.` };
  try {
    return await fn(cred.secret);
  } catch (e) {
    const pe = e as PlatformError;
    return { ok: false, message: `${pe.message}${pe.hint ? ` — ${pe.hint}` : ""}` };
  }
}

async function testVia(tenantId: string, platform: "google_ads" | "meta") {
  const src = await resolveSource(tenantId, platform);
  if (src.kind === "google_data_manager") return testDataManager(tenantId);
  if (src.kind === "windsor") {
    if (src.error && src.error !== "No Google Ads account chosen for the Windsor.ai fallback") return { ok: false, message: src.error };
    return testWindsor(tenantId);
  }
  if (src.kind === "oauth") {
    if (!src.secret) return { ok: false, message: src.error ?? "No signed-in account chosen" };
    try {
      const r = await (platform === "google_ads" ? testGoogleCreds : testMetaCreds)(src.secret);
      return { ...r, message: `${src.label}: ${r.message}` };
    } catch (e) {
      const pe = e as PlatformError;
      return { ok: false, message: `${pe.message}${pe.hint ? ` — ${pe.hint}` : ""}` };
    }
  }
  return withCred(tenantId, PLATFORMS[platform].credKind, PLATFORMS[platform].label, platform === "google_ads" ? testGoogleCreds : testMetaCreds);
}
export const testGoogleAds = (tenantId: string) => testVia(tenantId, "google_ads");
/** The manual token credential itself (Settings → Credentials), regardless of the brand's chosen source. */
export const testGoogleAdsManual = (tenantId: string) => withCred(tenantId, "google_ads", "Google Ads", testGoogleCreds);
export const testMetaManual = (tenantId: string) => withCred(tenantId, "meta_ads", "Meta", testMetaCreds);
export const testMeta = (tenantId: string) => testVia(tenantId, "meta");
export async function testLinkedIn(tenantId: string) {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "linkedin_ads"));
  if (!cred) return { ok: false, message: "LinkedIn Matched Audiences is not yet supported — available on request. Add a credential to enable the beta." };
  return withCred(tenantId, "linkedin_ads", "LinkedIn", testLinkedInCreds);
}
