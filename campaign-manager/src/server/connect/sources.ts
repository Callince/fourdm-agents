import "server-only";
import { windsorConnectUrl, type CatalogItem } from "./catalog";
import type { Access } from "./creds";
import { ConnectError, ga4ListProperties, ga4Report, gscListSites, gscQuery } from "./google";
import { metaCreatives, metaInsights, metaListAdAccounts, metaListPages, metaOrganic } from "./meta";
import type { Account } from "./store";
import { windsorAccounts, windsorGet, type WOpts, type WResult } from "./windsor";

/**
 * Route-agnostic raw fetchers. Whatever the route, a fetcher returns rows in Windsor's field
 * names, and EVERY data call carries the brand's selected accounts — there is no unscoped call.
 *
 * Windsor field lists below were each run against the live API on 2026-11-14 (2–10 day windows,
 * one selected account) unless marked ASSUMED.
 */

type Raw = Record<string, unknown>;

/** Meta ads at ad × placement × day. Measured: 2 days of one large account = 2,838 rows in 68 s. */
export const W_META_ADS = [
  "account_id", "campaign", "campaign_objective", "adset_name", "ad_name", "publisher_platform", "platform_position", "date",
  "spend", "impressions", "reach", "clicks", "link_clicks",
  "actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_offsite_conversion_fb_pixel_custom", "actions_onsite_conversion_lead_grouped",
  "actions_offsite_conversion_fb_pixel_purchase", "action_values_purchase", "actions_video_view",
];
/** Creative copy + targeting per ad, no date dimension. `adset_targeting` arrives as a JSON string. */
export const W_META_CREATIVE = ["account_id", "campaign", "adset_name", "ad_name", "title", "body", "adset_targeting", "spend"];
export const W_META_LIGHT = ["account_id", "campaign", "date", "spend", "impressions", "clicks"];

/** Google Ads. An ad-group query returns nothing for Performance Max, hence the second, campaign-level list. */
export const W_GADS_ADGROUP = ["account_id", "campaign", "advertising_channel_type", "ad_group_name", "date", "spend", "impressions", "clicks", "conversions", "conversion_value", "video_views"];
export const W_GADS_CAMPAIGN = ["account_id", "campaign", "advertising_channel_type", "date", "spend", "impressions", "clicks", "conversions", "conversion_value", "video_views"];
/** Headlines arrive as a JSON string: [{"text": "…", …}, …]; null for non-RSA ads. */
export const W_GADS_HEADLINES = ["account_id", "campaign", "ad_group_name", "ad_group_ad_ad_responsive_search_ad_headlines", "spend"];

/** ASSUMED for connectors not attached to the test workspace: Windsor's cross-connector basic fields. */
export const W_GENERIC_ADS = ["account_id", "campaign", "date", "spend", "impressions", "clicks", "conversions"];

/**
 * GA4. Measured: `source_medium` + session metrics is rejected ("use session_source_medium");
 * `device` is the handset model, `devicecategory` the category; `conversions` = key events;
 * `session_campaign_name` does not exist (→ `campaign`); `hour` is "0".."23".
 * With `city` a mid-size property returned 26,070 rows for 2 days, without it 5,780.
 */
const GA4_DIMS = ["session_default_channel_group", "session_source_medium", "campaign", "landing_page", "devicecategory"];
const GA4_METRICS = ["sessions", "engaged_sessions", "totalusers", "newusers", "screen_page_views", "conversions", "ecommerce_purchases", "purchase_revenue"];
export const wGa4Fields = (o: { hourly?: boolean; city?: boolean }) => ["account_id", "date", ...(o.hourly ? ["hour"] : []), ...GA4_DIMS, ...(o.city ? ["city"] : []), ...GA4_METRICS];
export const wGa4EventFields = (o: { hourly?: boolean }) => ["account_id", "date", ...(o.hourly ? ["hour"] : []), ...GA4_DIMS, "event_name", "event_count"];
export const W_GA4_LIGHT = ["account_id", "date", "sessions", "totalusers", "conversions"];
export const W_GA4_EVENTS_LIGHT = ["account_id", "event_name", "event_count", "conversions"];

/** Search Console. Measured: 10 days of one site at date × query × page = 243,104 rows in 45 s; data lags ~3 days. */
export const W_GSC = ["account_id", "date", "query", "page", "clicks", "impressions", "position"];
export const W_GSC_LIGHT = ["account_id", "date", "clicks", "impressions"];

export const W_FB_PAGE = ["account_id", "account_name", "date", "page_impressions_unique", "page_impressions", "page_post_engagements", "page_follows", "page_views_total"];
export const W_INSTAGRAM = ["account_id", "account_name", "date", "reach", "views", "total_interactions", "follower_count_1d"];

