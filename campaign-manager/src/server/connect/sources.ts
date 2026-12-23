import "server-only";
import { windsorConnectUrl, type CatalogItem } from "./catalog";
import { MAIN_WINDSOR, type Access, type WindsorKey } from "./creds";
import { ConnectError, ga4Daily, ga4ListProperties, ga4Report, gscDaily, gscListSites, gscQuery } from "./google";
import { metaCreatives, metaInsights, metaListAdAccounts, metaListPages, metaOrganic } from "./meta";
import type { Account } from "./store";
import { normAccount, windsorAccounts, windsorGet, type WOpts, type WResult } from "./windsor";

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
/** Meta at campaign × day, no ad and no placement: the grain Ads Manager totals are on — the control for the detail rows. */
export const W_META_CONTROL = [
  "account_id", "campaign", "campaign_objective", "date", "spend", "impressions", "clicks", "link_clicks",
  "actions_lead", "actions_offsite_conversion_fb_pixel_lead", "actions_offsite_conversion_fb_pixel_custom", "actions_onsite_conversion_lead_grouped",
  "actions_offsite_conversion_fb_pixel_purchase", "action_values_purchase", "actions_video_view",
];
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
/** Site × day, no query and no page: what the Search Console performance chart shows, anonymised queries included. */
export const W_GSC_CONTROL = ["account_id", "date", "clicks", "impressions", "position"];
/** Property × day, no other dimension: what the GA4 reports snapshot shows, before thresholds and "(other)". */
export const W_GA4_CONTROL = ["account_id", "date", "sessions", "engaged_sessions", "totalusers", "screen_page_views", "conversions", "ecommerce_purchases", "purchase_revenue"];
export const W_GSC_LIGHT = ["account_id", "date", "clicks", "impressions"];

export const W_FB_PAGE = ["account_id", "account_name", "date", "page_impressions_unique", "page_impressions", "page_post_engagements", "page_follows", "page_views_total"];
export const W_INSTAGRAM = ["account_id", "account_name", "date", "reach", "views", "total_interactions", "follower_count_1d"];

