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
 * documentation; the request builders and row mappers are unit-tested (scripts/s1-test.mts).
 */

export class ConnectError extends Error {
  constructor(message: string, public hint?: string, public status?: number) {
    super(message);
  }
}

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_READ_SCOPES = ["https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly"];
/** Read-only BigQuery — asked for so the GA4 export can be found and queried without any user action. */
export const BIGQUERY_SCOPE = "https://www.googleapis.com/auth/bigquery.readonly";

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
const g = globalThis as unknown as { __cgmGoogleTokens?: Map<string, Cached> };
const cache = (g.__cgmGoogleTokens ??= new Map<string, Cached>());
export const clearGoogleTokenCache = () => cache.clear();

type J = Record<string, unknown>;
export async function googleHttp(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ ok: boolean; status: number; json: J | null }> {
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
  const r = await googleHttp(key.token_uri ?? GOOGLE_TOKEN_URL, {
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

export function googleFail(r: { status: number; json: J | null }, what: string, serviceEmail?: string): never {
  const err = (r.json?.error ?? {}) as J;
  const msg = String(err.message ?? `HTTP ${r.status}`).slice(0, 300);
  const who = serviceEmail ? `the service account (${serviceEmail})` : "the signed-in Google account";
  if (r.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(msg))
    throw new ConnectError(`${what}: the API is not enabled in the Google Cloud project`, "Enable the Google Analytics Data API, Google Analytics Admin API and Google Search Console API in that project, wait a minute, then check again.", 403);
  if (r.status === 403) throw new ConnectError(`${what}: ${who} has no access`, what.startsWith("GA4") ? `Add ${who} as a Viewer in GA4 → Admin → Property access management.` : `Add ${who} as a user in Search Console → Settings → Users and permissions.`, 403);
  if (r.status === 401) throw new ConnectError(`${what}: Google rejected the credentials`, "Reconnect, then check again.", 401);
  throw new ConnectError(`${what}: ${msg}`, undefined, r.status);
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

// ───────────── GA4 ─────────────

export type GAccount = { id: string; name: string };
const auth = bearer;
const http = googleHttp;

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

/** Data API name → the Windsor field name the normalisers read. */
const GA4_DIM_FIELD: Record<string, string> = {
  sessionDefaultChannelGroup: "session_default_channel_group", sessionSourceMedium: "session_source_medium", sessionCampaignName: "campaign", landingPage: "landing_page",
  deviceCategory: "devicecategory", city: "city", pagePath: "page_path", pageReferrer: "page_referrer", hostName: "hostname", eventName: "event_name",
};
const GA4_METRIC_FIELD: Record<string, string> = {
  sessions: "sessions", engagedSessions: "engaged_sessions", totalUsers: "totalusers", newUsers: "newusers", screenPageViews: "screen_page_views", keyEvents: "conversions",
  ecommercePurchases: "ecommerce_purchases", purchaseRevenue: "purchase_revenue", userEngagementDuration: "user_engagement_duration", eventCount: "event_count",
};
const SESSION_DIMS = ["sessionDefaultChannelGroup", "sessionSourceMedium", "sessionCampaignName", "landingPage", "deviceCategory"];
const SESSION_METRICS = ["sessions", "engagedSessions", "totalUsers", "newUsers", "screenPageViews", "keyEvents", "ecommercePurchases", "purchaseRevenue", "userEngagementDuration"];

/** The GA4 reports this app runs. Each maps to one Windsor field list in sources.ts. */
export type Ga4Kind = "sessions" | "pages" | "events" | "transitions" | "hosts" | "daily";
export type Ga4ReportOpts = { from: string; to: string; kind?: Ga4Kind; hourly?: boolean; city?: boolean; organicOnly?: boolean; limit?: number; maxRows?: number;
  /** Only sessions on this hostname (truth layer). `exact` = that host alone; otherwise the host and its subdomains. */
  host?: string; hostExact?: boolean };

/** Build one runReport body. Exported for the tests. */
export function ga4ReportBody(o: Ga4ReportOpts, offset = 0) {
  const kind = o.kind ?? "sessions";
  const date = o.hourly ? "dateHour" : "date";
  const shape: Record<Ga4Kind, { d: string[]; m: string[] }> = {
    sessions: { d: [date, ...SESSION_DIMS, ...((o.city ?? !o.hourly) ? ["city"] : [])], m: SESSION_METRICS },
    pages: { d: ["date", "sessionDefaultChannelGroup", "pagePath"], m: ["screenPageViews", "totalUsers", "sessions", "userEngagementDuration", "keyEvents"] },
    events: { d: ["date", "sessionDefaultChannelGroup", "eventName", "pagePath"], m: ["eventCount", "keyEvents"] },
    transitions: { d: ["sessionDefaultChannelGroup", "pagePath", "pageReferrer"], m: ["screenPageViews"] },
    hosts: { d: ["hostName"], m: ["sessions"] },
    daily: { d: ["date"], m: ["sessions", "totalUsers", "keyEvents"] },
  };
  const body: J = {
    dateRanges: [{ startDate: o.from, endDate: o.to }], limit: String(o.limit ?? 100000), offset: String(offset), keepEmptyRows: false,
    dimensions: shape[kind].d.map((name) => ({ name })), metrics: shape[kind].m.map((name) => ({ name })),
  };
  const filters: J[] = [];
  if (o.organicOnly) filters.push({ filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { matchType: "EXACT", value: "Organic Search" } } });
  if (o.host && kind !== "hosts") filters.push({ filter: { fieldName: "hostName", stringFilter: o.hostExact
    ? { matchType: "EXACT", value: o.host, caseSensitive: false }
    : { matchType: "FULL_REGEXP", value: `^(.*\\.)?${o.host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, caseSensitive: false } } });
  if (filters.length === 1) body.dimensionFilter = filters[0];
  else if (filters.length > 1) body.dimensionFilter = { andGroup: { expressions: filters } };
  return body;
}

/** One runReport page → Windsor-shaped rows. Pure — exported for the tests. */
export function ga4Rows(json: J | null, propertyId: string): Record<string, unknown>[] {
  const dh = ((json?.dimensionHeaders as J[] | undefined) ?? []).map((h) => String(h.name));
  const mh = ((json?.metricHeaders as J[] | undefined) ?? []).map((h) => String(h.name));
  return ((json?.rows as J[] | undefined) ?? []).map((row) => {
    const out: Record<string, unknown> = { account_id: propertyId };
    ((row.dimensionValues as J[] | undefined) ?? []).forEach((v, i) => {
      const name = dh[i];
      const val = String(v.value ?? "");
      if (name === "date") out.date = val;
      else if (name === "dateHour") {
        out.date = val.slice(0, 8);
        out.hour = val.slice(8, 10);
      } else out[GA4_DIM_FIELD[name] ?? name] = val === "(not set)" ? "" : val;
    });
    ((row.metricValues as J[] | undefined) ?? []).forEach((v, i) => {
      out[GA4_METRIC_FIELD[mh[i]] ?? mh[i]] = Number(v.value ?? 0);
    });
    return out;
  });
}

/** runReport, paged until the last row (so nothing is cut off), returned as Windsor-shaped rows. */
export async function ga4Report(token: string, propertyId: string, o: Ga4ReportOpts, serviceEmail?: string): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  const max = o.maxRows ?? 600_000;
  let offset = 0;
  for (;;) {
    const r = await http(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`, { method: "POST", headers: auth(token), body: JSON.stringify(ga4ReportBody(o, offset)), timeoutMs: 180_000 });
    if (!r.ok) googleFail(r, "GA4 report", serviceEmail);
    const page = ga4Rows(r.json, propertyId);
    rows.push(...page);
    offset += page.length;
    const total = Number(r.json?.rowCount ?? 0);
    if (!page.length || offset >= total) return { rows, truncated: false };
    if (rows.length >= max) return { rows, truncated: true };
  }
}

/** Names of the property's key events (Admin API). Used to mark events and to count conversions on BigQuery paths. */
export async function ga4KeyEvents(token: string, propertyId: string, serviceEmail?: string): Promise<string[]> {
  const r = await http(`https://analyticsadmin.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}/keyEvents?pageSize=200`, { headers: auth(token), timeoutMs: 30_000 });
  if (!r.ok) googleFail(r, "GA4 key events", serviceEmail);
  return ((r.json?.keyEvents as J[] | undefined) ?? []).map((k) => String(k.eventName ?? "")).filter(Boolean);
}

// ───────────── Search Console ─────────────

export async function gscListSites(token: string, serviceEmail?: string): Promise<GAccount[]> {
  const r = await http("https://www.googleapis.com/webmasters/v3/sites", { headers: auth(token) });
  if (!r.ok) googleFail(r, "Search Console site list", serviceEmail);
  return ((r.json?.siteEntry as J[] | undefined) ?? [])
    .filter((s) => String(s.permissionLevel ?? "") !== "siteUnverifiedUser")
    .map((s) => ({ id: String(s.siteUrl), name: String(s.siteUrl).replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, "") + (String(s.siteUrl).startsWith("sc-domain:") ? " (domain)" : "") }));
}

export type GscDim = "date" | "query" | "page" | "country" | "device" | "searchAppearance";
/** Search Console's API names: `news` here is the News tab of web search; Google News itself is `googleNews`. */
export type GscType = "web" | "image" | "video" | "news" | "discover" | "googleNews";
/** `appearance`: only rows of this search appearance (Search Console allows it as a filter on query rows, not as a second dimension). */
export type GscQueryOpts = { dimensions?: GscDim[]; type?: GscType; maxRows?: number; serviceEmail?: string; appearance?: string };
export const GSC_PAGE = 25000;

/** One searchAnalytics.query body. Exported for the tests. */
export function gscBody(from: string, to: string, o: GscQueryOpts, startRow = 0) {
  return {
    startDate: from, endDate: to, dimensions: o.dimensions ?? ["date", "query", "page"], type: o.type ?? "web", rowLimit: GSC_PAGE, startRow, dataState: "all",
    ...(o.appearance ? { dimensionFilterGroups: [{ filters: [{ dimension: "searchAppearance", operator: "equals", expression: o.appearance }] }] } : {}),
  };
}
/** One response page → Windsor-shaped rows. Pure — exported for the tests. */
export function gscRows(json: J | null, site: string, o: GscQueryOpts): Record<string, unknown>[] {
  const dims = o.dimensions ?? ["date", "query", "page"];
  const type = o.type === "googleNews" ? "news" : (o.type ?? "web");
  return ((json?.rows as J[] | undefined) ?? []).map((x) => {
    const k = (x.keys as string[] | undefined) ?? [];
    const out: Record<string, unknown> = { account_id: site, search_type: type, clicks: Number(x.clicks ?? 0), impressions: Number(x.impressions ?? 0), position: Number(x.position ?? 0) };
    dims.forEach((d, i) => (out[d] = k[i] ?? ""));
    return out;
  });
}

/**
 * searchAnalytics.query, paged 25,000 rows at a time until a short page comes back — the long tail is
 * read in full, not cut at the first page. `truncated` is true only when `maxRows` stopped it.
 */
export async function gscQuery(token: string, site: string, from: string, to: string, opts: GscQueryOpts = {}): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> {
  const rows: Record<string, unknown>[] = [];
  const max = opts.maxRows ?? 1_500_000;
  for (let start = 0; ; start += GSC_PAGE) {
    const r = await http(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: "POST", headers: auth(token), timeoutMs: 180_000, body: JSON.stringify(gscBody(from, to, opts, start)) });
    if (!r.ok) googleFail(r, "Search Console query", opts.serviceEmail);
    const page = gscRows(r.json, site, opts);
    rows.push(...page);
    if (page.length < GSC_PAGE) return { rows, truncated: false };
    if (rows.length >= max) return { rows, truncated: true };
  }
}
