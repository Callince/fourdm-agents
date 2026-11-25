import "server-only";
import crypto from "node:crypto";
import { steadyFetch } from "../steady";

/**
 * Google, without Windsor: the GA4 Data API and the Search Console API, reached either with a
 * service-account key (direct route — the marketer adds the service account's email as a Viewer on
 * the GA4 property / a user on the Search Console site) or with an OAuth access token (last resort).
 *
 * No new dependencies: the RS256 JWT is signed with node:crypto. The private key is used only to
 * sign; it is never logged, never put in an error message and never returned to the browser.
 *
 * Both clients return rows in the SAME shape as the Windsor connectors (account_id, date,
 * session_default_channel_group, …) so one normaliser serves every route.
 *
 * NOT exercised against live Google in this build (no service account / OAuth client was available);
 * request and response shapes follow Google's published v1beta Data API and Search Console v3
 * documentation and are unit-tested against mocked responses.
 */

export class ConnectError extends Error {
  constructor(message: string, public hint?: string, public status?: number) {
    super(message);
  }
}

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_READ_SCOPES = ["https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly"];

export type ServiceAccountKey = { type: string; project_id: string; client_email: string; private_key: string; private_key_id?: string; token_uri?: string };

/** Parse + shape-check a pasted service-account JSON key. Messages never contain key material. */
export function parseServiceAccountKey(raw: string): ServiceAccountKey {
  const text = (raw ?? "").trim();
  if (!text) throw new ConnectError("No service-account key was pasted", "Paste the whole JSON file you downloaded from Google Cloud, including the outer { }.");
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new ConnectError("That isn't valid JSON", "Open the .json file from Google Cloud and copy all of it, from the first { to the last }.");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new ConnectError("That JSON isn't a service-account key", 'The file is a single JSON object with "type": "service_account".');
  const o = obj as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  const type = str("type");
  if (type !== "service_account")
    throw new ConnectError(`This key is "${type || "of an unknown type"}", not a service account`, "In Google Cloud: IAM & Admin → Service accounts → your account → Keys → Add key → Create new key → JSON.");
  const client_email = str("client_email");
  const private_key = str("private_key").replace(/\\n/g, "\n");
  const project_id = str("project_id");
  const missing = [!project_id && "project_id", !client_email && "client_email", !private_key && "private_key"].filter(Boolean);
  if (missing.length) throw new ConnectError(`The service-account key is missing: ${missing.join(", ")}`, "Download a fresh JSON key and paste the whole file.");
  if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(client_email)) throw new ConnectError("The key's client_email doesn't look like a service account", "A service-account address ends in .iam.gserviceaccount.com.");
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(private_key) || !/-----END [A-Z ]*PRIVATE KEY-----/.test(private_key))
    throw new ConnectError("The key's private_key isn't a PEM private key", "The file was probably edited or truncated — download a fresh JSON key and paste it unchanged.");
  const token_uri = str("token_uri") || GOOGLE_TOKEN_URL;
  if (!token_uri.startsWith("https://")) throw new ConnectError("The key's token_uri isn't an https URL", "Download a fresh JSON key and paste it unchanged.");
  const key: ServiceAccountKey = { type, project_id, client_email, private_key, token_uri };
  if (str("private_key_id")) key.private_key_id = str("private_key_id");
  return key;
}

const b64u = (b: string) => Buffer.from(b).toString("base64url");

/** The signed JWT exchanged for an access token. Exported for the tests. */
export function buildAssertion(key: ServiceAccountKey, scopes = GOOGLE_READ_SCOPES, nowSec = Math.floor(Date.now() / 1000), lifetimeSec = 3600): string {
  const header = { alg: "RS256", typ: "JWT", ...(key.private_key_id ? { kid: key.private_key_id } : {}) };
  const claims = { iss: key.client_email, scope: scopes.join(" "), aud: key.token_uri ?? GOOGLE_TOKEN_URL, iat: nowSec, exp: nowSec + lifetimeSec };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  let sig: string;
  try {
    sig = crypto.createSign("RSA-SHA256").update(input).sign(key.private_key, "base64url");
  } catch {
    // Never surface the OpenSSL text — it can quote key bytes.
    throw new ConnectError("The service-account private key couldn't be used to sign", "The key may be corrupt. Create a new JSON key in Google Cloud and paste it here.");
  }
  return `${input}.${sig}`;
}

