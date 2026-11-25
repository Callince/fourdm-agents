import "server-only";
import { tx, type Q } from "@/server/db";
import { getCredential, putCredential } from "@/server/vault";
import { call, PlatformError, RequestLog } from "./http";
import { assertHashedOnly, chunk, hashIdentity, sha256, type HashedRow } from "./identifiers";
import type { UploadResult } from "./google";
import { DM_SCOPE, keyToSecret, maskServiceEmail, parseServiceAccountKey, secretToKey, serviceAccountToken, type ServiceAccountKey } from "./gauth";
import { adsAccessUrl, adsAudiencesUrl, classifyGoogleFailure, cloudLibraryUrl, eligibilityNote, googleChecklist, GOOGLE_STEP_ORDER, type GoogleFailure } from "@/server/connect/google/checklist";
import { formatCustomerId } from "@/server/connect/google/ids";
import { recommendGoogleRoutes, type GoogleSignals } from "@/server/connect/google/routes";
import { CONN_BY_KEY } from "@/server/connect/catalog";
import { adsSettings } from "@/server/oauth";
import { windsorKey } from "@/server/windsor";

/**
 * Google Ads Customer Match through the **Data Manager API** — the route Google now supports.
 *
 * Why this file exists: since 1 April 2026 Google rejects OfflineUserDataJobService /
 * UserDataService Customer Match requests from any Google Cloud project that has not previously
 * sent Customer Match requests, so the Google Ads API path in ./google.ts cannot work for a new
 * setup at all. Developer tokens were also sunset on 9 September 2026 — API access level now
 * attaches to the Cloud project. The Data Manager API needs no developer token, no allowlisting
 * and no pre-production review, and it accepts service accounts, so there is no OAuth redirect
 * and no OAuth-verification review to sit through.
 *
 * What is identical to every other destination: the segment, the marketing-consent filter, the
 * counts, hashing (only SHA-256 hex digests ever leave — assertHashedOnly is the last gate),
 * the run log, alerts and status. Raw email/phone never leave this process.
 *
 * Replace semantics: Data Manager has ingest and remove but no "remove all", so — exactly like
 * the Windsor fallback — Audience+ remembers which identities it sent per destination in
 * sync_members and removes the ones that are no longer eligible on each re-sync.
 *
 * REST shapes implemented (verified against the v1 REST reference, 2026-09-20):
 *   POST https://datamanager.googleapis.com/v1/audienceMembers:ingest
 *   POST https://datamanager.googleapis.com/v1/audienceMembers:remove
 *   body { destinations[], audienceMembers[], consent, encoding, termsOfService, validateOnly }
 *   destinations[] { operatingAccount:{accountType,accountId}, loginAccount?, productDestinationId }
 *   audienceMembers[] { compositeData:{ userData:{ userIdentifiers:[{emailAddress}|{phoneNumber}] } }, consent }
 *   response { requestId, fieldWarnings[] }
 */

export const DM_BASE = "https://datamanager.googleapis.com/v1";
export const DM_INGEST = `${DM_BASE}/audienceMembers:ingest`;
export const DM_REMOVE = `${DM_BASE}/audienceMembers:remove`;
/** Documented hard limit: at most 10,000 audience members per request. */
export const DM_BATCH = 10_000;
/** An audience needs at least this many members before Google will let you target it. */
export const DM_MIN_TARGETABLE = 100;
/** The credential kind. The Connection Manager's board, re-test and smart paste look for this. */
export const DM_CRED_KIND = "google_data_manager";
/** Older spelling the Connection Manager also tolerates; read, never written. */
export const DM_CRED_KIND_ALIASES = [DM_CRED_KIND, "google_datamanager"] as const;
/** The value written to sync_destinations.via and sync_runs.via for every Data Manager run. */
export const DM_VIA = "google_data_manager";

const digits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");

export type DmConfig = { operatingAccountId: string; loginAccountId: string | null; audienceId: string };
/** `compositeData` is what Google's own example uses; `userData` is the plain form some lists want. */
export type DmShape = "composite" | "userData";

// ───────────────────────── stored setup ─────────────────────────

export type DmRow = {
  active: boolean;
  operating_account_id: string | null;
  login_account_id: string | null;
  audience_id: string | null;
  terms_ack_by: string | null;
  terms_ack_at: Date | null;
  last_test_at: Date | null;
  last_test_ok: boolean | null;
  last_test_message: string | null;
  last_request_id: string | null;
};

const EMPTY: DmRow = {
  active: false, operating_account_id: null, login_account_id: null, audience_id: null,
  terms_ack_by: null, terms_ack_at: null, last_test_at: null, last_test_ok: null, last_test_message: null, last_request_id: null,
};

export async function dmRow(q: Q, tenantId: string): Promise<DmRow> {
  const r = await q.one<DmRow>(
    `select active, operating_account_id, login_account_id, audience_id, terms_ack_by, terms_ack_at,
            last_test_at, last_test_ok, last_test_message, last_request_id
       from datamanager_config where tenant_id = $1`,
    [tenantId],
  );
  return r ?? EMPTY;
}

