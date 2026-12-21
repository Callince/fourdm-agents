/**
 * The connection catalogue — what a brand connects for a performance audit, what each source is used for, and how
 * it is reached (stage S1, first-party ingest).
 *
 * Routes. The brand's ad accounts and organic social are read through Windsor.ai only. GA4 and Search Console keep
 * their three routes, in order of preference: Windsor.ai → direct (a service-account key the user creates) → OAuth
 * sign-in. A password is never asked for. EVERY Windsor call carries the brand's selected account — there is no
 * unscoped call anywhere in this slice.
 *
 * Windsor connector ids (`facebook`, `google_ads`, `linkedin`, `facebook_organic`, `instagram`, `youtube`,
 * `linkedin_organic`, `googleanalytics4`, `searchconsole`) are the ones the sibling Campaign Manager checked against
 * the live API on 2026-11-14. Field lists are in sources.ts with what was measured and what is assumed.
 *
 * No server-only imports here: the /connect page imports the types.
 */

export type Route = "windsor" | "direct" | "oauth";
export type Provider = "google";
/** What the pullers do with a connection once it is ready. */
export type Feeds = "ga4" | "gsc" | "ads" | "social" | "none";
/**
 * How a card behaves:
 *  account — pick the brand's account over one of the routes, then a scoped test pull proves it;
 *  key     — a tool key with a real access (and, for paid tools, credit) check;
 *  auto    — nothing to do: found and used by itself (GA4 BigQuery export);
 *  upload  — a file the user uploads (the lead sheet).
 */
export type Kind = "account" | "key" | "auto" | "upload";
export type Need = "required" | "recommended" | "optional";
export type Category = "Paid media" | "Analytics" | "Search" | "Organic social" | "Leads & CRM" | "Competitor data";

export type CatalogItem = {
  key: string;
  label: string;
  kind: Kind;
  need: Need;
  /** `required` cards are the four the brief is designed around. */
  group: "required" | "optional";
  category: Category;
  /** What the brief uses it for — shown on the card. */
  use: string;
  /** What the brief goes without when it is missing — shown on the page and listed by S1 in the report. */
  impact: string;
  routes: Route[];
  /** Windsor connector id(s). organic_social spans several. */
  windsor: string[];
  provider?: Provider;
  feeds: Feeds;
  /** `ad_rows.platform` for paid sources. */
  platform?: string;
  accountNoun: string;
  note?: string;
  /** For `upload` cards: where the file is added. */
  link?: { href: string; label: string };
};

