import "server-only";
import { tx } from "@/server/db";
import { getCredential, openForTenant } from "@/server/vault";
import { adsSettings, getApp, redirectUri, type AdsSettings, type GoogleApp, type MetaApp, type Provider } from "@/server/oauth";

/**
 * Everything the checks need, read in short transactions BEFORE any network call
 * (the contract forbids awaiting a platform call inside tx()). Decryption is CPU-only,
 * so it happens inside the transaction that read the ciphertext.
 */

export type LoadedConnection = {
  id: string;
  label: string;
  scopes: string;
  status: string;
  lastError: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
  /** google: refresh_token, meta: access_token. null when the row couldn't be decrypted. */
  token: string | null;
  tokenError: string | null;
};

export type GoogleLoad = {
  agencyReadError: string | null;
  app: GoogleApp | null;
  connection: LoadedConnection | null;
  connectionCount: number;
  /** Set when the brand points at a connection row that no longer exists. */
  selectedMissing: boolean;
  settings: AdsSettings;
  redirect: string;
  /**
   * Has this install ever completed a Customer Match upload over the Google Ads API?
   * Since 1 Apr 2026 Google refuses OfflineUserDataJobService / UserDataService for any Cloud
   * project that hadn't already sent Customer Match requests, so this is the only signal we
   * have for whether the legacy route is open to this project at all.
   */
  priorCustomerMatch: { runs: number; lastAt: string | null };
};

export type MetaLoad = {
  agencyReadError: string | null;
  app: MetaApp | null;
  connection: LoadedConnection | null;
  connectionCount: number;
  selectedMissing: boolean;
  /** Manual system-user token from Settings → Credentials → Meta Marketing API. */
  manual: { accessToken: string | null; adAccountId: string | null; apiVersion: string | null } | null;
  settings: AdsSettings;
  redirect: string;
};

type Row = {
  id: string;
  label: string | null;
  scopes: string | null;
  status: string;
  last_error: string | null;
  expires_at: Date | string | null;
  updated_at: Date | string | null;
  ciphertext: string;
  key_version: number;
};

const iso = (v: Date | string | null) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

async function loadConnections(tenantId: string, provider: Provider, preferId?: string) {
  return tx([tenantId], async (q) => {
    const rows = await q.q<Row>(
      `select id, label, scopes, status, last_error, expires_at, updated_at, ciphertext, key_version
         from oauth_connections where tenant_id = $1 and provider = $2
         order by (status = 'ok') desc, updated_at desc`,
      [tenantId, provider],
    );
    if (!rows.length) return { connection: null, connectionCount: 0, selectedMissing: !!preferId };
    const picked = (preferId && rows.find((r) => r.id === preferId)) || rows[0];
    const key = provider === "google" ? "refresh_token" : "access_token";
    let token: string | null = null;
    let tokenError: string | null = null;
    try {
      const t = await openForTenant<Record<string, string>>(q, tenantId, picked.ciphertext, picked.key_version);
      token = t[key] ?? null;
      if (!token) tokenError = `The stored sign-in has no ${provider === "google" ? "refresh token" : "access token"} in it.`;
    } catch {
      tokenError = "The stored sign-in can't be decrypted with this brand's current vault key.";
    }
    return {
      connection: {
        id: picked.id,
        label: picked.label ?? (provider === "google" ? "Google account" : "Facebook user"),
        scopes: picked.scopes ?? "",
        status: picked.status,
        lastError: picked.last_error,
        expiresAt: iso(picked.expires_at),
        updatedAt: iso(picked.updated_at),
        token,
        tokenError,
      } satisfies LoadedConnection,
      connectionCount: rows.length,
      selectedMissing: !!preferId && !rows.some((r) => r.id === preferId),
    };
  });
}

export async function loadGoogle(tenantId: string, agencyId: string, origin: string): Promise<GoogleLoad> {
  const settings = await adsSettings(tenantId).catch(() => ({}) as AdsSettings);
  let app: GoogleApp | null = null;
  let agencyReadError: string | null = null;
  try {
    app = await getApp<GoogleApp>(agencyId, "google");
  } catch {
    agencyReadError = "The agency's saved Google app couldn't be opened (the encryption key may have changed).";
  }
  const c = await loadConnections(tenantId, "google", settings.google?.connectionId).catch(() => ({ connection: null, connectionCount: 0, selectedMissing: false }));
  const priorCustomerMatch = await tx([tenantId], async (q) => {
    const r = await q.one<{ runs: number; last_at: Date | string | null }>(
      `select count(*)::int runs, max(r.finished_at) last_at
         from sync_runs r join sync_destinations d on d.id = r.destination_id
        where r.tenant_id = $1 and d.platform = 'google_ads'
          and coalesce(d.via, '') <> 'windsor'
          and coalesce(r.via, '') not in ('windsor', 'google_data_manager')
          and r.status = 'ok' and r.uploaded > 0`,
      [tenantId],
    );
    return { runs: r?.runs ?? 0, lastAt: iso(r?.last_at ?? null) };
  }).catch(() => ({ runs: 0, lastAt: null }));
  return { agencyReadError, app, ...c, settings, redirect: redirectUri(origin, "google"), priorCustomerMatch };
}

export async function loadMeta(tenantId: string, agencyId: string, origin: string): Promise<MetaLoad> {
  const settings = await adsSettings(tenantId).catch(() => ({}) as AdsSettings);
  let app: MetaApp | null = null;
  let agencyReadError: string | null = null;
  try {
    app = await getApp<MetaApp>(agencyId, "meta");
  } catch {
    agencyReadError = "The agency's saved Meta app couldn't be opened (the encryption key may have changed).";
  }
  const c = await loadConnections(tenantId, "meta", settings.meta?.connectionId).catch(() => ({ connection: null, connectionCount: 0, selectedMissing: false }));
  let manual: MetaLoad["manual"] = null;
  try {
    const cred = await tx([tenantId], (q) => getCredential(q, tenantId, "meta_ads"));
    if (cred) {
      manual = {
        accessToken: cred.secret.access_token?.trim() || null,
        adAccountId: cred.secret.ad_account_id?.trim() || null,
        apiVersion: cred.secret.api_version?.trim() || null,
      };
    }
  } catch {
    manual = null;
  }
  return { agencyReadError, app, ...c, manual, settings, redirect: redirectUri(origin, "meta") };
}