/** Is this brand's Google Customer Match route the Data Manager API? (Cheap; used by run.ts.) */
export async function dmActive(tenantId: string): Promise<boolean> {
  const r = await tx([tenantId], (q) => q.one<{ active: boolean }>(`select active from datamanager_config where tenant_id = $1`, [tenantId])).catch(() => null);
  return !!r?.active;
}

export type DmSetup = {
  active: boolean;
  key: ServiceAccountKey | null;
  cfg: DmConfig | null;
  termsAccepted: boolean;
  /** Human-readable reason this brand can't upload yet, or undefined when ready. */
  error?: string;
  hint?: string;
  label: string;
  row: DmRow;
};

/** Everything the upload needs, read in short transactions with no network held. */
export async function loadDmSetup(tenantId: string): Promise<DmSetup> {
  const { row, secret } = await tx([tenantId], async (q) => {
    let secret: Record<string, string> | null = null;
    // Both spellings the Connection Manager tolerates; we only ever WRITE the canonical one.
    for (const k of DM_CRED_KIND_ALIASES) {
      secret = (await getCredential(q, tenantId, k))?.secret ?? null;
      if (secret) break;
    }
    return { row: await dmRow(q, tenantId), secret };
  });
  let key: ServiceAccountKey | null = null;
  let keyError: string | undefined;
  if (secret) {
    try {
      key = secretToKey(secret);
    } catch (e) {
      keyError = (e as Error).message;
    }
  }
  const termsAccepted = !!row.terms_ack_at;
  const operating = digits(row.operating_account_id ?? secret?.operating_account_id);
  const login = digits(row.login_account_id ?? secret?.login_account_id);
  const audience = String(row.audience_id ?? secret?.audience_id ?? "").trim();
  const cfg: DmConfig | null = operating && audience ? { operatingAccountId: operating, loginAccountId: login || null, audienceId: audience } : null;

  let error: string | undefined;
  let hint: string | undefined;
  if (!key) {
    error = keyError ?? "No Google service-account key saved for the Data Manager route";
    hint = "Paste the service-account JSON key in the Google Data Manager card (Settings → Ad accounts).";
  } else if (!operating) {
    error = "No Google Ads account id saved for the Data Manager route";
    hint = "Add the Google Ads customer id (the 10 digits at the top right of Google Ads) in the Google Data Manager card.";
  } else if (!audience) {
    error = "No Customer Match audience id saved for the Data Manager route";
    hint = "In Google Ads → Tools → Audience manager, open your Customer list and copy its audience ID into the Google Data Manager card.";
  } else if (!termsAccepted) {
    error = "The Customer Match terms haven't been acknowledged for this brand";
    hint = "Tick the Customer Match terms acknowledgement in the Google Data Manager card — Google requires it on every upload.";
  }

  return {
    active: row.active,
    key,
    cfg,
    termsAccepted,
    error,
    hint,
    label: `Google Data Manager · ${maskServiceEmail(key?.client_email) ?? "no key"}${operating ? ` → Ads ${operating}` : ""}`,
    row: { ...row, operating_account_id: operating || null, login_account_id: login || null, audience_id: audience || null },
  };
}

/** Save the pasted JSON key into the vault. Returns only masked, non-secret facts. */
export async function saveDmKey(tenantId: string, rawJson: string) {
  const key = parseServiceAccountKey(rawJson);
  await tx([tenantId], async (q) => {
    // Keep any non-secret fields a previous save (or the Connection Manager's smart paste) left.
    const keep: Record<string, string> = {};
    for (const k of DM_CRED_KIND_ALIASES) {
      const prev = (await getCredential(q, tenantId, k))?.secret;
      if (!prev) continue;
      for (const f of ["audience_id", "operating_account_id", "login_account_id"]) if (prev[f]) keep[f] ??= prev[f];
    }
    await putCredential(q, tenantId, DM_CRED_KIND, { ...keyToSecret(key), ...keep }, {
      client_email_masked: maskServiceEmail(key.client_email),
      project_id: key.project_id,
      scope: DM_SCOPE,
    });
    // One canonical row: drop the older spelling if it was there.
    await q.q(`delete from credentials where tenant_id = $1 and kind <> $2 and kind = any($3::text[])`, [tenantId, DM_CRED_KIND, [...DM_CRED_KIND_ALIASES]]);
    await q.q(
      `insert into datamanager_config (tenant_id) values ($1)
       on conflict (tenant_id) do update set last_test_at = null, last_test_ok = null, last_test_message = null, updated_at = now()`,
      [tenantId],
    );
  });
  // The full client_email is returned once, because the marketer has to paste it into Google Ads.
  return { clientEmail: key.client_email, clientEmailMasked: maskServiceEmail(key.client_email), projectId: key.project_id };
}