/** Turn a failed Windsor call into an error that says what to do next. */
export function windsorFail(r: WResult, connector: string, label: string): never {
  if (r.code === "no_accounts_configured") throw Object.assign(new ConnectError(`${label} isn't attached to Windsor.ai yet`, "Open the link, sign in to the source there and tick the brand's account, then come back and check again."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "account_not_available") throw Object.assign(new ConnectError(`Windsor.ai no longer has the selected ${label} account`, "It was removed from the Windsor workspace or renamed. Re-attach it in Windsor, or pick the account again here."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "bad_key") throw new ConnectError("Windsor.ai rejected the API key", "Paste a current key from windsor.ai → Account → API key.");
  // `shorter`: the request was too slow or too large to arrive — the pull reads the period again in two halves.
  if (r.code === "timeout") throw Object.assign(new ConnectError(`${label}: ${r.error}`, "Windsor was slow — try again; if it keeps happening the account may be very large."), { shorter: true });
  if (r.code === "dropped" || r.code === "gateway") throw Object.assign(new ConnectError(`${label}: ${r.error}`, "The period was probably too large for one request — it is read again in shorter periods."), { shorter: true });
  if (r.code === "network") throw new ConnectError(r.error ?? "Couldn't reach Windsor.ai", "Tried three times. Check the internet connection and pull again.");
  throw new ConnectError(`${label}: ${r.error ?? "Windsor.ai returned an error"}`, /permission|administrative|access/i.test(r.error ?? "") ? "The login used in Windsor.ai lacks permission on this account. Reconnect it in Windsor with a login that has access." : undefined);
}

async function w(access: Access & { route: "windsor" }, connector: string, label: string, fields: string[], accounts: string[], opts: WOpts): Promise<{ rows: Raw[]; notes: string[] }> {
  if (!accounts.length) throw new ConnectError(`No ${label} account is selected for this brand`); // never an unscoped pull
  const r = await windsorGet(access.key, connector, fields, { ...opts, accounts });
  if (!r.ok) windsorFail(r, connector, label);
  const notes: string[] = [];
  for (const [from, to] of Object.entries(r.renamed)) notes.push(`Windsor renamed field ${from} → ${to}`);
  if (r.dropped.length) notes.push(`Windsor did not recognise: ${r.dropped.join(", ")} (left out)`);
  return { rows: r.rows, notes };
}

const ids = (accounts: Account[], connector?: string) => accounts.filter((a) => !connector || !a.connector || a.connector === connector).map((a) => a.id);

// ───────────── account listing (for the picker — nothing is pulled) ─────────────

export type Listing = { connector: string; label: string; connected: boolean; accounts: Account[]; error?: string; connectUrl?: string };
const CONNECTOR_LABEL: Record<string, string> = { facebook_organic: "Facebook Pages", instagram: "Instagram profiles" };

export async function listAccounts(item: CatalogItem, access: Access): Promise<Listing[]> {
  if (access.route === "windsor")
    return Promise.all(
      item.windsor.map(async (c) => {
        const l = await windsorAccounts(access.key, c);
        return { connector: c, label: CONNECTOR_LABEL[c] ?? item.label, connected: l.connected, accounts: l.accounts, error: l.error, connectUrl: l.connectUrl };
      }),
    );
  if (item.key === "meta_ads") return [{ connector: "facebook", label: item.label, connected: true, accounts: await metaListAdAccounts(access.token) }];
  if (item.key === "meta_pages") {
    const all = await metaListPages(access.token);
    return ["facebook_organic", "instagram"].map((c) => ({ connector: c, label: CONNECTOR_LABEL[c], connected: true, accounts: all.filter((a) => a.connector === c) }));
  }
  if (item.key === "ga4") return [{ connector: "googleanalytics4", label: item.label, connected: true, accounts: await ga4ListProperties(access.token, access.serviceEmail) }];
  if (item.key === "gsc") return [{ connector: "searchconsole", label: item.label, connected: true, accounts: await gscListSites(access.token, access.serviceEmail) }];
  throw new ConnectError(`${item.label} has no ${access.route} route`);
}

// ───────────── paid media ─────────────

export async function rawMetaAds(access: Access, accounts: Account[], from: string, to: string, light = false): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "facebook", "Meta Ads", light ? W_META_LIGHT : W_META_ADS, ids(accounts), { from, to, timeoutMs: light ? 120_000 : 600_000 });
  const rows: Raw[] = [];
  const notes: string[] = [];
  for (const a of accounts) {
    const r = await metaInsights(access.token, a.id, light ? { from, to, level: "campaign", light: true } : { from, to, level: "ad", placements: true });
    rows.push(...r.rows);
    if (r.truncated) notes.push(`${a.name}: Meta returned more pages than this pull reads — the period is incomplete`);
  }
  return { rows, notes };
}