export const CATALOG: CatalogItem[] = [
  // ── required: the four the brief is built on ──
  {
    key: "meta_ads", label: "Meta Ads", kind: "account", need: "required", group: "required", category: "Paid media",
    use: "Facebook and Instagram campaigns down to ad set, ad and placement, every day — spend, reach and frequency, clicks, leads, video views — plus the account's own monthly totals for the reconciliation check.",
    impact: "No Meta ad data — Meta campaigns are left out of the forensics, the indices and the budget split; learning health, fragmentation and frequency saturation cannot be measured.",
    routes: ["windsor"], windsor: ["facebook"], feeds: "ads", platform: "meta", accountNoun: "ad account",
  },
  {
    key: "google_ads", label: "Google Ads", kind: "account", need: "required", group: "required", category: "Paid media",
    use: "Search, Performance Max, YouTube and Display campaigns by ad group and day, with search terms, keyword Quality Score and search impression share — plus the account's monthly totals for the reconciliation check.",
    impact: "No Google Ads data — search waste, impression-share loss and the Quality Score mix cannot be measured, and Google campaigns are left out of the forensics and the budget split.",
    routes: ["windsor"], windsor: ["google_ads"], feeds: "ads", platform: "google_ads", accountNoun: "account",
    note: "Windsor.ai only: Google's own Ads API needs an approved developer token.",
  },
  {
    key: "ga4", label: "Google Analytics 4", kind: "account", need: "required", group: "required", category: "Analytics",
    use: "What paid clicks did on the site: sessions, engagement, pages, events and key events by channel, source, campaign, landing page, device and city — the basis of the intent tiers and the funnel.",
    impact: "No GA4 data — click-to-session integrity, intent depth, the funnel with its drop-offs, path flows and the audience segments cannot be built.",
    routes: ["windsor", "direct", "oauth"], windsor: ["googleanalytics4"], provider: "google", feeds: "ga4", accountNoun: "property",
  },
  {
    key: "gsc", label: "Google Search Console", kind: "account", need: "required", group: "required", category: "Search",
    use: "Brand and non-brand queries by day — whether awareness spend moved brand search, and the brand's organic search presence.",
    impact: "No Search Console data — brand search lift cannot be measured and organic search share of voice has no first-party side.",
    routes: ["windsor", "direct", "oauth"], windsor: ["searchconsole"], provider: "google", feeds: "gsc", accountNoun: "property",
  },

  // ── recommended ──
  {
    key: "lead_sheet", label: "Lead sheet or CRM export", kind: "upload", need: "recommended", group: "optional", category: "Leads & CRM",
    use: "Each lead with its campaign (utm), stage and whether it was qualified or won — the source of truth for lead quality, which a platform's lead count cannot show.",
    impact: "No lead sheet — the Lead Quality Index is not computed and cheap leads cannot be told from good ones; verdicts rest on the platforms' own lead counts.",
    routes: [], windsor: [], feeds: "none", accountNoun: "sheet",
    note: "Upload an .xlsx or .csv export with the measurement brief. Columns are matched by name (date, utm_campaign or campaign, source, stage or status, qualified, won, value, city); what could not be matched is listed.",
    link: { href: "/brief", label: "Add it on the measurement brief" },
  },
  {
    key: "organic_social", label: "Organic social — Facebook, Instagram, YouTube, LinkedIn", kind: "account", need: "recommended", group: "optional", category: "Organic social",
    use: "The brand's own pages and profiles: daily reach, engagement and followers, and its posts — the brand's side of social share of voice.",
    impact: "No organic social data — social share of voice has no first-party side and the brand's own posting is not compared with competitors'.",
    routes: ["windsor"], windsor: ["facebook_organic", "instagram", "youtube", "linkedin_organic"], feeds: "social", accountNoun: "page or profile",
  },
  {
    key: "linkedin_ads", label: "LinkedIn Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Sponsored content and lead-gen form campaigns by day, where the brand advertises on LinkedIn.",
    impact: "No LinkedIn Ads data — LinkedIn campaigns, if any ran, are not in the audit.",
    routes: ["windsor"], windsor: ["linkedin"], feeds: "ads", platform: "linkedin", accountNoun: "account",
  },
  {
    key: "tiktok_ads", label: "TikTok Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "In-feed, Spark and TopView campaigns by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No TikTok Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["tiktok"], feeds: "ads", platform: "tiktok", accountNoun: "account",
  },
  {
    key: "microsoft_ads", label: "Microsoft Ads (Bing)", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Search and audience campaigns on Bing by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Microsoft Ads (Bing) data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["bing"], feeds: "ads", platform: "bing", accountNoun: "account",
  },
  {
    key: "snapchat_ads", label: "Snapchat Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Snap and Story ad campaigns by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Snapchat Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["snapchat"], feeds: "ads", platform: "snapchat", accountNoun: "account",
  },
  {
    key: "pinterest_ads", label: "Pinterest Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Promoted Pin campaigns by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Pinterest Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["pinterest"], feeds: "ads", platform: "pinterest", accountNoun: "account",
  },
  {
    key: "x_ads", label: "X (Twitter) Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Promoted post campaigns on X by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No X (Twitter) Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["twitter"], feeds: "ads", platform: "x", accountNoun: "account",
  },
  {
    key: "reddit_ads", label: "Reddit Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Promoted post campaigns on Reddit by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Reddit Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["reddit"], feeds: "ads", platform: "reddit", accountNoun: "account",
  },
  {
    key: "dv360", label: "Display & Video 360", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Programmatic display and video campaigns bought through DV360 by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Display & Video 360 data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["dv360"], feeds: "ads", platform: "dv360", accountNoun: "account",
  },
  {
    key: "amazon_ads", label: "Amazon Ads", kind: "account", need: "optional", group: "optional", category: "Paid media",
    use: "Sponsored Products, Brands and Display campaigns by day. Campaign × day spend, impressions, clicks and conversions, where the brand advertises there.",
    impact: "No Amazon Ads data — its campaigns, if any ran, are not in the measurement.",
    routes: ["windsor"], windsor: ["amazon_ads"], feeds: "ads", platform: "amazon_ads", accountNoun: "account",
  },
  {
    key: "bigquery", label: "GA4 BigQuery export", kind: "auto", need: "recommended", group: "optional", category: "Analytics",
    use: "User-level sessions and exact page paths. The GA4 reporting API only gives aggregates, so without the export the audience work runs at aggregate depth and paths are reconstructed — and both are labelled as such.",
    impact: "No BigQuery export — the audience stage runs at aggregate depth: no user-level segments, attribution paths or look-alike model, and page paths are a reconstruction.",
    routes: [], windsor: [], provider: "google", feeds: "none", accountNoun: "dataset",
    note: "Nothing to set up here. When Google access exists (OAuth sign-in or a service-account key), the property's BigQuery link is looked up and used by itself on every pull.",
  },

  // ── keys: competitor and market data (never a password to anyone's account) ──
  {
    key: "apify", label: "Apify", kind: "key", need: "recommended", group: "optional", category: "Competitor data",
    use: "Competitor ads from the Meta Ad Library and Google's Ads Transparency Center — the two sources with no official route. Metered against the brief's cost cap.",
    impact: "No Apify token — competitor ads cannot be pulled, so ad share of voice and the competitor spend ranges are not available.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "account",
  },
  {
    key: "dataforseo", label: "DataForSEO", kind: "key", need: "recommended", group: "optional", category: "Competitor data",
    use: "Search presence of the brand and its competitors (DataForSEO Labs). Third-party estimates, labelled as such. Metered against the brief's cost cap.",
    impact: "No DataForSEO — search share of voice and competitor organic traffic ranges are not available.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "account",
  },
  {
    key: "instagram", label: "Instagram API (direct from Meta)", kind: "key", need: "optional", group: "optional", category: "Organic social",
    use: "The brand's own Instagram professional account read straight from Meta: reach, views and interactions by day, and every post and reel with its reach, views, likes, comments, shares and saves. With a Facebook Login token it also reads competitors' public posts (Business Discovery). Free.",
    impact: "No Instagram token — Instagram is read through Windsor.ai if that is connected; competitor Instagram posts are not read, so social share of voice leaves Instagram out.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "token",
    note: "A long-lived access token from the Meta App Dashboard. Instagram Login token (IGAA…): permissions instagram_business_basic and instagram_business_manage_insights. Facebook Login token (EAA…): instagram_basic, instagram_manage_insights, pages_show_list and pages_read_engagement. Standard Access is enough for accounts the agency owns or manages. Instagram Login tokens are renewed here every week; Facebook Login tokens must be replaced when they expire.",
  },
  {
    key: "youtube", label: "YouTube Data API key", kind: "key", need: "optional", group: "optional", category: "Competitor data",
    use: "Competitors' public YouTube videos with views, likes and comments. Free within Google's daily quota.",
    impact: "No YouTube key — competitor YouTube videos are not read, so social share of voice leaves YouTube out.",
    routes: ["direct"], windsor: [], feeds: "none", accountNoun: "key",
  },
];