export async function removeDmKey(tenantId: string) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from credentials where tenant_id = $1 and kind = any($2::text[])`, [tenantId, [...DM_CRED_KIND_ALIASES]]);
    await q.q(`update datamanager_config set active = false, last_test_at = null, last_test_ok = null, last_test_message = null, updated_at = now() where tenant_id = $1`, [tenantId]);
  });
  return { ok: true };
}

export type DmPatch = {
  operatingAccountId?: string;
  loginAccountId?: string | null;
  audienceId?: string;
  termsAccepted?: boolean;
  active?: boolean;
};

export async function saveDmConfig(tenantId: string, patch: DmPatch, actorEmail: string) {
  return tx([tenantId], async (q) => {
    await q.q(`insert into datamanager_config (tenant_id) values ($1) on conflict (tenant_id) do nothing`, [tenantId]);
    if (patch.operatingAccountId !== undefined) await q.q(`update datamanager_config set operating_account_id = $2, updated_at = now() where tenant_id = $1`, [tenantId, digits(patch.operatingAccountId) || null]);
    if (patch.loginAccountId !== undefined) await q.q(`update datamanager_config set login_account_id = $2, updated_at = now() where tenant_id = $1`, [tenantId, digits(patch.loginAccountId) || null]);
    if (patch.audienceId !== undefined) await q.q(`update datamanager_config set audience_id = $2, updated_at = now() where tenant_id = $1`, [tenantId, String(patch.audienceId).trim() || null]);
    if (patch.termsAccepted !== undefined)
      await q.q(`update datamanager_config set terms_ack_by = $2, terms_ack_at = $3, updated_at = now() where tenant_id = $1`, [
        tenantId,
        patch.termsAccepted ? actorEmail : null,
        patch.termsAccepted ? new Date().toISOString() : null,
      ]);
    if (patch.active !== undefined) await q.q(`update datamanager_config set active = $2, updated_at = now() where tenant_id = $1`, [tenantId, patch.active]);
    return dmRow(q, tenantId);
  });
}

/**
 * What this brand already has, for the route recommendation. Read-only, cheap, persists nothing:
 * a saved Windsor key (vault, shared config file or env), the account chosen inside Windsor, and
 * the state of the two Google credentials.
 */
export async function googleSignals(tenantId: string): Promise<GoogleSignals> {
  const [key, ads, creds] = await Promise.all([
    windsorKey(tenantId).catch(() => null),
    adsSettings(tenantId).catch(() => ({}) as Awaited<ReturnType<typeof adsSettings>>),
    tx([tenantId], (q) => q.q<{ kind: string; status: string }>(`select kind, status from credentials where tenant_id = $1 and kind = any($2::text[])`, [tenantId, ["windsor", "google_ads", ...DM_CRED_KIND_ALIASES]])).catch(() => []),
  ]);
  const by = (k: string) => creds.find((c) => c.kind === k) ?? null;
  const dm = DM_CRED_KIND_ALIASES.map((k) => by(k)).find(Boolean) ?? null;
  const manual = by("google_ads");
  return {
    windsorKey: !!key,
    windsorKeyOk: by("windsor")?.status === "ok",
    windsorAccount: ads.google?.windsorAccount ?? ads.windsor?.google_ads?.[0] ?? null,
    dmKey: !!dm,
    dmOk: dm?.status === "ok",
    manualGoogle: (manual?.status as GoogleSignals["manualGoogle"]) ?? null,
  };
}

/** The card's whole state. Never returns the private key. */
export async function dmStatus(tenantId: string) {
  const s = await loadDmSetup(tenantId);
  const signals = await googleSignals(tenantId).catch(
    (): GoogleSignals => ({ windsorKey: false, dmKey: !!s.key, dmOk: !!s.row.last_test_ok }),
  );
  const lastTest = s.row.last_test_at ? { at: s.row.last_test_at, ok: !!s.row.last_test_ok, message: s.row.last_test_message } : null;
  const failure: GoogleFailure | null = lastTest && !lastTest.ok ? classifyGoogleFailure(lastTest.message) : null;
  const checklist = googleChecklist({
    keySaved: !!s.key,
    projectId: s.key?.project_id ?? null,
    clientEmail: s.key?.client_email ?? null,
    operatingAccountId: s.row.operating_account_id,
    audienceId: s.row.audience_id,
    lastTest: lastTest ? { ok: lastTest.ok, message: lastTest.message } : null,
  });
  const route = recommendGoogleRoutes(CONN_BY_KEY.google_audiences.routes, signals);
  return {
    checklist,
    /** Which of the four steps is unfinished, or null when all four are done. */
    nextStep: checklist.find((c) => !c.done)?.key ?? null,
    failure,
    route: { lead: route.lead, headline: route.headline, next: route.next, minutes: route.minutes },
    signals,
    /** Said once, after a pass — never as a wall of warnings before one. */
    eligibility: lastTest?.ok ? eligibilityNote({ lastTestMessage: lastTest.message }) : null,
    links: {
      cloudLibrary: cloudLibraryUrl(s.key?.project_id),
      adsAccess: adsAccessUrl(s.row.operating_account_id),
      adsAudiences: adsAudiencesUrl(s.row.operating_account_id),
      serviceAccounts: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    },
    operatingAccountDisplay: s.row.operating_account_id ? formatCustomerId(s.row.operating_account_id) : null,
    loginAccountDisplay: s.row.login_account_id ? formatCustomerId(s.row.login_account_id) : null,
    active: s.active,
    keySaved: !!s.key,
    keyError: s.key ? null : (s.error ?? null),
    clientEmail: s.key?.client_email ?? null, // needed verbatim for Google Ads → Access and security
    clientEmailMasked: maskServiceEmail(s.key?.client_email) ?? null,
    projectId: s.key?.project_id ?? null,
    scope: DM_SCOPE,
    operatingAccountId: s.row.operating_account_id,
    loginAccountId: s.row.login_account_id,
    audienceId: s.row.audience_id,
    termsAccepted: s.termsAccepted,
    termsAckBy: s.row.terms_ack_by,
    termsAckAt: s.row.terms_ack_at,
    ready: !s.error,
    blocker: s.error ?? null,
    blockerHint: s.hint ?? null,
    lastTest: s.row.last_test_at ? { at: s.row.last_test_at, ok: !!s.row.last_test_ok, message: s.row.last_test_message } : null,
    lastRequestId: s.row.last_request_id,
    minTargetable: DM_MIN_TARGETABLE,
    batchSize: DM_BATCH,
  };
}

// ───────────────────────── request building ─────────────────────────

export type Consent = { adUserData: "CONSENT_GRANTED" | "CONSENT_DENIED"; adPersonalization: "CONSENT_GRANTED" | "CONSENT_DENIED" };
export const GRANTED: Consent = { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" };
export const DENIED: Consent = { adUserData: "CONSENT_DENIED", adPersonalization: "CONSENT_DENIED" };

/** A member's consent record → the Data Manager enum pair. */
export const consentOf = (granted: boolean): Consent => (granted ? GRANTED : DENIED);

export function dmDestination(cfg: DmConfig) {
  return {
    operatingAccount: { accountType: "GOOGLE_ADS", accountId: cfg.operatingAccountId },
    ...(cfg.loginAccountId ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: cfg.loginAccountId } } : {}),
    productDestinationId: cfg.audienceId,
  };
}

/** `consent: null` is used by :remove, which takes neither consent nor termsOfService. */
export function dmMember(row: HashedRow, consent: Consent | null, shape: DmShape = "composite") {
  const userIdentifiers = [
    ...(row.email ? [{ emailAddress: row.email }] : []),
    ...(row.phone ? [{ phoneNumber: row.phone }] : []),
  ];
  const userData = { userIdentifiers };
  return { ...(shape === "composite" ? { compositeData: { userData } } : { userData }), ...(consent ? { consent } : {}) };
}

export function ingestBody(cfg: DmConfig, members: ReturnType<typeof dmMember>[], opts: { validateOnly?: boolean; termsAccepted: boolean; consent?: Consent }) {
  return {
    destinations: [dmDestination(cfg)],
    audienceMembers: members,
    consent: opts.consent ?? GRANTED,
    encoding: "HEX",
    ...(opts.termsAccepted ? { termsOfService: { customerMatchTermsOfServiceStatus: "ACCEPTED" } } : {}),
    ...(opts.validateOnly ? { validateOnly: true } : {}),
  };
}

export function removeBody(cfg: DmConfig, members: ReturnType<typeof dmMember>[], opts: { validateOnly?: boolean } = {}) {
  // remove takes neither consent nor termsOfService.
  return {
    destinations: [dmDestination(cfg)],
    audienceMembers: members,
    encoding: "HEX",
    ...(opts.validateOnly ? { validateOnly: true } : {}),
  };
}

// ───────────────────────── error classification ─────────────────────────

type DmErr = { error?: { code?: number; message?: string; status?: string; details?: { reason?: string; metadata?: Record<string, string>; "@type"?: string }[] } };

const txt = (j: DmErr) => `${j?.error?.status ?? ""} ${j?.error?.message ?? ""} ${(j?.error?.details ?? []).map((d) => `${d.reason ?? ""} ${Object.values(d.metadata ?? {}).join(" ")}`).join(" ")}`;

/** True when Google is complaining that the audience doesn't accept compositeData. */
export function isShapeRejection(status: number, j: DmErr): boolean {
  const t = txt(j).toLowerCase();
  return (status === 400 || j?.error?.status === "INVALID_ARGUMENT") && /composite|upload key|uploadkeytype|contact_id|contact id/.test(t);
}

export type DmErrCtx = { clientEmail?: string | null; audienceId?: string | null; projectId?: string | null; operatingAccountId?: string | null };

/** Every failure gets a plain-language message and a "do this next". */
export function dmError(what: string, status: number, j: DmErr, ctx: DmErrCtx = {}): PlatformError {
  const t = txt(j);
  const low = t.toLowerCase();
  const msg = (j?.error?.message ?? "").slice(0, 300) || `HTTP ${status}`;
  const who = maskServiceEmail(ctx.clientEmail) ?? "the service account";
  let hint: string;

  if (/has not been used in project|serviceusage|service_disabled|api has not been enabled|dataManager.*not.*enabled/i.test(t)) {
    hint = `The Data Manager API isn't switched on in Google Cloud project ${ctx.projectId ?? "for this key"}. Open console.cloud.google.com/apis/library/datamanager.googleapis.com, pick that project, press Enable, wait a minute, then press Test again.`;
  } else if (/terms of service|termsofservice|customer match terms|tos/i.test(low)) {
    hint = "Google says the Customer Match terms aren't accepted for this Google Ads account. Open Google Ads → Tools → Audience manager → Your data, accept the Customer Match terms, tick the acknowledgement on this card, then press Test again.";
  } else if (status === 401) {
    hint = `Google wouldn't accept the sign-in for ${who}. Paste a fresh service-account JSON key, and make sure this server's clock is correct.`;
  } else if (status === 403 || /permission|denied|unauthoriz/i.test(low)) {
    hint = `${who} can't act on Google Ads account ${ctx.operatingAccountId ?? "on this card"}. In Google Ads → Admin → Access and security → Users, invite the full service-account address shown on this card with Standard access, then press Test again.`;
  } else if (status === 404 || /productdestinationid|not found|does not exist|invalid audience|user list/i.test(low)) {
    hint = `Audience id ${ctx.audienceId ?? "(the one on this card)"} isn't an audience this account can reach — it may be mistyped, may belong to a different Google Ads account, or may have been deleted. In Google Ads → Tools → Audience manager open the Customer list, copy its audience ID, and paste it again.`;
  } else if (status === 429 || /quota|rate limit|resource_exhausted/i.test(low)) {
    hint = "Google is rate-limiting this Cloud project. Nothing was lost — the next scheduled run will retry; or wait a few minutes and press Run now.";
  } else if (status === 400 || /invalid_argument|invalid argument/i.test(low)) {
    hint = "Google rejected the shape of the request. Check the Google Ads account id and audience id on this card are the right way round, then press Test — the test says exactly what Google objected to.";
  } else if (status >= 500) {
    hint = "Google's Data Manager API is having trouble. Nothing was lost — press Run now again in a few minutes, or wait for the next scheduled run.";
  } else {
    hint = "Press Test on the Google Data Manager card — it repeats exactly what Google said, without uploading anything.";
  }
  return new PlatformError(`Google Data Manager ${what} failed: ${msg}`, status, hint, j);
}