/** Turn a failed Windsor call into an error that says what to do next. `via`: the Windsor.ai account it came from, when there are several. */
export function windsorFail(r: WResult, connector: string, label: string, via?: string): never {
  if (via) label = `${label} (Windsor.ai account “${via}”)`;
  if (r.code === "no_accounts_configured") throw Object.assign(new ConnectError(`${label} isn't attached to Windsor.ai yet`, "Open the link, sign in to the source there and tick the brand's account, then come back and check again."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "account_not_available") throw Object.assign(new ConnectError(`Windsor.ai no longer has the selected ${label} account`, "It was removed from the Windsor workspace or renamed. Re-attach it in Windsor, or pick the account again here."), { connectUrl: r.connectUrl ?? windsorConnectUrl(connector) });
  if (r.code === "bad_key") throw new ConnectError(`Windsor.ai rejected the API key${via ? ` of “${via}”` : ""}`, "Paste a current key from windsor.ai → Account → API key.");
  // `shorter`: the request was too slow or too large to arrive — the pull reads the period again in two halves.
  if (r.code === "timeout") throw Object.assign(new ConnectError(`${label}: ${r.error}`, "Windsor was slow — try again; if it keeps happening the account may be very large."), { shorter: true });
  if (r.code === "dropped" || r.code === "gateway") throw Object.assign(new ConnectError(`${label}: ${r.error}`, "The period was probably too large for one request — it is read again in shorter periods."), { shorter: true });
  if (r.code === "network") throw new ConnectError(r.error ?? "Couldn't reach Windsor.ai", "Tried three times. Check the internet connection and pull again.");
  throw new ConnectError(`${label}: ${r.error ?? "Windsor.ai returned an error"}`, /permission|administrative|access/i.test(r.error ?? "") ? "The login used in Windsor.ai lacks permission on this account. Reconnect it in Windsor with a login that has access." : undefined);
}

/**
 * One scoped Windsor request per Windsor.ai account the selected accounts were picked from (creds.ts → windsorKeys),
 * each with only that account's ids and that account's key. All of them must succeed: a period is stored whole or not
 * at all, so one Windsor.ai account that fails can never leave a period holding only the other account's rows.
 * `via` names the Windsor.ai account that failed, when the brand uses more than one.
 */
export async function windsorScoped(access: Access & { route: "windsor" }, connector: string, fields: string[], accounts: Account[], opts: WOpts): Promise<WResult & { via?: string }> {
  const groups = new Map<string, { key: WindsorKey; ids: string[] }>();
  for (const a of accounts) {
    const id = a.windsor ?? MAIN_WINDSOR;
    const key = access.keys.find((k) => k.id === id);
    if (!key)
      throw id === MAIN_WINDSOR
        ? new ConnectError("No main Windsor.ai API key is saved", `${a.name || a.id} was picked through the main Windsor.ai key. Save it again in Settings → Keys, or pick the account again on this card.`)
        : new ConnectError(`${a.name || a.id} was picked from a Windsor.ai account that is no longer in Settings`, "Add that Windsor.ai account again in Settings, or pick the account again on this card.");
    const g = groups.get(id) ?? groups.set(id, { key, ids: [] }).get(id)!;
    g.ids.push(a.id);
  }
  const list = [...groups.values()];
  const named = access.keys.length > 1;
  const results = await Promise.all(list.map((g) => windsorGet(g.key.key, connector, fields, { ...opts, accounts: g.ids })));
  const bad = results.findIndex((r) => !r.ok);
  if (bad >= 0) return { ...results[bad], ...(named ? { via: list[bad].key.label } : {}) };
  if (results.length === 1) return results[0];
  return {
    ok: true,
    rows: results.flatMap((r) => r.rows),
    fields: results[0].fields,
    renamed: Object.assign({}, ...results.map((r) => r.renamed)),
    dropped: [...new Set(results.flatMap((r) => r.dropped))],
    ms: Math.max(...results.map((r) => r.ms)),
  };
}

async function w(access: Access & { route: "windsor" }, connector: string, label: string, fields: string[], accounts: Account[], opts: WOpts): Promise<{ rows: Raw[]; notes: string[] }> {
  if (!accounts.length) throw new ConnectError(`No ${label} account is selected for this brand`); // never an unscoped pull
  const r = await windsorScoped(access, connector, fields, accounts, opts);
  if (!r.ok) windsorFail(r, connector, label, r.via);
  const notes: string[] = [];
  for (const [from, to] of Object.entries(r.renamed)) notes.push(`Windsor renamed field ${from} → ${to}`);
  if (r.dropped.length) notes.push(`Windsor did not recognise: ${r.dropped.join(", ")} (left out)`);
  return { rows: r.rows, notes };
}

// ───────────── account listing (for the picker — nothing is pulled) ─────────────

/** `via`: the Windsor.ai account an account is attached to (shown only when there are several). `warnings`: Windsor.ai accounts that could not be read. */
export type Listing = { connector: string; label: string; connected: boolean; accounts: (Account & { via?: string })[]; error?: string; connectUrl?: string; warnings?: string[] };
const CONNECTOR_LABEL: Record<string, string> = { facebook_organic: "Facebook Pages", instagram: "Instagram profiles" };

export async function listAccounts(item: CatalogItem, access: Access): Promise<Listing[]> {
  if (access.route === "windsor") {
    // The same key saved twice (main and added) is asked once.
    const keys = access.keys.filter((k, i) => access.keys.findIndex((x) => x.key === k.key) === i);
    const named = keys.length > 1;
    return Promise.all(
      item.windsor.map(async (c) => {
        const ls = await Promise.all(keys.map((k) => windsorAccounts(k.key, c)));
        // Every Windsor.ai account's accounts in one list; one attached to two Windsor.ai accounts is listed (and read) once, through the first.
        const seen = new Set<string>();
        const accounts: Listing["accounts"] = [];
        const warnings: string[] = [];
        ls.forEach((l, i) => {
          if (!l.connected) {
            if (named && l.code !== "no_accounts_configured") warnings.push(`Windsor.ai account “${keys[i].label}” could not be read: ${l.error ?? "no answer"}`);
            return;
          }
          for (const a of l.accounts) {
            if (seen.has(normAccount(a.id))) continue;
            seen.add(normAccount(a.id));
            accounts.push({ ...a, ...(keys[i].id !== MAIN_WINDSOR ? { windsor: keys[i].id } : {}), ...(named ? { via: keys[i].label } : {}) });
          }
        });
        const connected = ls.some((l) => l.connected);
        const why = ls.find((l) => l.code && l.code !== "no_accounts_configured") ?? ls[0];
        return { connector: c, label: CONNECTOR_LABEL[c] ?? item.label, connected, accounts, error: connected ? undefined : why.error, connectUrl: why.connectUrl, ...(warnings.length ? { warnings } : {}) };
      }),
    );
  }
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
  if (access.route === "windsor") return w(access, "facebook", "Meta Ads", light ? W_META_LIGHT : W_META_ADS, accounts, { from, to, timeoutMs: light ? 120_000 : 600_000 });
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
  if (access.route === "windsor") return w(access, "facebook", "Meta Ads", W_META_CREATIVE, accounts, { from, to, timeoutMs: 600_000 });
  const rows: Raw[] = [];
  for (const a of accounts) rows.push(...(await metaCreatives(access.token, a.id)));
  return { rows, notes: [] };
}

export async function rawWindsorAds(access: Access, connector: string, label: string, fields: string[], accounts: Account[], from: string, to: string, timeoutMs = 300_000) {
  if (access.route !== "windsor") throw new ConnectError(`${label} is only available through Windsor.ai`);
  return w(access, connector, label, fields, accounts, { from, to, timeoutMs });
}

// ───────────── GA4 ─────────────

export async function rawGa4(access: Access, accounts: Account[], from: string, to: string, o: { hourly?: boolean; city?: boolean; light?: boolean } = {}): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "googleanalytics4", "Google Analytics 4", o.light ? W_GA4_LIGHT : wGa4Fields(o), accounts, { from, to, timeoutMs: o.light ? 120_000 : 420_000 });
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
      const r = await w(access, "googleanalytics4", "Google Analytics 4", wGa4EventFields(o), accounts, { from, to, timeoutMs: 300_000, filter: [["event_name", "eq", ev]] });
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
  if (access.route === "windsor") return w(access, "searchconsole", "Search Console", light ? W_GSC_LIGHT : W_GSC, accounts, { from, to, timeoutMs: light ? 120_000 : 420_000 });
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
  if (access.route === "windsor") return w(access, connector, connector === "instagram" ? "Instagram" : "Facebook Page", connector === "instagram" ? W_INSTAGRAM : W_FB_PAGE, mine, { from, to, timeoutMs: 180_000 });
  const rows: Raw[] = [];
  for (const a of mine) rows.push(...(await metaOrganic(access.token, { ...a, connector }, from, to)));
  return { rows, notes: [] };
}

