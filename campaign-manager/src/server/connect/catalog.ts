/**
 * The connection catalog — what a brand can connect, what each source is used for, and which
 * routes exist for it. Order of preference everywhere: Windsor.ai → direct (paste a token/key) →
 * OAuth sign-in (last resort, needs the agency's own OAuth app).
 *
 * Windsor connector ids were checked against the live API on 2026-11-14 with
 * GET connectors.windsor.ai/<id>/fields: an id Windsor knows answers either a field list or
 * "No <id> accounts are configured…"; an id it does not know answers "We don't have this
 * connector yet!". `verified: "live"` = this workspace has the connector attached and a scoped
 * data pull was run with the listed fields; `verified: "exists"` = the id exists at Windsor but
 * nothing is attached here, so the field list is the cross-connector basic set (assumed) and the
 * unknown-field retry is the safety net. WhatsApp Business has no Windsor connector (checked:
 * `whatsapp`, `whatsapp_business` → "We don't have this connector yet!").
 *
 * No server-only imports here: the /connect page imports the types.
 */

export type Route = "windsor" | "direct" | "oauth";
export type Provider = "meta" | "google";
/** What the pullers do with a connection once it is ready. */
export type Feeds = "ads" | "ga4" | "gsc" | "social" | "none";

export type CatalogItem = {
  key: string;
  label: string;
  group: "required" | "optional";
  category: "Paid media" | "Analytics" | "Search" | "Organic social" | "Commerce & CRM" | "Messaging";
  /** What the campaign builder uses it for — shown on the card. */
  use: string;
  routes: Route[];
  /** Windsor connector id(s). meta_pages spans two connectors (Facebook Pages + Instagram). */
  windsor: string[];
  /** Which sign-in / token family serves the direct and OAuth routes. */
  provider?: Provider;
  feeds: Feeds;
  /** `ad_rows.platform` for paid sources. */
  platform?: string;
  verified: "live" | "exists" | "none";
  /** What the account picker calls one account. */
  accountNoun: string;
  note?: string;
};