type Cached = { token: string; exp: number };
const g = globalThis as unknown as { __pcmGoogleTokens?: Map<string, Cached> };
const cache = (g.__pcmGoogleTokens ??= new Map<string, Cached>());
export const clearGoogleTokenCache = () => cache.clear();

type J = Record<string, unknown>;
async function http(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ ok: boolean; status: number; json: J | null }> {
  let r: Response;
  try {
    r = await steadyFetch("Google", url, init, { timeoutMs: init.timeoutMs ?? 120_000 });
  } catch (e) {
    throw new ConnectError((e as Error).name === "TimeoutError" ? "Google did not answer in time" : "Couldn't reach Google", "Check the connection and try again.");
  }
  let json: J | null = null;
  try {
    json = (await r.json()) as J;
  } catch {}
  return { ok: r.ok, status: r.status, json };
}

/** Mint (or reuse) an access token for the service account. */
export async function serviceAccountToken(key: ServiceAccountKey, scopes = GOOGLE_READ_SCOPES): Promise<string> {
  const ck = `${key.client_email}|${key.private_key_id ?? ""}|${scopes.join(" ")}`;
  const hit = cache.get(ck);
  if (hit && hit.exp - 300_000 > Date.now()) return hit.token;
  const r = await http(key.token_uri ?? GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: buildAssertion(key, scopes) }),
    timeoutMs: 30_000,
  });
  const token = typeof r.json?.access_token === "string" ? r.json.access_token : "";
  if (!r.ok || !token) {
    const code = String(r.json?.error ?? "");
    const desc = String(r.json?.error_description ?? "");
    if (code === "invalid_grant" && /jwt|iat|exp|clock/i.test(desc)) throw new ConnectError("Google rejected the signed request as out of time", "This machine's clock is off by more than a few minutes. Fix the system time and check again.", r.status);
    if (code === "invalid_grant") throw new ConnectError("Google rejected the service-account key", "The key was probably deleted or the service account disabled. Create a new JSON key and paste it.", r.status);
    throw new ConnectError(`Google service-account sign-in failed: ${desc || code || `HTTP ${r.status}`}`, "Check the service-account key.", r.status);
  }
  const ttl = Number(r.json?.expires_in);
  cache.set(ck, { token, exp: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 3600) * 1000 });
  return token;
}

function googleFail(r: { status: number; json: J | null }, what: string, serviceEmail?: string): never {
  const err = (r.json?.error ?? {}) as J;
  const msg = String(err.message ?? `HTTP ${r.status}`).slice(0, 300);
  const who = serviceEmail ? `the service account (${serviceEmail})` : "the signed-in Google account";
  if (r.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(msg))
    throw new ConnectError(`${what}: the API is not enabled in the Google Cloud project`, "Enable the Google Analytics Data API, Google Analytics Admin API and Google Search Console API in that project, wait a minute, then check again.", 403);
  if (r.status === 403) throw new ConnectError(`${what}: ${who} has no access`, what.startsWith("GA4") ? `Add ${who} as a Viewer in GA4 → Admin → Property access management.` : `Add ${who} as a user in Search Console → Settings → Users and permissions.`, 403);
  if (r.status === 401) throw new ConnectError(`${what}: Google rejected the credentials`, "Reconnect, then check again.", 401);
  throw new ConnectError(`${what}: ${msg}`, undefined, r.status);
}

const auth = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

// ───────────── GA4 ─────────────

export type GAccount = { id: string; name: string };