/** fieldWarnings[] → short readable lines for the run log. */
export function warningLines(fieldWarnings: unknown): string[] {
  if (!Array.isArray(fieldWarnings) || !fieldWarnings.length) return [];
  const out: string[] = [];
  for (const w of fieldWarnings.slice(0, 20)) {
    if (!w || typeof w !== "object") {
      out.push(String(w).slice(0, 200));
      continue;
    }
    const o = w as Record<string, unknown>;
    const path = String(o.fieldPath ?? o.field_path ?? o.field ?? "").trim();
    const inner = o.warnings ?? o.warning ?? o.reason ?? o.description;
    const detail =
      inner == null
        ? JSON.stringify(o).slice(0, 200)
        : typeof inner === "object"
          ? Object.entries(inner as Record<string, unknown>).map(([k, v]) => `${k}: ${String(v)}`).join(", ").slice(0, 200)
          : String(inner).slice(0, 200);
    out.push(path ? `${path} — ${detail}` : detail);
  }
  return out;
}

// ───────────────────────── the eligible-identity diff ─────────────────────────

type IdRow = { id: string; e: string | null; p: string | null; eh: string | null; ph: string | null };

/**
 * Which identities in this segment are eligible right now, and their hashes. Same consent
 * predicate as buildAudience (rollup flag AND latest marketing consent record), same
 * hashIdentity("google_ads") hashing — this exists only so re-syncs can remove the identities
 * that dropped out, which needs a stable per-identity key that hashes alone don't give.
 */
