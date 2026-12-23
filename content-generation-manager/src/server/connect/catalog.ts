/**
 * The connection catalogue — what a brand can connect for an SEO campaign, what each source is used
 * for, and how it is reached.
 *
 * First-party Google data, in order of preference everywhere: Windsor.ai → direct (a service-account
 * key the user creates) → OAuth sign-in (last resort; needs the agency's own Google OAuth client).
 * A password is never asked for. Every Windsor call carries the brand's selected account.
 *
 * Windsor field names used by the pullers were read from Windsor's public field lists
 * (connectors.windsor.ai/searchconsole/fields and /googleanalytics4/fields) on 2026-11-17.
 * `google_my_business` exists at Windsor but is not attached to the test workspace, so it is
 * access-checked on Windsor's cross-connector fields only.
 *
 * No server-only imports here: the /connect page imports the types.
 */

export type Route = "windsor" | "direct" | "oauth";
export type Provider = "google";
/** What the pullers do with a connection once it is ready. */
export type Feeds = "ga4" | "gsc" | "none";
/**
 * How a card behaves:
 *  account — pick the brand's account over one of the routes, then a scoped test pull proves it;
 *  key     — a paid-tool key with a real access + credit check;
 *  auto    — nothing to do: found and used by itself (GA4 BigQuery export);
 *  upload  — a file the user uploads;
 *  info    — listed so nothing is hidden; no connection is made from here.
 */
export type Kind = "account" | "key" | "auto" | "upload" | "info";
export type Need = "required" | "recommended" | "optional";

export type CatalogItem = {
  key: string;
  label: string;
  kind: Kind;
  need: Need;
  /** `required` cards are the five the build is designed around. */
  group: "required" | "optional";
  category: "Search" | "Analytics" | "Data tools" | "Local" | "Other search engines" | "Site & sales" | "Social";
  /** What the campaign builder uses it for — shown on the card. */
  use: string;
  routes: Route[];
  /** Windsor connector id(s). */
  windsor: string[];
  provider?: Provider;
  feeds: Feeds;
  accountNoun: string;
  note?: string;
  /** Shown only when the brief's geography includes one of these engines (see src/server/geo.ts). */
  engines?: ("yandex" | "baidu")[];
  /** Shown as "in scope" only when the brief's scope includes this key. */
  scope?: string;
  /** For `info` cards: where the user goes instead. */
  link?: { href: string; label: string };
};