/** GA4 properties the credential can see (Admin API account summaries). */
export async function ga4ListProperties(token: string, serviceEmail?: string): Promise<GAccount[]> {
  const out: GAccount[] = [];
  let page = "";
  for (let i = 0; i < 10; i++) {
    const r = await http(`https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, { headers: auth(token) });
    if (!r.ok) googleFail(r, "GA4 property list", serviceEmail);
    for (const a of (r.json?.accountSummaries as J[] | undefined) ?? [])
      for (const p of (a.propertySummaries as J[] | undefined) ?? []) {
        const id = String(p.property ?? "").replace(/^properties\//, "");
        if (id) out.push({ id, name: `${String(p.displayName ?? id)} · ${String(a.displayName ?? "")}`.replace(/ · $/, "") });
      }
    page = String(r.json?.nextPageToken ?? "");
    if (!page) break;
  }
  return out;
}

const GA4_DIMS: [api: string, field: string][] = [
  ["sessionDefaultChannelGroup", "session_default_channel_group"], ["sessionSourceMedium", "session_source_medium"], ["sessionCampaignName", "campaign"],
  ["landingPage", "landing_page"], ["deviceCategory", "devicecategory"], ["city", "city"],
];
const GA4_METRICS: [api: string, field: string][] = [
  ["sessions", "sessions"], ["engagedSessions", "engaged_sessions"], ["totalUsers", "totalusers"], ["newUsers", "newusers"], ["screenPageViews", "screen_page_views"],
  ["keyEvents", "conversions"], ["ecommercePurchases", "ecommerce_purchases"], ["purchaseRevenue", "purchase_revenue"],
];

export type Ga4ReportOpts = { from: string; to: string; hourly?: boolean; city?: boolean; events?: string[] | "all"; limit?: number; maxRows?: number };

/** Build one runReport body. Exported for the tests. */
export function ga4ReportBody(o: Ga4ReportOpts, offset = 0) {
  const dims = [o.hourly ? "dateHour" : "date", ...GA4_DIMS.filter(([, f]) => (o.city ?? !o.hourly) || f !== "city").map(([d]) => d)];
  const body: J = { dateRanges: [{ startDate: o.from, endDate: o.to }], limit: String(o.limit ?? 100000), offset: String(offset), keepEmptyRows: false };
  if (o.events) {
    body.dimensions = [...dims, "eventName"].map((name) => ({ name }));
    body.metrics = [{ name: "eventCount" }];
    if (o.events !== "all") body.dimensionFilter = { filter: { fieldName: "eventName", inListFilter: { values: o.events } } };
  } else {
    body.dimensions = dims.map((name) => ({ name }));
    body.metrics = GA4_METRICS.map(([name]) => ({ name }));
  }
  return body;
}

/** runReport, paged, returned as Windsor-shaped rows. */
export async function ga4Report(token: string, propertyId: string, o: Ga4ReportOpts, serviceEmail?: string): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  const max = o.maxRows ?? 600_000;
  let offset = 0;
  for (;;) {
    const body = ga4ReportBody(o, offset);
    const r = await http(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, { method: "POST", headers: auth(token), body: JSON.stringify(body), timeoutMs: 180_000 });
    if (!r.ok) googleFail(r, "GA4 report", serviceEmail);
    const dh = ((r.json?.dimensionHeaders as J[] | undefined) ?? []).map((h) => String(h.name));
    const mh = ((r.json?.metricHeaders as J[] | undefined) ?? []).map((h) => String(h.name));
    const page = (r.json?.rows as J[] | undefined) ?? [];
    for (const row of page) {
      const out: Record<string, unknown> = { account_id: propertyId };
      ((row.dimensionValues as J[] | undefined) ?? []).forEach((v, i) => {
        const name = dh[i];
        const val = String(v.value ?? "");
        if (name === "date") out.date = val;
        else if (name === "dateHour") {
          out.date = val.slice(0, 8);
          out.hour = val.slice(8, 10);
        } else if (name === "eventName") out.event_name = val;
        else out[GA4_DIMS.find(([d]) => d === name)?.[1] ?? name] = val === "(not set)" ? "" : val;
      });
      ((row.metricValues as J[] | undefined) ?? []).forEach((v, i) => {
        const name = mh[i];
        out[name === "eventCount" ? "event_count" : (GA4_METRICS.find(([m]) => m === name)?.[1] ?? name)] = Number(v.value ?? 0);
      });
      rows.push(out);
    }
    offset += page.length;
    const total = Number(r.json?.rowCount ?? 0);
    if (!page.length || offset >= total) return { rows, truncated: false };
    if (rows.length >= max) return { rows, truncated: true };
  }
}

// ───────────── Search Console ─────────────

export async function gscListSites(token: string, serviceEmail?: string): Promise<GAccount[]> {
  const r = await http("https://www.googleapis.com/webmasters/v3/sites", { headers: auth(token) });
  if (!r.ok) googleFail(r, "Search Console site list", serviceEmail);
  return ((r.json?.siteEntry as J[] | undefined) ?? [])
    .filter((s) => String(s.permissionLevel ?? "") !== "siteUnverifiedUser")
    .map((s) => ({ id: String(s.siteUrl), name: String(s.siteUrl).replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "") + (String(s.siteUrl).startsWith("sc-domain:") ? " (domain)" : "") }));
}

/** searchAnalytics.query by date × query × page, paged, as Windsor-shaped rows. */
export async function gscQuery(token: string, site: string, from: string, to: string, opts: { maxRows?: number; serviceEmail?: string } = {}): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  const max = opts.maxRows ?? 400_000;
  for (let start = 0; ; start += 25000) {
    const r = await http(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
      method: "POST", headers: auth(token), timeoutMs: 180_000,
      body: JSON.stringify({ startDate: from, endDate: to, dimensions: ["date", "query", "page"], rowLimit: 25000, startRow: start, dataState: "all" }),
    });
    if (!r.ok) googleFail(r, "Search Console query", opts.serviceEmail);
    const page = (r.json?.rows as J[] | undefined) ?? [];
    for (const x of page) {
      const k = (x.keys as string[] | undefined) ?? [];
      rows.push({ account_id: site, date: k[0], query: k[1] ?? "", page: k[2] ?? "", clicks: Number(x.clicks ?? 0), impressions: Number(x.impressions ?? 0), position: Number(x.position ?? 0) });
    }
    if (page.length < 25000) return { rows, truncated: false };
    if (rows.length >= max) return { rows, truncated: true };
  }
}

// ───────────── light calls for the access check ─────────────

/** Sessions / users / key events per day — the smallest report that proves access and retrieval. */
export async function ga4Daily(token: string, propertyId: string, from: string, to: string, serviceEmail?: string): Promise<Record<string, unknown>[]> {
  const r = await http(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, {
    method: "POST", headers: auth(token),
    body: JSON.stringify({ dateRanges: [{ startDate: from, endDate: to }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "keyEvents" }], limit: "100" }),
  });
  if (!r.ok) googleFail(r, "GA4 report", serviceEmail);
  return ((r.json?.rows as J[] | undefined) ?? []).map((row) => {
    const d = (row.dimensionValues as J[])?.[0]?.value;
    const m = ((row.metricValues as J[] | undefined) ?? []).map((v) => Number(v.value ?? 0));
    return { account_id: propertyId, date: String(d ?? ""), sessions: m[0] ?? 0, totalusers: m[1] ?? 0, conversions: m[2] ?? 0 };
  });
}

/** Event names with their counts (and how many were key events) — feeds the "which events are leads" picker. */
export async function ga4EventList(token: string, propertyId: string, from: string, to: string, serviceEmail?: string): Promise<Record<string, unknown>[]> {
  const r = await http(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, {
    method: "POST", headers: auth(token),
    body: JSON.stringify({ dateRanges: [{ startDate: from, endDate: to }], dimensions: [{ name: "eventName" }], metrics: [{ name: "eventCount" }, { name: "keyEvents" }], limit: "200" }),
  });
  if (!r.ok) googleFail(r, "GA4 report", serviceEmail);
  return ((r.json?.rows as J[] | undefined) ?? []).map((row) => {
    const m = ((row.metricValues as J[] | undefined) ?? []).map((v) => Number(v.value ?? 0));
    return { account_id: propertyId, event_name: String((row.dimensionValues as J[])?.[0]?.value ?? ""), event_count: m[0] ?? 0, conversions: m[1] ?? 0 };
  });
}

export async function gscDaily(token: string, site: string, from: string, to: string, serviceEmail?: string): Promise<Record<string, unknown>[]> {
  const r = await http(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: "POST", headers: auth(token), body: JSON.stringify({ startDate: from, endDate: to, dimensions: ["date"], rowLimit: 100, dataState: "all" }),
  });
  if (!r.ok) googleFail(r, "Search Console query", serviceEmail);
  return ((r.json?.rows as J[] | undefined) ?? []).map((x) => ({ account_id: site, date: (x.keys as string[])?.[0], clicks: Number(x.clicks ?? 0), impressions: Number(x.impressions ?? 0), position: Number(x.position ?? 0) }));
}
