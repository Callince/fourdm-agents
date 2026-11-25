import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { getCredential, type Secret } from "./vault";

/**
 * "Test connection" for every credential kind (§10): validate at entry, not at first use.
 * Each test makes the cheapest real authenticated call the platform offers.
 */

export type TestResult = { ok: boolean; message: string; detail?: Record<string, unknown> };

async function getJson(url: string, init: RequestInit = {}, ms = 15000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 300);
  }
  return { status: res.status, ok: res.ok, body: body as Record<string, unknown> };
}

function netErr(e: unknown): TestResult {
  const m = (e as Error).name === "TimeoutError" ? "Timed out" : (e as Error).message;
  return { ok: false, message: `Couldn't reach the service: ${m}` };
}

const tests: Record<string, (s: Secret, tenantId: string) => Promise<TestResult>> = {
  /**
   * Apify: validate the token against the account endpoint, which spends no credits. Running an
   * actor would also prove the token, but it would bill the client for a connection test.
   */
  async apify(s) {
    try {
      const token = String(s.api_token ?? "").trim();
      if (!token) return { ok: false, message: "No API token saved." };
      const r = await getJson("https://api.apify.com/v2/users/me", { headers: { authorization: `Bearer ${token}` } });
      if (r.status === 401 || r.status === 403)
        return { ok: false, message: "Apify rejected this token. Create one at console.apify.com → Settings → Integrations (a personal API token, not an actor id)." };
      if (!r.ok) return { ok: false, message: `Apify answered ${r.status}.` };
      const d = (r.body.data ?? {}) as { username?: string; plan?: unknown };
      const plan = typeof d.plan === "string" ? d.plan : (d.plan as { id?: string } | null)?.id;
      return {
        ok: true,
        message: `Token valid for “${d.username ?? "your account"}”${plan ? ` · plan ${plan}` : ""}. Mentions also needs actor ids under Settings → Data inputs.`,
      };
    } catch (e) {
      return netErr(e);
    }
  },
  async openrouter(s) {
    try {
      const r = await getJson("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${s.api_key}` } });
      if (r.status === 401) return { ok: false, message: "OpenRouter rejected this key (401)." };
      if (!r.ok) return { ok: false, message: `OpenRouter answered ${r.status}.` };
      const d = (r.body.data ?? {}) as { label?: string; limit?: number | null; usage?: number };
      return { ok: true, message: `Key “${d.label ?? "unnamed"}” is valid${d.limit != null ? ` · limit $${d.limit}` : ""}${d.usage != null ? ` · used $${Number(d.usage).toFixed(2)}` : ""}.` };
    } catch (e) {
      return netErr(e);
    }
  },
  async anthropic(s) {
    try {
      const client = new Anthropic({ apiKey: s.api_key, maxRetries: 0, timeout: 15000 });
      const page = await client.models.list({ limit: 20 });
      const ids = page.data.map((m) => m.id);
      return { ok: true, message: `Key is valid · ${ids.length} models visible${ids.includes("claude-opus-5") ? " (incl. Claude Opus 5)" : ""}.`, detail: { models: ids } };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "Anthropic rejected this key (401)." };
      if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, message: "This key lacks permission to list models (403)." };
      if (e instanceof Anthropic.APIConnectionError) return netErr(e);
      return { ok: false, message: (e as Error).message };
    }
  },
  async whatsapp_bsp(s) {
    try {
      const r = await getJson(`https://graph.facebook.com/v21.0/${encodeURIComponent(s.phone_number_id)}?fields=display_phone_number,verified_name,quality_rating`, {
        headers: { authorization: `Bearer ${s.access_token}` },
      });
      if (!r.ok) {
        const err = (r.body.error ?? {}) as { message?: string };
        return { ok: false, message: `Meta answered ${r.status}: ${err.message ?? "request failed"}` };
      }
      return { ok: true, message: `Connected to ${r.body.verified_name ?? "WhatsApp number"} (${r.body.display_phone_number ?? s.phone_number_id}).` };
    } catch (e) {
      return netErr(e);
    }
  },
  async google_oauth(s) {
    try {
      const r = await getJson("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: s.client_id, client_secret: s.client_secret, refresh_token: s.refresh_token, grant_type: "refresh_token" }),
      });
      if (!r.ok) return { ok: false, message: `Google refused the refresh token: ${(r.body.error_description as string) ?? r.body.error ?? r.status}` };
      const scopes = String(r.body.scope ?? "");
      const has = (x: string) => scopes.includes(x);
      const missing = [!has("analytics") && "GA4 (analytics.readonly)", !has("webmasters") && "Search Console (webmasters.readonly)"].filter(Boolean);
      return { ok: true, message: `Token refreshed.${missing.length ? ` Missing scopes: ${missing.join(", ")}.` : " GA4 and Search Console scopes present."}` };
    } catch (e) {
      return netErr(e);
    }
  },
};

/** Tests owned by other modules are loaded lazily so Settings works even if one is unavailable. */
async function delegated(kind: string, tenantId: string): Promise<TestResult | null> {
  try {
    if (kind === "google_ads" || kind === "meta_ads" || kind === "linkedin_ads") {
      const m = (await import("./adsync")) as unknown as Record<string, (t: string) => Promise<TestResult>>;
      const fn = { google_ads: m.testGoogleAdsManual, meta_ads: m.testMetaManual, linkedin_ads: m.testLinkedIn }[kind];
      return fn ? fn(tenantId) : null;
    }
    // Google Data Manager: the validate-only ingest is the test — free, and it proves the whole
    // chain (key → API enabled → Ads account access → audience id → Customer Match terms).
    if (kind === "google_data_manager" || kind === "google_datamanager") {
      const { testDataManager } = await import("./adsync");
      return testDataManager(tenantId);
    }
    if (kind === "windsor") {
      const { testWindsor } = await import("./windsor");
      return testWindsor(tenantId);
    }
    if (kind === "dataforseo" || kind === "ahrefs") {
      const m = (await import("./connectors/market")) as unknown as Record<string, (t: string) => Promise<TestResult>>;
      const fn = kind === "dataforseo" ? m.testDataForSEO : m.testAhrefs;
      return fn ? fn(tenantId) : null;
    }
  } catch (e) {
    return { ok: false, message: `Test unavailable: ${(e as Error).message}` };
  }
  return null;
}

/** Recorded when a connector simply has no test, so a valid key is never shown as broken. */
const UNTESTABLE = "No test is available for this connection type.";

export async function testCredential(tenantId: string, kind: string): Promise<TestResult> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, kind));
  if (!cred) return { ok: false, message: "Nothing saved yet for this connection." };
  const local = tests[kind];
  let result: TestResult;
  try {
    result = local ? await local(cred.secret, tenantId) : ((await delegated(kind, tenantId)) ?? { ok: false, message: UNTESTABLE });
  } catch (e) {
    result = { ok: false, message: (e as Error).message };
  }
  await tx([tenantId], (q) =>
    q.q(`update credentials set status = $3, last_tested_at = now(), last_test_message = $4 where tenant_id = $1 and kind = $2`, [
      tenantId, kind, result.ok ? "ok" : result.message === UNTESTABLE ? "untested" : "failed", result.message.slice(0, 500),
    ]),
  );
  return result;
}
