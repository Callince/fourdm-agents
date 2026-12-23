import "server-only";
import { windsorConnectUrl, type CatalogItem } from "./catalog";
import type { Access } from "./creds";
import { ConnectError, ga4ListProperties, ga4Report, gscListSites, gscQuery, type Ga4Kind, type GscDim, type GscType } from "./google";
import type { Account } from "./store";
import { windsorAccounts, windsorGet, type WOpts, type WResult } from "./windsor";

/**
 * Route-agnostic raw fetchers. Whatever the route, a fetcher returns rows in Windsor's field names,
 * and EVERY data call carries the brand's selected accounts — there is no unscoped call.
 *
 * Windsor field names below are from Windsor's public field lists (read 2026-11-17). The base lists
 * (date × query × page for Search Console; the session fields for GA4) were also run against the live
 * API in the app this one was copied from. The added fields (country, device, search_type,
 * user_engagement_duration, page_path, page_referrer, hostname) exist in those lists but have not
 * been pulled live from this app; an unknown field is dropped and reported, never guessed.
 */

type Raw = Record<string, unknown>;
export type Fetched = { rows: Raw[]; notes: string[] };

// ───────────── Search Console ─────────────

/** What a Search Console request asks for. */
export type GscMode =
  | "full" // date × query × page × country × device   (the daily window)
  | "queries" // date × query × page                      (older history, stored weekly)
  | "pages" // date × page, no query                     (page totals → the anonymised-click share; Discover)
  | "light" // date only                                 (access check, history probe)
  | "property" // date × query, NO page                     (property grain: a query's real impressions, CTR and position)
  | "site"; // date only, with position                    (property grain: the site's totals, anonymised queries included)
export type GscSurface = "web" | "image" | "video" | "news" | "discover";

const GSC_DIMS: Record<GscMode, GscDim[]> = { full: ["date", "query", "page", "country", "device"], queries: ["date", "query", "page"], pages: ["date", "page"], light: ["date"], property: ["date", "query"], site: ["date"] };
const W_GSC: Record<GscMode, string[]> = {
  full: ["account_id", "date", "query", "page", "country", "device", "clicks", "impressions", "position"],
  queries: ["account_id", "date", "query", "page", "clicks", "impressions", "position"],
  pages: ["account_id", "date", "page", "clicks", "impressions", "position"],
  light: ["account_id", "date", "clicks", "impressions"],
  property: ["account_id", "date", "query", "clicks", "impressions", "position"],
  site: ["account_id", "date", "clicks", "impressions", "position"],
};
/** Windsor's connector reports web, image, video and news; Discover is only reachable through Google's own API. */
export const WINDSOR_GSC_SURFACES: GscSurface[] = ["web", "image", "video", "news"];

// ───────────── GA4 ─────────────

const GA4_SESSION_DIMS = ["session_default_channel_group", "session_source_medium", "campaign", "landing_page", "devicecategory"];
const GA4_SESSION_METRICS = ["sessions", "engaged_sessions", "totalusers", "newusers", "screen_page_views", "conversions", "ecommerce_purchases", "purchase_revenue", "user_engagement_duration"];
export const wGa4Fields = (kind: Ga4Kind, o: { hourly?: boolean; city?: boolean } = {}): string[] =>
  kind === "sessions" ? ["account_id", "date", ...(o.hourly ? ["hour"] : []), ...GA4_SESSION_DIMS, ...(o.city ? ["city"] : []), ...GA4_SESSION_METRICS]
  : kind === "pages" ? ["account_id", "date", "session_default_channel_group", "page_path", "screen_page_views", "totalusers", "sessions", "user_engagement_duration", "conversions"]
  : kind === "events" ? ["account_id", "date", "session_default_channel_group", "event_name", "page_path", "event_count", "conversions"]
  : kind === "transitions" ? ["account_id", "session_default_channel_group", "page_path", "page_referrer", "screen_page_views"]
  : kind === "hosts" ? ["account_id", "hostname", "sessions"]
  : ["account_id", "date", "sessions", "totalusers", "conversions"];