export const CATALOG: CatalogItem[] = [
  // ── required ──
  {
    key: "meta_ads", label: "Meta Ad accounts", group: "required", category: "Paid media",
    use: "Past Facebook & Instagram campaigns down to ad set, ad, placement and creative copy — the basis for the past-campaign verdicts, benchmarks and CPL forecast.",
    routes: ["windsor", "direct", "oauth"], windsor: ["facebook"], provider: "meta", feeds: "ads", platform: "meta", verified: "live", accountNoun: "ad account",
  },
  {
    key: "meta_pages", label: "Meta Pages & Instagram", group: "required", category: "Organic social",
    use: "Organic reach, engagement and follower growth of the brand's Facebook Page and Instagram profile — context for the brand analysis and audience buckets.",
    routes: ["windsor", "direct", "oauth"], windsor: ["facebook_organic", "instagram"], provider: "meta", feeds: "social", verified: "live", accountNoun: "page or profile",
  },
  {
    key: "ga4", label: "Google Analytics 4", group: "required", category: "Analytics",
    use: "Sessions, key events and leads by channel, campaign, landing page, device and city — daily for planning, hourly for the live funnel.",
    routes: ["windsor", "direct", "oauth"], windsor: ["googleanalytics4"], provider: "google", feeds: "ga4", verified: "live", accountNoun: "property",
  },
  {
    key: "gsc", label: "Google Search Console", group: "required", category: "Search",
    use: "Organic queries and landing pages with clicks, impressions and position — demand signals for keywords, messaging and the search split.",
    routes: ["windsor", "direct", "oauth"], windsor: ["searchconsole"], provider: "google", feeds: "gsc", verified: "live", accountNoun: "site",
  },

  // ── optional: paid media ──
  { key: "google_ads", label: "Google Ads", group: "optional", category: "Paid media", use: "Search, Performance Max, Display, Demand Gen and YouTube campaign history by campaign and ad group.", routes: ["windsor"], windsor: ["google_ads"], feeds: "ads", platform: "google_ads", verified: "live", accountNoun: "account", note: "Windsor only: Google's own Ads API needs an approved Cloud project, which is slower to set up than Windsor." },
  { key: "bing", label: "Microsoft (Bing) Ads", group: "optional", category: "Paid media", use: "Microsoft Search and Audience network campaign history.", routes: ["windsor"], windsor: ["bing"], feeds: "ads", platform: "bing", verified: "exists", accountNoun: "account" },
  { key: "linkedin_ads", label: "LinkedIn Ads", group: "optional", category: "Paid media", use: "Sponsored content and lead-gen form campaign history.", routes: ["windsor"], windsor: ["linkedin"], feeds: "ads", platform: "linkedin", verified: "exists", accountNoun: "account" },
  { key: "tiktok_ads", label: "TikTok Ads", group: "optional", category: "Paid media", use: "TikTok campaign and ad group history.", routes: ["windsor"], windsor: ["tiktok"], feeds: "ads", platform: "tiktok", verified: "exists", accountNoun: "advertiser" },
  { key: "x_ads", label: "X (Twitter) Ads", group: "optional", category: "Paid media", use: "Promoted post campaign history.", routes: ["windsor"], windsor: ["twitter"], feeds: "ads", platform: "x", verified: "exists", accountNoun: "account" },
  { key: "snapchat", label: "Snapchat Ads", group: "optional", category: "Paid media", use: "Snap campaign history.", routes: ["windsor"], windsor: ["snapchat"], feeds: "ads", platform: "snapchat", verified: "exists", accountNoun: "account" },
  { key: "pinterest", label: "Pinterest Ads", group: "optional", category: "Paid media", use: "Promoted pin campaign history.", routes: ["windsor"], windsor: ["pinterest"], feeds: "ads", platform: "pinterest", verified: "exists", accountNoun: "account" },
  { key: "dv360", label: "Display & Video 360", group: "optional", category: "Paid media", use: "Programmatic display and video history.", routes: ["windsor"], windsor: ["dv360"], feeds: "ads", platform: "dv360", verified: "exists", accountNoun: "advertiser" },
  { key: "cm360", label: "Campaign Manager 360", group: "optional", category: "Paid media", use: "Ad-server delivery across programmatic and direct buys.", routes: ["windsor"], windsor: ["cm360"], feeds: "ads", platform: "cm360", verified: "exists", accountNoun: "profile" },
  { key: "tradedesk", label: "The Trade Desk", group: "optional", category: "Paid media", use: "Programmatic campaign history.", routes: ["windsor"], windsor: ["tradedesk"], feeds: "ads", platform: "tradedesk", verified: "exists", accountNoun: "advertiser" },
  { key: "amazon_ads", label: "Amazon Ads", group: "optional", category: "Paid media", use: "Sponsored products, brands and display history.", routes: ["windsor"], windsor: ["amazon_ads"], feeds: "ads", platform: "amazon_ads", verified: "exists", accountNoun: "profile" },
  { key: "reddit_ads", label: "Reddit Ads", group: "optional", category: "Paid media", use: "Reddit campaign history.", routes: ["windsor"], windsor: ["reddit"], feeds: "ads", platform: "reddit", verified: "exists", accountNoun: "account" },
  { key: "quora_ads", label: "Quora Ads", group: "optional", category: "Paid media", use: "Quora campaign history.", routes: ["windsor"], windsor: ["quora"], feeds: "ads", platform: "quora", verified: "exists", accountNoun: "account" },
  { key: "apple_search_ads", label: "Apple Search Ads", group: "optional", category: "Paid media", use: "App Store search campaign history.", routes: ["windsor"], windsor: ["apple_search_ads"], feeds: "ads", platform: "apple_search_ads", verified: "exists", accountNoun: "organisation" },
  { key: "criteo", label: "Criteo", group: "optional", category: "Paid media", use: "Retargeting campaign history.", routes: ["windsor"], windsor: ["criteo"], feeds: "ads", platform: "criteo", verified: "exists", accountNoun: "advertiser" },
  { key: "taboola", label: "Taboola", group: "optional", category: "Paid media", use: "Native campaign history.", routes: ["windsor"], windsor: ["taboola"], feeds: "ads", platform: "taboola", verified: "exists", accountNoun: "account" },
  { key: "outbrain", label: "Outbrain", group: "optional", category: "Paid media", use: "Native campaign history.", routes: ["windsor"], windsor: ["outbrain"], feeds: "ads", platform: "outbrain", verified: "exists", accountNoun: "account" },

  // ── optional: organic & local ──
  { key: "youtube", label: "YouTube channel", group: "optional", category: "Organic social", use: "Channel views, watch time and subscriber movement.", routes: ["windsor"], windsor: ["youtube"], feeds: "none", verified: "live", accountNoun: "channel login", note: "Access is checked; channel data is not used by the builder yet." },
  { key: "google_business", label: "Google Business Profile", group: "optional", category: "Organic social", use: "Local search views, calls and direction requests for dealer / store locations.", routes: ["windsor"], windsor: ["google_my_business"], feeds: "none", verified: "exists", accountNoun: "location", note: "Access is checked; location data is not used by the builder yet." },
  { key: "linkedin_pages", label: "LinkedIn Page", group: "optional", category: "Organic social", use: "Company page followers and post engagement.", routes: ["windsor"], windsor: ["linkedin_organic"], feeds: "none", verified: "exists", accountNoun: "page", note: "Access is checked; page data is not used by the builder yet." },
  { key: "tiktok_organic", label: "TikTok profile", group: "optional", category: "Organic social", use: "Profile views, followers and video engagement.", routes: ["windsor"], windsor: ["tiktok_organic"], feeds: "none", verified: "exists", accountNoun: "profile", note: "Access is checked; profile data is not used by the builder yet." },

  // ── optional: commerce & CRM ──
  { key: "shopify", label: "Shopify", group: "optional", category: "Commerce & CRM", use: "Orders and revenue to tie spend to sales.", routes: ["windsor"], windsor: ["shopify"], feeds: "none", verified: "exists", accountNoun: "store", note: "Access is checked; order data is not used by the builder yet." },
  { key: "woocommerce", label: "WooCommerce", group: "optional", category: "Commerce & CRM", use: "Orders and revenue from a WordPress store.", routes: ["windsor"], windsor: ["woocommerce"], feeds: "none", verified: "exists", accountNoun: "store", note: "Access is checked; order data is not used by the builder yet." },
  { key: "hubspot", label: "HubSpot CRM", group: "optional", category: "Commerce & CRM", use: "Lead and deal stages for lead-quality feedback.", routes: ["windsor"], windsor: ["hubspot"], feeds: "none", verified: "exists", accountNoun: "portal", note: "Access is checked; for lead scoring upload a lead export in Lead classification." },
  { key: "salesforce", label: "Salesforce", group: "optional", category: "Commerce & CRM", use: "Lead and opportunity stages.", routes: ["windsor"], windsor: ["salesforce"], feeds: "none", verified: "exists", accountNoun: "org", note: "Access is checked; for lead scoring upload a lead export in Lead classification." },
  { key: "zoho", label: "Zoho CRM", group: "optional", category: "Commerce & CRM", use: "Lead and deal stages.", routes: ["windsor"], windsor: ["zoho"], feeds: "none", verified: "exists", accountNoun: "org", note: "Access is checked; for lead scoring upload a lead export in Lead classification." },
  { key: "pipedrive", label: "Pipedrive", group: "optional", category: "Commerce & CRM", use: "Deal pipeline stages.", routes: ["windsor"], windsor: ["pipedrive"], feeds: "none", verified: "exists", accountNoun: "company", note: "Access is checked; pipeline data is not used by the builder yet." },
  { key: "gohighlevel", label: "GoHighLevel", group: "optional", category: "Commerce & CRM", use: "Contacts and opportunities.", routes: ["windsor"], windsor: ["gohighlevel"], feeds: "none", verified: "exists", accountNoun: "location", note: "Access is checked; CRM data is not used by the builder yet." },
  { key: "klaviyo", label: "Klaviyo", group: "optional", category: "Commerce & CRM", use: "Email and SMS campaign performance.", routes: ["windsor"], windsor: ["klaviyo"], feeds: "none", verified: "exists", accountNoun: "account", note: "Access is checked; email data is not used by the builder yet." },
  { key: "mailchimp", label: "Mailchimp", group: "optional", category: "Commerce & CRM", use: "Email campaign performance.", routes: ["windsor"], windsor: ["mailchimp"], feeds: "none", verified: "exists", accountNoun: "account", note: "Access is checked; email data is not used by the builder yet." },

  // ── listed for completeness: no route today ──
  { key: "whatsapp_business", label: "WhatsApp Business", group: "optional", category: "Messaging", use: "Click-to-WhatsApp conversations and template message delivery.", routes: [], windsor: [], feeds: "none", verified: "none", accountNoun: "number", note: "Windsor.ai has no WhatsApp connector (checked 14 Nov 2026). Click-to-WhatsApp campaigns are still covered through the Meta ad account, where conversations started are reported as an ad result." },
];

export const REQUIRED_KEYS = CATALOG.filter((c) => c.group === "required").map((c) => c.key);
export const catalogItem = (key: string) => CATALOG.find((c) => c.key === key) ?? null;
export const ROUTE_LABEL: Record<Route, string> = { windsor: "Windsor.ai", direct: "Direct", oauth: "OAuth sign-in" };
export const windsorConnectUrl = (connector: string) => `https://onboard.windsor.ai?datasource=${encodeURIComponent(connector)}`;

/** Port 5050 is fixed for this app; PCM_PUBLIC_URL overrides it behind a proxy. */
export const OAUTH_REDIRECT = (provider: Provider, origin = "http://localhost:5050") => `${origin.replace(/\/$/, "")}/api/oauth/${provider}/callback`;