export async function rawMetaCreatives(access: Access, accounts: Account[], from: string, to: string): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "facebook", "Meta Ads", W_META_CREATIVE, ids(accounts), { from, to, timeoutMs: 600_000 });
  const rows: Raw[] = [];
  for (const a of accounts) rows.push(...(await metaCreatives(access.token, a.id)));
  return { rows, notes: [] };
}

export async function rawWindsorAds(access: Access, connector: string, label: string, fields: string[], accounts: Account[], from: string, to: string, timeoutMs = 300_000) {
  if (access.route !== "windsor") throw new ConnectError(`${label} is only available through Windsor.ai`);
  return w(access, connector, label, fields, ids(accounts), { from, to, timeoutMs });
}

// ───────────── GA4 ─────────────

export async function rawGa4(access: Access, accounts: Account[], from: string, to: string, o: { hourly?: boolean; city?: boolean; light?: boolean } = {}): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "googleanalytics4", "Google Analytics 4", o.light ? W_GA4_LIGHT : wGa4Fields(o), ids(accounts), { from, to, timeoutMs: o.light ? 120_000 : 420_000 });
  const rows: Raw[] = [];
  const notes: string[] = [];
  for (const a of accounts) {
    const r = await ga4Report(access.token, a.id, { from, to, hourly: o.hourly, city: o.city }, access.serviceEmail);
    rows.push(...r.rows);
    if (r.truncated) notes.push(`${a.name}: more rows than this pull reads — the period is incomplete`);
  }
  return { rows, notes };
}

/** Rows of the brand's lead events (event_count by the same dimensions as the traffic rows, minus city). */
export async function rawGa4LeadEvents(access: Access, accounts: Account[], from: string, to: string, events: string[], o: { hourly?: boolean } = {}): Promise<{ rows: Raw[]; notes: string[] }> {
  const rows: Raw[] = [];
  const notes: string[] = [];
  if (!events.length) return { rows, notes };
  if (access.route === "windsor") {
    // Measured: filter=[["event_name","eq","form_submit"]] returns only that event. One call per event name.
    for (const ev of events) {
      const r = await w(access, "googleanalytics4", "Google Analytics 4", wGa4EventFields(o), ids(accounts), { from, to, timeoutMs: 300_000, filter: [["event_name", "eq", ev]] });
      rows.push(...r.rows.filter((x) => String(x.event_name ?? "").toLowerCase() === ev.toLowerCase())); // in case the filter is ever ignored
      notes.push(...r.notes);
    }
    return { rows, notes };
  }
  for (const a of accounts) rows.push(...(await ga4Report(access.token, a.id, { from, to, hourly: o.hourly, city: false, events }, access.serviceEmail)).rows);
  return { rows, notes };
}

// ───────────── Search Console ─────────────

export async function rawGsc(access: Access, accounts: Account[], from: string, to: string, light = false): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "searchconsole", "Search Console", light ? W_GSC_LIGHT : W_GSC, ids(accounts), { from, to, timeoutMs: light ? 120_000 : 420_000 });
  const rows: Raw[] = [];
  const notes: string[] = [];
  for (const a of accounts) {
    const r = await gscQuery(access.token, a.id, from, to, { serviceEmail: access.serviceEmail });
    rows.push(...r.rows);
    if (r.truncated) notes.push(`${a.name}: more rows than this pull reads — the long tail of the period is missing`);
  }
  return { rows, notes };
}

// ───────────── organic social ─────────────

export async function rawSocial(access: Access, connector: "facebook_organic" | "instagram", accounts: Account[], from: string, to: string): Promise<{ rows: Raw[]; notes: string[] }> {
  const mine = accounts.filter((a) => (a.connector ?? "facebook_organic") === connector);
  if (!mine.length) return { rows: [], notes: [] };
  if (access.route === "windsor") return w(access, connector, connector === "instagram" ? "Instagram" : "Facebook Page", connector === "instagram" ? W_INSTAGRAM : W_FB_PAGE, mine.map((a) => a.id), { from, to, timeoutMs: 180_000 });
  const rows: Raw[] = [];
  for (const a of mine) rows.push(...(await metaOrganic(access.token, { ...a, connector }, from, to)));
  return { rows, notes: [] };
}