export const hashKey = (h: HashedRow) => `${h.email ?? ""}|${h.phone ?? ""}`;

export async function eligibleIdentities(q: Q, tenantId: string, segmentId: string, defaultCc = "91") {
  const rows = await q.q<{ consent: boolean; ids: IdRow[] }>(
    `select (coalesce(vf.has_marketing_consent, false) and coalesce(mc.ok, false)) as consent,
            coalesce(json_agg(json_build_object('id', i.id, 'e', i.email, 'p', i.phone, 'eh', i.email_sha256, 'ph', i.phone_sha256))
                       filter (where i.id is not null), '[]'::json) as ids
       from segment_members sm
       left join visitor_features vf on vf.tenant_id = sm.tenant_id and vf.anon_id = sm.anon_id
       left join lateral (
         select c.granted and c.withdrawn_at is null as ok from consent_records c
          where c.tenant_id = sm.tenant_id and c.anon_id = sm.anon_id and c.category = 'marketing'
          order by c.granted_at desc limit 1) mc on true
       left join identity_links il on il.tenant_id = sm.tenant_id and il.anon_id = sm.anon_id
       left join identities i on i.id = il.identity_id
      where sm.tenant_id = $1 and sm.segment_id = $2
      group by sm.anon_id, vf.has_marketing_consent, mc.ok`,
    [tenantId, segmentId],
  );
  const byId = new Map<string, HashedRow>();
  /** Hash keys whose own latest marketing consent record says granted — the only ones allowed on the wire. */
  const grantedKeys = new Set<string>();
  const deniedKeys = new Set<string>();
  for (const r of rows) {
    for (const i of r.ids ?? []) {
      const h = hashIdentity(i, "google_ads", defaultCc);
      if (!i.id || !(h.email || h.phone)) continue;
      if (r.consent) {
        byId.set(i.id, h);
        grantedKeys.add(hashKey(h));
      } else deniedKeys.add(hashKey(h)); // counted by buildAudience as excluded_no_consent; never uploaded
    }
  }
  return { byId, grantedKeys, deniedKeys };
}