/** Turn a failed Windsor call into an error that says what to do next. */
export function windsorFail(r: WResult, connector: string, label: string): never {
  if (r.code === "no_accounts_configured") throw Object.assign(new ConnectError(`${label} isn't attached to Windsor.ai yet`, "Open the link, sign in to the source there and tick the brand's account, then come back and check again."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "account_not_available") throw Object.assign(new ConnectError(`Windsor.ai no longer has the selected ${label} account`, "It was removed from the Windsor workspace or renamed. Re-attach it in Windsor, or pick the account again here."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "bad_key") throw new ConnectError("Windsor.ai rejected the API key", "Paste a current key from windsor.ai → Account → API key.", 401);
  if (r.code === "timeout") throw new ConnectError(`${label}: ${r.error}`, "Windsor was slow — try again; if it keeps happening the account may be very large.", 504);
  if (r.code === "network") throw new ConnectError(r.error ?? "Couldn't reach Windsor.ai", "Check the internet connection and try again.");
  if (r.code === "busy" || r.code === "bad_response") throw new ConnectError(`${label}: ${r.error}`, "Windsor.ai was busy or cut the answer short — it is tried again automatically.", 503);
  throw new ConnectError(`${label}: ${r.error ?? "Windsor.ai returned an error"}`, /permission|administrative|access/i.test(r.error ?? "") ? "The login used in Windsor.ai lacks permission on this account. Reconnect it in Windsor with a login that has access." : undefined);
}

async function w(access: Access & { route: "windsor" }, connector: string, label: string, fields: string[], accounts: string[], opts: WOpts): Promise<Fetched> {
  if (!accounts.length) throw new ConnectError(`No ${label} account is selected for this brand`); // never an unscoped pull
  const r = await windsorGet(access.key, connector, fields, { ...opts, accounts });
  if (!r.ok) windsorFail(r, connector, label);
  const notes: string[] = [];
  for (const [from, to] of Object.entries(r.renamed)) notes.push(`Windsor renamed field ${from} → ${to}`);
  if (r.dropped.length) notes.push(`Windsor did not recognise: ${r.dropped.join(", ")} — left out, so that part of the data is missing (not zero)`);
  return { rows: r.rows, notes };
}

const ids = (accounts: Account[]) => accounts.map((a) => a.id);

// ───────────── account listing (for the picker — nothing is pulled) ─────────────

export type Listing = { connector: string; label: string; connected: boolean; accounts: Account[]; error?: string; connectUrl?: string };

export async function listAccounts(item: CatalogItem, access: Access): Promise<Listing[]> {
  if (access.route === "windsor")
    return Promise.all(
      item.windsor.map(async (c) => {
        const l = await windsorAccounts(access.key, c);
        return { connector: c, label: item.label, connected: l.connected, accounts: l.accounts, error: l.error, connectUrl: l.connectUrl };
      }),
    );
  if (item.key === "ga4") return [{ connector: "googleanalytics4", label: item.label, connected: true, accounts: await ga4ListProperties(access.token, access.serviceEmail) }];
  if (item.key === "gsc") return [{ connector: "searchconsole", label: item.label, connected: true, accounts: await gscListSites(access.token, access.serviceEmail) }];
  throw new ConnectError(`${item.label} has no ${access.route} route`);
}

// ───────────── fetchers ─────────────

/**
 * Search Console rows for one surface. On Google's own API the request is paged 25,000 rows at a
 * time to the end; through Windsor the whole window comes back in one answer.
 */
export async function rawGsc(access: Access, accounts: Account[], from: string, to: string, mode: GscMode, surface: GscSurface = "web"): Promise<Fetched> {
  if (access.route === "windsor") {
    if (!WINDSOR_GSC_SURFACES.includes(surface)) return { rows: [], notes: [`${surface === "discover" ? "Discover" : surface} is not available through Windsor.ai — it is read on the direct and OAuth routes only`] };
    // Web is the connector's default surface. Other surfaces need the search_type field (slower, per Windsor's own note) and are filtered to it.
    const web = surface === "web";
    const fields = web ? W_GSC[mode] : [...W_GSC[mode].slice(0, 2), "search_type", ...W_GSC[mode].slice(2)];
    const r = await w(access, "searchconsole", "Search Console", fields, ids(accounts), { from, to, timeoutMs: mode === "light" ? 120_000 : 420_000, ...(web ? {} : { filter: [["search_type", "eq", surface]] }) });
    if (web) return r;
    const labelled = r.rows.some((x) => x.search_type != null && x.search_type !== "");
    if (!labelled) return { rows: [], notes: [...r.notes, `Windsor did not label rows by search type, so ${surface} search could not be separated — it is missing, not zero`] };
    return { rows: r.rows.filter((x) => String(x.search_type ?? "").toLowerCase() === surface), notes: r.notes };
  }
  const rows: Raw[] = [];
  const notes: string[] = [];
  // Discover has no query, country-by-device or query dimension at all; Google News is a separate type from the News tab.
  const types: GscType[] = surface === "news" ? ["news", "googleNews"] : [surface];
  for (const a of accounts)
    for (const type of types) {
      const noQuery = type === "discover" || type === "googleNews";
      const dims = noQuery ? (mode === "light" ? GSC_DIMS.light : GSC_DIMS.pages) : type === "news" && mode === "full" ? GSC_DIMS.queries : GSC_DIMS[mode];
      const r = await gscQuery(access.token, a.id, from, to, { dimensions: dims, type, serviceEmail: access.serviceEmail });
      rows.push(...r.rows);
      if (r.truncated) notes.push(`${a.name}: the ${surface} rows for ${from} → ${to} exceeded what one pull reads — the tail of that window is missing`);
    }
  return { rows, notes };
}

/** Appearances that are a listing slot (a product carousel), not a web result: their "position" is not a rank. */
export const LISTING_APPEARANCE = /merchant|shopping/i;

/**
 * How the site appeared in web search over one window (truth layer). Search Console reports appearance on its own, or
 * as a filter on query rows, so this is two questions: the totals per appearance, then — for listing-type
 * appearances — the queries inside them. Rows: {account_id, search_appearance, query?, clicks, impressions, position}.
 * A route that cannot answer returns no rows and a note; the appearance split is then missing, not zero.
 */
export async function rawGscAppearance(access: Access, accounts: Account[], from: string, to: string): Promise<Fetched> {
  const rows: Raw[] = [];
  const notes: string[] = [];
  if (access.route === "windsor") {
    const totals = await w(access, "searchconsole", "Search Console", ["account_id", "search_appearance", "clicks", "impressions", "position"], ids(accounts), { from, to, timeoutMs: 180_000 });
    notes.push(...totals.notes);
    const labelled = totals.rows.filter((x) => x.search_appearance != null && x.search_appearance !== "");
    if (!labelled.length) return { rows: [], notes: [...notes, "Windsor returned no search-appearance rows — the split between web results and product listings is missing, not zero"] };
    rows.push(...labelled);
    for (const ap of [...new Set(labelled.map((x) => String(x.search_appearance)))].filter((a) => LISTING_APPEARANCE.test(a))) {
      try {
        const q = await w(access, "searchconsole", "Search Console", ["account_id", "query", "search_appearance", "clicks", "impressions", "position"], ids(accounts), { from, to, timeoutMs: 300_000, filter: [["search_appearance", "eq", ap]] });
        const ok = q.rows.filter((x) => String(x.search_appearance ?? "") === ap && x.query != null && x.query !== "");
        if (ok.length) rows.push(...ok);
        else notes.push(`Windsor did not return queries inside ${ap} — which keywords are product listings is not known for this window`);
      } catch (e) {
        notes.push(`Queries inside ${ap} could not be read through Windsor (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — missing, not zero`);
      }
    }
    return { rows, notes };
  }
  for (const a of accounts) {
    const t = await gscQuery(access.token, a.id, from, to, { dimensions: ["searchAppearance"], type: "web", serviceEmail: access.serviceEmail });
    const totals = t.rows.map((x) => ({ ...x, search_appearance: String(x.searchAppearance ?? "") })).filter((x) => x.search_appearance);
    rows.push(...totals);
    for (const ap of totals.map((x) => x.search_appearance).filter((x) => LISTING_APPEARANCE.test(x))) {
      const q = await gscQuery(access.token, a.id, from, to, { dimensions: ["query"], type: "web", appearance: ap, serviceEmail: access.serviceEmail });
      rows.push(...q.rows.map((x) => ({ ...x, search_appearance: ap })));
      if (q.truncated) notes.push(`${a.name}: the queries inside ${ap} exceeded what one pull reads — the tail is missing`);
    }
  }
  return { rows, notes };
}

/**
 * `host` (truth layer): only sessions recorded on the brand's own hostname — a GA4 property shared with a dealer portal,
 * a microsite or a staging host otherwise adds their sessions and events to every total. `hostExact` keeps that one
 * host; without it the host and its subdomains are kept (Windsor: "contains", the nearest it offers).
 */
export async function rawGa4(access: Access, accounts: Account[], from: string, to: string, kind: Ga4Kind, o: { hourly?: boolean; city?: boolean; organicOnly?: boolean; host?: string; hostExact?: boolean } = {}): Promise<Fetched> {
  if (access.route === "windsor") {
    const conds: unknown[] = [];
    if (o.organicOnly) conds.push(["session_default_channel_group", "eq", "Organic Search"]);
    if (o.host && kind !== "hosts") conds.push(["hostname", o.hostExact ? "eq" : "contains", o.host]);
    const filter = conds.length ? { filter: conds.flatMap((c, i) => (i ? ["and", c] : [c])) } : {};
    const r = await w(access, "googleanalytics4", "Google Analytics 4", wGa4Fields(kind, o), ids(accounts), { from, to, timeoutMs: kind === "daily" || kind === "hosts" ? 120_000 : 420_000, ...filter });
    // In case the filter is ever ignored.
    return o.organicOnly ? { rows: r.rows.filter((x) => String(x.session_default_channel_group ?? "") === "Organic Search"), notes: r.notes } : r;
  }
  const rows: Raw[] = [];
  const notes: string[] = [];
  for (const a of accounts) {
    const r = await ga4Report(access.token, a.id, { from, to, kind, hourly: o.hourly, city: o.city, organicOnly: o.organicOnly, host: o.host, hostExact: o.hostExact }, access.serviceEmail);
    rows.push(...r.rows);
    if (r.truncated) notes.push(`${a.name}: more rows than this pull reads — the period is incomplete`);
  }
  return { rows, notes };
}

/** Sources the builder does not read: prove the Windsor workspace can reach the selected account. */
export async function rawReachable(access: Access, item: CatalogItem, accounts: Account[], from: string, to: string): Promise<Fetched> {
  if (access.route !== "windsor") throw new ConnectError(`${item.label} is only available through Windsor.ai`);
  return w(access, item.windsor[0], item.label, ["account_id", "account_name", "date"], ids(accounts), { from, to, timeoutMs: 120_000 });
}