export const REQUIRED_KEYS = CATALOG.filter((c) => c.group === "required").map((c) => c.key);
export const PROVIDER_KEYS = ["apify", "dataforseo", "instagram", "youtube"] as const;
export type ProviderKey = (typeof PROVIDER_KEYS)[number];
export const isProviderKey = (k: string): k is ProviderKey => (PROVIDER_KEYS as readonly string[]).includes(k);
export const catalogItem = (key: string) => CATALOG.find((c) => c.key === key) ?? null;
export const ROUTE_LABEL: Record<Route, string> = { windsor: "Windsor.ai", direct: "Direct", oauth: "OAuth sign-in" };
export const windsorConnectUrl = (connector: string) => `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;
/** What one Windsor connector is called on the account picker (organic_social spans several). */
export const CONNECTOR_LABEL: Record<string, string> = {
  facebook: "Meta ad accounts", google_ads: "Google Ads accounts", linkedin: "LinkedIn ad accounts", tiktok: "TikTok Ads accounts", bing: "Microsoft Ads (Bing) accounts", snapchat: "Snapchat Ads accounts", pinterest: "Pinterest Ads accounts", twitter: "X (Twitter) Ads accounts", reddit: "Reddit Ads accounts", dv360: "Display & Video 360 accounts", amazon_ads: "Amazon Ads accounts", googleanalytics4: "GA4 properties", searchconsole: "Search Console properties",
  facebook_organic: "Facebook Pages", instagram: "Instagram profiles", youtube: "YouTube channels", linkedin_organic: "LinkedIn Pages",
};
/** `social_rows.platform` of each organic connector. */
export const SOCIAL_PLATFORM: Record<string, string> = { facebook_organic: "facebook", instagram: "instagram", youtube: "youtube", linkedin_organic: "linkedin" };

/** Port 5140 is fixed for this app; BMM_PUBLIC_URL overrides it behind a proxy. */
export const OAUTH_REDIRECT = (provider: Provider, origin = "http://localhost:5140") => `${origin.replace(/\/$/, "")}/api/oauth/${provider}/callback`;

/** The three states every connection is shown in. */
export type ConnState = "ready" | "limited" | "failed" | "checking" | "pending" | "none";

/** Every paid platform the app reads, in display order: ad_rows.platform → its catalog key and label. The first two are the required ones. */
export const PAID_SOURCES: { platform: string; key: string; label: string; required: boolean }[] =
  CATALOG.filter((c) => c.feeds === "ads" && c.platform).map((c) => ({ platform: c.platform!, key: c.key, label: c.label, required: c.group === "required" }));