/** Hashes for identities we sent before that are no longer eligible. */
async function hashesFor(tenantId: string, ids: string[], defaultCc: string) {
  if (!ids.length) return { rows: [] as HashedRow[], unreachable: 0 };
  const raw = await tx([tenantId], (q) =>
    q.q<IdRow>(`select id, email as e, phone as p, email_sha256 as eh, phone_sha256 as ph from identities where tenant_id = $1 and id = any($2::uuid[])`, [tenantId, ids]),
  );
  const rows = raw.map((i) => hashIdentity(i, "google_ads", defaultCc)).filter((h) => h.email || h.phone);
  return { rows, unreachable: ids.length - rows.length };
}

// ───────────────────────── the upload ─────────────────────────

export type DmUploadCtx = {
  log: RequestLog;
  key: ServiceAccountKey;
  cfg: DmConfig;
  termsAccepted: boolean;
  tenantId: string;
  destinationId: string;
  segmentId: string;
  /** Hashed, consent-filtered, deduplicated rows straight from buildAudience(). */
  rows: HashedRow[];
  defaultCc?: string;
  /** Members per request. Defaults to DM_BATCH (Google's documented 10,000 limit); lowered by tests. */
  batchSize?: number;
};

async function dmPost(
  ctx: { log: RequestLog; key: ServiceAccountKey; cfg: DmConfig },
  url: string,
  what: string,
  bodyFor: (shape: DmShape) => unknown,
  shape: DmShape,
): Promise<{ requestId: string | null; warnings: string[]; shape: DmShape }> {
  const token = await serviceAccountToken(ctx.log, ctx.key);
  const errCtx: DmErrCtx = { clientEmail: ctx.key.client_email, audienceId: ctx.cfg.audienceId, projectId: ctx.key.project_id, operatingAccountId: ctx.cfg.operatingAccountId };
  const send = async (s: DmShape) =>
    call<{ requestId?: string; fieldWarnings?: unknown } & DmErr>(ctx.log, "POST", url, {
      headers: { authorization: `Bearer ${token}` },
      json: bodyFor(s),
      timeoutMs: 120_000,
    });

  let used = shape;
  let r = await send(used);
  if (!r.ok && used === "composite" && isShapeRejection(r.status, r.json)) {
    // This Customer list doesn't take compositeData — send the plain userData form instead.
    used = "userData";
    r = await send(used);
  }
  if (!r.ok) throw dmError(what, r.status, r.json, errCtx);
  return { requestId: r.json?.requestId ?? null, warnings: warningLines(r.json?.fieldWarnings), shape: used };
}

