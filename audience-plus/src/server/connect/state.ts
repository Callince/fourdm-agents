import "server-only";
import { tx } from "@/server/db";
import { adsSettings, getApp, listConnections, type GoogleApp, type MetaApp } from "@/server/oauth";
import { windsorKeySource } from "@/server/windsor";
import { testCredential } from "@/server/checks";
import { testGoogleAds, testMeta } from "@/server/adsync";
import { CRED_BY_KIND } from "@/lib/credentials";
import { CONNECTIONS } from "./catalog";
import { buildBoard, type Board, type ConnectInput, type CredState } from "./readiness";

/**
 * Reads the state the Connection Manager needs. No new tables and no new server state: this is
 * the same data Settings → Ad accounts and Settings → Credentials already show
 * (`credentials`, `tenants.settings.ads`, `oauth_connections`, `agency_apps`), composed into one
 * board and translated into plain language by readiness.ts.
 *
 * Secret values are never read here — only each credential's status, which fields exist, and
 * when it was last tested.
 */

export type Snapshot = ConnectInput & { brand: { id: string; name: string; website: string | null } };

export async function snapshot(tenantId: string, agencyId: string): Promise<Snapshot> {
  const db = await tx([tenantId], async (q) => {
    const creds = await q.q<{ kind: string; status: string; last_tested_at: string | null; last_test_message: string | null; updated_at: string; meta: { fields?: string[] } }>(
      `select kind, status, last_tested_at, last_test_message, updated_at, meta from credentials where tenant_id = $1`,
      [tenantId],
    );
    const brand = await q.one<{ id: string; name: string; domain: string | null }>(`select id, name, domain from tenants where id = $1`, [tenantId]);
    const dest = await q.q<{ platform: string; last_error: string | null }>(
      `select platform, last_error from sync_destinations where tenant_id = $1 and last_error is not null order by last_sync_at desc nulls last, created_at desc`,
      [tenantId],
    );
    return { creds, brand, dest };
  });
  const [ads, oauth, gApp, mApp] = await Promise.all([
    adsSettings(tenantId),
    listConnections(tenantId),
    getApp<GoogleApp>(agencyId, "google"),
    getApp<MetaApp>(agencyId, "meta"),
  ]);
  const creds: Record<string, CredState> = {};
  for (const c of db.creds)
    creds[c.kind] = {
      status: c.status,
      fields: Array.isArray(c.meta?.fields) ? c.meta.fields : [],
      lastTestedAt: c.last_tested_at ? new Date(c.last_tested_at).toISOString() : null,
      lastTestMessage: c.last_test_message,
      updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : null,
    };
  // A brand with no Windsor credential of its own may still be running on the shared agency key
  // (~/.config/fourdm/connectors.json) or the server's env — which is exactly how Komaki works. Without
  // this the board would report Windsor as "not connected" while real data was flowing through it.
  //
  // The status is EVIDENCE-BASED rather than assumed: a resolved key alone proves nothing, so the
  // last recorded pull decides it. No test call is made here, because this loads on every page view.
  if (!creds.windsor) {
    const source = await windsorKeySource(tenantId);
    if (source) {
      const lp = ads.windsor?.lastPull ?? ads.windsor?.lastSitePull ?? null;
      const where = source === "shared" ? "the shared agency key" : source === "env" ? "the server's configured key" : "this brand's key";
      creds.windsor = {
        status: lp ? (lp.ok ? "ok" : "failed") : "untested",
        fields: ["api_key"],
        lastTestedAt: lp?.at ?? null,
        lastTestMessage: lp ? `Using ${where}. Last pull: ${lp.message}` : `Using ${where}. Nothing has been pulled yet.`,
        updatedAt: null,
      };
    }
  }

  return {
    creds,
    ads,
    oauth: oauth.map((o) => ({
      id: o.id,
      provider: o.provider,
      label: o.label,
      status: o.status,
      expiresAt: o.expires_at ? new Date(o.expires_at).toISOString() : null,
      lastError: o.last_error,
    })),
    apps: { google: !!gApp, meta: !!mApp },
    syncErrors: {
      google_ads: db.dest.find((d) => d.platform === "google_ads")?.last_error ?? null,
      meta: db.dest.find((d) => d.platform === "meta")?.last_error ?? null,
    },
    brand: { id: tenantId, name: db.brand?.name ?? "this brand", website: db.brand?.domain ?? null },
  };
}

export async function board(tenantId: string, agencyId: string): Promise<Board & { brand: Snapshot["brand"]; ads: Snapshot["ads"] }> {
  const snap = await snapshot(tenantId, agencyId);
  return { ...buildBoard(snap), brand: snap.brand, ads: snap.ads };
}

/** Which fields each saved credential already holds — so smart paste can say what's still missing. */
export async function savedFields(tenantId: string): Promise<Record<string, string[]>> {
  const rows = await tx([tenantId], (q) => q.q<{ kind: string; meta: { fields?: string[] } }>(`select kind, meta from credentials where tenant_id = $1`, [tenantId]));
  return Object.fromEntries(rows.map((r) => [r.kind, Array.isArray(r.meta?.fields) ? r.meta.fields! : []]));
}

export type RetestResult = { target: string; title: string; ok: boolean; message: string; at: string };

/**
 * "Re-test everything" — one button. Each test is the platform's own cheapest authenticated
 * call; they run one after another (never inside a transaction) and each writes its own result
 * through the existing testCredential / ads test paths.
 */
export async function retestAll(tenantId: string): Promise<RetestResult[]> {
  const saved = await savedFields(tenantId);
  const ads = await adsSettings(tenantId);
  const out: RetestResult[] = [];
  const at = () => new Date().toISOString();

  // Kinds we own a test for. A connection with its own panel (Data Manager) tests itself there.
  const kinds = [...new Set(CONNECTIONS.flatMap((c) => c.kinds))].filter((k) => k in saved && CRED_BY_KIND[k]);
  for (const kind of kinds) {
    const title = CRED_BY_KIND[kind]?.name ?? kind;
    try {
      const r = await testCredential(tenantId, kind);
      out.push({ target: kind, title, ok: r.ok, message: r.message, at: at() });
    } catch (e) {
      out.push({ target: kind, title, ok: false, message: (e as Error).message, at: at() });
    }
  }
  // The brand's active audience route, whichever it is (OAuth login, pasted token or Windsor).
  for (const [platform, sel] of [["google", ads.google], ["meta", ads.meta]] as const) {
    if (!sel?.source) continue;
    try {
      const r = platform === "google" ? await testGoogleAds(tenantId) : await testMeta(tenantId);
      out.push({ target: `ads:${platform}`, title: platform === "google" ? "Google Ads audiences" : "Meta audiences", ok: r.ok, message: r.message, at: at() });
    } catch (e) {
      out.push({ target: `ads:${platform}`, title: platform === "google" ? "Google Ads audiences" : "Meta audiences", ok: false, message: (e as Error).message, at: at() });
    }
  }
  return out;
}