// ───────────── control totals (see reconcile.ts) ─────────────

/** Meta at campaign × day — the totals the detail rows are reconciled to. */
export async function rawMetaControl(access: Access, accounts: Account[], from: string, to: string): Promise<{ rows: Raw[]; notes: string[] }> {
  if (access.route === "windsor") return w(access, "facebook", "Meta Ads", W_META_CONTROL, accounts, { from, to, timeoutMs: 300_000 });
  const rows: Raw[] = [];
  for (const a of accounts) rows.push(...(await metaInsights(access.token, a.id, { from, to, level: "campaign" })).rows);
  return { rows, notes: [] };
}

/** GA4 at property × day, and the brand's lead events at property × day. */
export async function rawGa4Control(access: Access, accounts: Account[], from: string, to: string, events: string[]): Promise<{ rows: Raw[]; leadRows: Raw[] | null }> {
  if (access.route === "windsor") {
    const t = await w(access, "googleanalytics4", "Google Analytics 4", W_GA4_CONTROL, accounts, { from, to, timeoutMs: 180_000 });
    const leadRows: Raw[] = [];
    for (const ev of events) {
      const r = await w(access, "googleanalytics4", "Google Analytics 4", ["account_id", "date", "event_name", "event_count"], accounts, { from, to, timeoutMs: 180_000, filter: [["event_name", "eq", ev]] });
      leadRows.push(...r.rows.filter((x) => String(x.event_name ?? "").toLowerCase() === ev.toLowerCase()));
    }
    return { rows: t.rows, leadRows };
  }
  const rows: Raw[] = [];
  for (const a of accounts) rows.push(...(await ga4Daily(access.token, a.id, from, to, access.serviceEmail)));
  return { rows, leadRows: null };
}

/** Search Console at site × day. */
export async function rawGscControl(access: Access, accounts: Account[], from: string, to: string): Promise<{ rows: Raw[] }> {
  if (access.route === "windsor") return { rows: (await w(access, "searchconsole", "Search Console", W_GSC_CONTROL, accounts, { from, to, timeoutMs: 180_000 })).rows };
  const rows: Raw[] = [];
  for (const a of accounts) rows.push(...(await gscDaily(access.token, a.id, from, to, access.serviceEmail)));
  return { rows };
}