export async function uploadGoogleViaDataManager(ctx: DmUploadCtx): Promise<UploadResult> {
  const cc = ctx.defaultCc ?? "91";
  const batchSize = Math.max(1, Math.min(ctx.batchSize ?? DM_BATCH, DM_BATCH));
  const notes: string[] = [];
  const requestIds: string[] = [];
  const warnings: string[] = [];

  if (!ctx.termsAccepted)
    throw new PlatformError(
      "The Customer Match terms haven't been acknowledged for this brand, so nothing was uploaded",
      null,
      "Tick the Customer Match terms acknowledgement in the Google Data Manager card (Settings → Ad accounts), then run the sync again.",
    );

  // Last gate before anything leaves: hashes only.
  assertHashedOnly(ctx.rows);

  // ── which identities are eligible now, and which dropped out since last time ──
  const now = await tx([ctx.tenantId], (q) => eligibleIdentities(q, ctx.tenantId, ctx.segmentId, cc));
  const prev = await tx([ctx.tenantId], (q) =>
    q.q<{ identity_id: string }>(`select identity_id from sync_members where tenant_id = $1 and destination_id = $2`, [ctx.tenantId, ctx.destinationId]),
  );
  const gone = prev.map((p) => p.identity_id).filter((id) => !now.byId.has(id));

  /**
   * Each member carries its OWN consent record, read back from the same tables buildAudience
   * filtered on. A row that can't be proved granted is refused rather than sent with
   * CONSENT_DENIED — Google would store nothing useful and we'd have shipped a hash we had no
   * right to ship.
   */
  const memberConsent = (row: HashedRow): Consent => {
    const k = hashKey(row);
    if (now.grantedKeys.has(k)) return GRANTED;
    throw new PlatformError(
      "Refusing to upload: a row in the audience has no granted marketing consent record",
      null,
      "This is a bug, not a setup problem — nothing was sent. Re-run the segment, then the sync; if it repeats, quote this run id to support.",
    );
  };

  let shape: DmShape = "composite";

  if (gone.length) {
    const { rows: goneRows, unreachable } = await hashesFor(ctx.tenantId, gone, cc);
    assertHashedOnly(goneRows);
    let removed = 0;
    for (const part of chunk(goneRows, batchSize)) {
      const r = await dmPost(ctx, DM_REMOVE, "audienceMembers:remove", (s) => removeBody(ctx.cfg, part.map((row) => dmMember(row, null, s))), shape);
      shape = r.shape;
      if (r.requestId) requestIds.push(r.requestId);
      warnings.push(...r.warnings);
      removed += part.length;
    }
    notes.push(
      `Removed ${removed} member(s) no longer eligible` +
        (unreachable
          ? `; ${unreachable} erased identit${unreachable === 1 ? "y" : "ies"} can't be looked up to remove — they age out of the audience on its own membership duration`
          : ""),
    );
  }

  // ── ingest, in ≤10,000-member batches ──
  const batches = chunk(ctx.rows, batchSize);
  let uploaded = 0;
  for (const [i, part] of batches.entries()) {
    const r = await dmPost(
      ctx,
      DM_INGEST,
      `audienceMembers:ingest (batch ${i + 1}/${batches.length})`,
      (s) => ingestBody(ctx.cfg, part.map((row) => dmMember(row, memberConsent(row), s)), { termsAccepted: ctx.termsAccepted }),
      shape,
    );
    shape = r.shape;
    if (r.requestId) requestIds.push(r.requestId);
    warnings.push(...r.warnings);
    uploaded += part.length;
  }
  if (shape === "userData") notes.push("This Customer list doesn't take composite data, so identifiers were sent in the plain userData form");
  notes.push(`Sent ${uploaded} hashed, consented member(s) to Google audience ${ctx.cfg.audienceId} in ${batches.length} batch(es) of up to ${batchSize.toLocaleString("en-IN")}`);
  if (requestIds.length) notes.push(`Google request id${requestIds.length > 1 ? "s" : ""}: ${requestIds.slice(0, 5).join(", ")}${requestIds.length > 5 ? ` (+${requestIds.length - 5} more)` : ""}`);
  for (const w of warnings.slice(0, 10)) notes.push(`Google warning — ${w}`);
  if (warnings.length > 10) notes.push(`…and ${warnings.length - 10} more identifier warning(s) from Google`);
  if (uploaded < DM_MIN_TARGETABLE)
    notes.push(`Google needs at least ${DM_MIN_TARGETABLE} matched members before this audience can be targeted — it holds ${uploaded} uploaded member(s) so far`);
  notes.push("Google matches asynchronously and reports no match rate on this API — check the audience size in Google Ads → Audience manager.");

  // ── bookkeeping ──
  await tx([ctx.tenantId], async (q) => {
    await q.q(`delete from sync_members where tenant_id = $1 and destination_id = $2`, [ctx.tenantId, ctx.destinationId]);
    for (const part of chunk([...now.byId.keys()], 5000))
      await q.q(`insert into sync_members (tenant_id, destination_id, identity_id) select $1, $2, unnest($3::uuid[]) on conflict do nothing`, [ctx.tenantId, ctx.destinationId, part]);
    await q.q(`update sync_destinations set via = $2 where id = $1`, [ctx.destinationId, DM_VIA]);
    if (requestIds.length)
      await q.q(`update datamanager_config set last_request_id = $2, updated_at = now() where tenant_id = $1`, [ctx.tenantId, requestIds[requestIds.length - 1]]);
  });

  return {
    externalId: ctx.cfg.audienceId,
    uploaded,
    received: ctx.rows.length,
    invalid: warnings.length ? null : 0, // Google reports warnings, not a rejected-row count
    matchRate: null,
    notes,
  };
}

// ───────────────────────── the free, real connection test ─────────────────────────

/** Two synthetic hashes of values that cannot belong to a real person. */
export function syntheticMembers(shape: DmShape = "composite") {
  const rows: HashedRow[] = [
    { email: sha256("audience-plus-connection-test@example.invalid"), phone: sha256("+910000000000") },
    { email: sha256("audience-plus-connection-test-2@example.invalid") },
  ];
  assertHashedOnly(rows);
  return rows.map((r) => dmMember(r, GRANTED, shape));
}