export const CATALOG: CatalogItem[] = [
  // ── required: first-party ──
  {
    key: "gsc", label: "Google Search Console", kind: "account", need: "recommended", group: "required", category: "Search",
    use: "Which queries and pages already bring readers: clicks, impressions and position per page and query. The past-content and keyword agents use it to see what works and what to leave alone.",
    routes: ["windsor", "direct", "oauth"], windsor: ["searchconsole"], provider: "google", feeds: "gsc", accountNoun: "property",
  },
  {
    key: "ga4", label: "Google Analytics 4", kind: "account", need: "recommended", group: "required", category: "Analytics",
    use: "Which pages hold readers: sessions, engagement and time spent per landing page. The past-content agent uses it to tell strong pages from weak ones.",
    routes: ["windsor", "direct", "oauth"], windsor: ["googleanalytics4"], provider: "google", feeds: "ga4", accountNoun: "property",
  },
  // ── required: paid data tools (keys, never passwords to anyone's account) ──
  {
    key: "dataforseo", label: "DataForSEO", kind: "key", need: "recommended", group: "required", category: "Data tools",
    use: "The pages that rank for each primary keyword, so the competitive-mapping agent can read what the content has to beat.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "account",
    note: "Volumes, difficulty and competitor traffic from this tool are third-party estimates and are labelled as such wherever they appear.",
  },
  {
    key: "ahrefs", label: "Ahrefs (switched off)", kind: "key", need: "optional", group: "optional", category: "Data tools",
    use: "Backlinks, referring domains, Domain Rating, organic keywords and top pages, Brand Radar AI visibility. Shown beside DataForSEO's figures where both cover a metric — never averaged.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "workspace",
    note: "Ahrefs API v3 needs a plan that includes API access; when the plan lacks an endpoint the build says so and carries on with DataForSEO.",
  },
  {
    key: "apify", label: "Apify", kind: "key", need: "recommended", group: "required", category: "Data tools",
    use: "Reads the brand's past social posts from the handles in the brief, and sites that need a browser to load.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "account",
  },

  // ── recommended / optional ──
  {
    key: "bigquery", label: "GA4 BigQuery export", kind: "auto", need: "recommended", group: "optional", category: "Analytics",
    use: "Event-level session paths for the exact page-to-page flow of organic visitors. The GA4 reporting API only gives aggregates, so without the export the flow is reconstructed and labelled as a reconstruction.",
    routes: [], windsor: [], provider: "google", feeds: "none", accountNoun: "dataset",
    note: "Nothing to set up here. When Google access exists (OAuth sign-in or a service-account key), the property's BigQuery link is looked up and queried by itself on every pull.",
  },
  {
    key: "google_business", label: "Google Business Profile", kind: "account", need: "optional", group: "optional", category: "Local", scope: "local",
    use: "Location performance: views, calls, direction requests and reviews for each dealer or store. Read-only — nothing is ever changed on a profile.",
    routes: ["windsor"], windsor: ["google_my_business"], feeds: "none", accountNoun: "location",
    note: "Access is checked here. Local rankings and review counts in the build come from the search results themselves, so the build does not depend on this connection.",
  },
  // ── the brand's own social accounts, through Windsor.ai only (Apify is used only for other people's public content) ──
  {
    key: "facebook_organic", label: "Facebook Page (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Social",
    use: "The brand's own Page: followers, reach, engagement and video views by day — read into the E-E-A-T and media analysis.",
    routes: ["windsor"], windsor: ["facebook_organic"], feeds: "none", accountNoun: "Page",
    note: "Read-only. Pulled daily into the social table; the brand's own accounts are never scraped.",
  },
  {
    key: "instagram", label: "Instagram (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Social",
    use: "The brand's own Instagram account: followers, reach, views and engaged accounts by day.",
    routes: ["windsor"], windsor: ["instagram"], feeds: "none", accountNoun: "account",
  },
  {
    key: "youtube", label: "YouTube (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Social",
    use: "The brand's own channel: views, watch time, subscribers gained and lost, likes and comments by day — read into the media (video) analysis.",
    routes: ["windsor"], windsor: ["youtube"], feeds: "none", accountNoun: "channel",
  },
  {
    key: "linkedin_organic", label: "LinkedIn Page (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Social",
    use: "The brand's own company page: followers, impressions, engagements and page views by day.",
    routes: ["windsor"], windsor: ["linkedin_organic"], feeds: "none", accountNoun: "page",
  },
  {
    key: "tiktok_organic", label: "TikTok (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Social",
    use: "The brand's own TikTok account: followers, video views, likes and profile views by day.",
    routes: ["windsor"], windsor: ["tiktok_organic"], feeds: "none", accountNoun: "account",
  },
  // ── through Windsor.ai (the preferred route for every site connection; read-only access checks) ──
  {
    key: "bing_windsor", label: "Bing Webmaster Tools (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Other search engines",
    use: "Bing and Yahoo queries, pages and clicks for the brand's site, read through Windsor.ai (Yahoo search is served by Bing).",
    routes: ["windsor"], windsor: ["bing_webmaster"], feeds: "none", accountNoun: "site",
    note: "Preferred over the key card below. Access is checked here; Bing query data is not pulled into the build yet.",
  },
  {
    key: "google_merchant", label: "Google Merchant Center (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Site & sales",
    use: "Product feed status, disapprovals and free-listing clicks for brands that sell online.",
    routes: ["windsor"], windsor: ["google_merchant"], feeds: "none", accountNoun: "merchant account",
    note: "Read-only access check. The Merchant pillar of the health index still comes from the crawl's product markup.",
  },
  {
    key: "google_pagespeed", label: "PageSpeed Insights (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Site & sales",
    use: "Lab and field speed scores for the URLs Windsor tracks for the brand.",
    routes: ["windsor"], windsor: ["google_pagespeed"], feeds: "none", accountNoun: "URL set",
    note: "The build's own PageSpeed checks keep running; this adds Windsor's tracked history beside them.",
  },
  {
    key: "wordpress", label: "WordPress (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Site & sales",
    use: "Posts and pages as the CMS holds them — titles, status, dates — to match against the crawl.",
    routes: ["windsor"], windsor: ["wordpress"], feeds: "none", accountNoun: "site",
    note: "Read-only. Changes to a site are made only from the Execution step, each previewed and approved first.",
  },
  {
    key: "shopify", label: "Shopify (Windsor.ai)", kind: "account", need: "optional", group: "optional", category: "Site & sales",
    use: "Products, collections, orders and revenue by landing page, for brands selling on Shopify.",
    routes: ["windsor"], windsor: ["shopify"], feeds: "none", accountNoun: "store",
    note: "Read-only. Changes to a store are made only from the Execution step, each previewed and approved first.",
  },
  {
    key: "bing_webmaster", label: "Bing Webmaster Tools", kind: "key", need: "optional", group: "optional", category: "Other search engines",
    use: "Bing and Yahoo queries, pages and index status (Yahoo search is served by Bing).",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "site",
    note: "The key is checked against Bing and the brand's site is looked for in the account. Bing query data is not pulled into the build yet.",
  },
  {
    key: "yandex_webmaster", label: "Yandex Webmaster", kind: "info", need: "optional", group: "optional", category: "Other search engines", engines: ["yandex"],
    use: "Yandex queries, indexing and site quality signals — relevant only where Yandex is a main search engine.",
    routes: [], windsor: [], feeds: "none", accountNoun: "site",
    note: "Connect when the geography includes these markets (for example Russia). This brief does not, so there is nothing to connect.",
  },
  {
    key: "baidu", label: "Baidu Search Resource Platform", kind: "info", need: "optional", group: "optional", category: "Other search engines", engines: ["baidu"],
    use: "Baidu indexing and queries — relevant only for mainland China.",
    routes: [], windsor: [], feeds: "none", accountNoun: "site",
    note: "Connect when the geography includes these markets (mainland China). This brief does not, so there is nothing to connect.",
  },
  {
    key: "cms", label: "CMS (WordPress and others)", kind: "info", need: "optional", group: "optional", category: "Site & sales",
    use: "Not needed. This application only recommends: every change is delivered as a change document for a person to carry out by hand.",
    routes: [], windsor: [], feeds: "none", accountNoun: "site",
    note: "Templates, metadata, schema and the content inventory are read by the application's own crawl of the public site, so no CMS login, connector or application password is asked for — and nothing is ever written to the website.",
  },
  {
    key: "server_logs", label: "Server access logs", kind: "upload", need: "optional", group: "optional", category: "Site & sales",
    use: "How search and AI crawlers actually crawl the site: which pages Googlebot, Bingbot, GPTBot, ClaudeBot and PerplexityBot fetch, how often, and what status they get.",
    routes: [], windsor: [], feeds: "none", accountNoun: "log file",
    note: "Upload an access log (Apache / Nginx combined format, plain text or .gz, up to 60 MB). Only crawler requests are kept, summed per day, crawler, path and status; visitor lines and IP addresses are discarded.",
  },
  {
    key: "sales_sheet", label: "Sales or CRM sheet", kind: "info", need: "optional", group: "optional", category: "Site & sales",
    use: "Enquiry and sale outcomes by landing page, joined to organic landing pages by the SEO to Sales agent.",
    routes: [], windsor: [], feeds: "none", accountNoun: "sheet",
    note: "Uploaded with the brief, not here: add the enquiry or sales export on the brief form and the SEO to Sales agent reads it.",
    link: { href: "/brief", label: "Open the brief" },
  },
];

export const REQUIRED_KEYS = CATALOG.filter((c) => c.group === "required").map((c) => c.key);
export const PROVIDER_KEYS = ["dataforseo", "ahrefs", "apify"] as const;
export type ProviderKey = (typeof PROVIDER_KEYS)[number];
export const isProviderKey = (k: string): k is ProviderKey => (PROVIDER_KEYS as readonly string[]).includes(k);
export const catalogItem = (key: string) => CATALOG.find((c) => c.key === key) ?? null;
export const ROUTE_LABEL: Record<Route, string> = { windsor: "Windsor.ai", direct: "Direct", oauth: "OAuth sign-in" };
export const windsorConnectUrl = (connector: string) => `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;

/** Port 5130 is fixed for this app; CGM_PUBLIC_URL overrides it behind a proxy. */
export const OAUTH_REDIRECT = (provider: Provider, origin = "http://localhost:5130") => `${origin.replace(/\/$/, "")}/api/oauth/${provider}/callback`;

/** The three states every connection is shown in. */
export type ConnState = "ready" | "limited" | "failed" | "checking" | "pending" | "none";