/** What a validate-only probe actually proved, in the order Google checks it. */
export const DM_CHECKED = [
  "the service-account key signs in",
  "the Data Manager API is on in that Cloud project",
  "the service account may act on that Google Ads account",
  "the audience exists and accepts Customer Match members",
] as const;

export type DmProbe = {
  ok: boolean;
  /** Plain-language result. Never a bare Google error code. */
  message: string;
  requestId: string | null;
  warnings: string[];
  /** Which of the four steps is at fault, and the single next action. */
  failure: GoogleFailure | null;
  /** What was checked, for the human. */
  checked: readonly string[];
};

/**
 * Verify a candidate account + audience against Google WITHOUT saving it: the same
 * `validateOnly: true` ingest of two synthetic hashed members, run against ids that are only
 * being considered. This is how a pasted Google Ads link is checked before it is written down.
 */
export async function probeDm(tenantId: string, cfg: DmConfig): Promise<DmProbe> {
  const s = await loadDmSetup(tenantId);
  if (!s.key)
    return {
      ok: false,
      message: "No Google service-account key is saved yet, so there is nothing to check these IDs with.",
      requestId: null,
      warnings: [],
      failure: classifyGoogleFailure("no service-account key"),
      checked: [],
    };
  const log = new RequestLog();
  try {
    const r = await dmPost({ log, key: s.key, cfg }, DM_INGEST, "connection test", (shape) => ingestBody(cfg, syntheticMembers(shape), { validateOnly: true, termsAccepted: true }), "composite");
    return {
      ok: true,
      message:
        `Google validated an upload into audience ${cfg.audienceId} on Ads account ${formatCustomerId(cfg.operatingAccountId)}` +
        `${cfg.loginAccountId ? ` via manager ${formatCustomerId(cfg.loginAccountId)}` : ""} as ${maskServiceEmail(s.key.client_email)}` +
        `${r.requestId ? ` (request ${r.requestId})` : ""}. Nothing was stored — this was a validate-only check.`,
      requestId: r.requestId,
      warnings: r.warnings,
      failure: null,
      checked: DM_CHECKED,
    };
  } catch (e) {
    const pe = e as PlatformError;
    const failure = classifyGoogleFailure(`${pe.message} ${pe.hint ?? ""}`, pe.status);
    return { ok: false, message: `${failure.headline} ${failure.next}`, requestId: null, warnings: [], failure, checked: DM_CHECKED };
  }
}

/**
 * A `validateOnly: true` ingest of two synthetic hashed members: a real, end-to-end check of
 * the key, the API being enabled, the account access, the audience id and the terms — that
 * stores nothing and costs nothing. Whatever Google says is repeated back verbatim.
 */
export async function testDataManager(tenantId: string): Promise<{ ok: boolean; message: string; requestId?: string | null; warnings?: string[]; failure?: GoogleFailure | null; checked?: readonly string[] }> {
  const s = await loadDmSetup(tenantId);
  const record = async (ok: boolean, message: string) => {
    await tx([tenantId], async (q) => {
      await q.q(
        `insert into datamanager_config (tenant_id, last_test_at, last_test_ok, last_test_message) values ($1, now(), $2, $3)
         on conflict (tenant_id) do update set last_test_at = now(), last_test_ok = excluded.last_test_ok, last_test_message = excluded.last_test_message, updated_at = now()`,
        [tenantId, ok, message.slice(0, 1000)],
      );
      // The Connection Manager's status board reads credentials.status / last_test_message for
      // this kind, so the same result lands there whichever button ran the test.
      await q.q(
        `update credentials set status = $3, last_tested_at = now(), last_test_message = $4 where tenant_id = $1 and kind = any($2::text[])`,
        [tenantId, [...DM_CRED_KIND_ALIASES], ok ? "ok" : "failed", message.slice(0, 500)],
      );
    });
    return { ok, message };
  };
  if (s.error || !s.key || !s.cfg) {
    const why = `${s.error ?? "The Data Manager route isn't set up yet"}${s.hint ? ` — ${s.hint}` : ""}`;
    const out = await record(false, why);
    return { ...out, failure: classifyGoogleFailure(why), checked: [] };
  }

  const p = await probeDm(tenantId, s.cfg);
  if (p.ok) {
    const warn = p.warnings.length ? ` Google also warned: ${p.warnings.slice(0, 3).join("; ")}.` : "";
    const msg =
      `Connected. ${p.message}${warn}` +
      ` Checked, in this order: ${DM_CHECKED.join("; ")}.` +
      ` Remember Google needs ${DM_MIN_TARGETABLE}+ matched members before the audience can be targeted.`;
    const out = await record(true, msg);
    return { ...out, requestId: p.requestId, warnings: p.warnings, failure: null, checked: DM_CHECKED };
  }
  // Which of the four steps is at fault, and one action — never a bare Google code.
  const msg = `Step ${GOOGLE_STEP_ORDER.indexOf(p.failure!.step) + 1} of 4 is what's stopping it. ${p.failure!.headline} ${p.failure!.next}`;
  const out = await record(false, msg);
  return { ...out, failure: p.failure, checked: DM_CHECKED };
}
