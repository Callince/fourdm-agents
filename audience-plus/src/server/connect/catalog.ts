/**
 * Connection Manager — the catalogue of everything Audience+ can connect to, written for a
 * marketer rather than a developer.
 *
 * One entry per connection the product can actually use, each with:
 *   unlocks  — what the brand gets in the product once it works ("cost per real sale on Campaigns")
 *   breaks   — what stops working without it (shown on the card, so nobody guesses)
 *   routes   — the ways to set it up, cheapest-effort first, each with its honest trade-off
 *
 * Verified 2026-09-20 and load-bearing for the Google copy below:
 *  - Google closed Customer Match uploads through the Google Ads API to NEW integrations on
 *    1 April 2026, and sunset developer tokens on 9 September 2026 (access level now belongs to
 *    the Cloud project). So "sign in with Google" can read account structure but cannot sync a
 *    new brand's audiences, however well it is set up.
 *  - Google's documented replacement is the Data Manager API: one scope, a service account, no
 *    developer token, no allowlisting, no redirect URI.
 *  - Meta is unaffected. A new Meta app has Standard Access to Ads Management by default, which
 *    is enough to create and update Custom Audiences on ad accounts the same business owns —
 *    App Review only raises rate limits we will never reach.
 *
 * Pure data + pure functions only (no DB, no network) so scripts/connect-test.mts can exercise it.
 */

export type ConnKey =
  | "google_audiences"
  | "google_datamanager"
  | "meta_audiences"
  | "windsor"
  | "ai_models"
  | "market_data"
  | "whatsapp"
  | "ga4_gsc"
  | "calendarific"
  | "apify";

export type RouteKey = "file" | "datamanager" | "windsor" | "meta_token" | "oauth" | "key";

export type RouteDef = {
  key: RouteKey;
  title: string;
  /** Effort, in words a marketer can act on. */
  effort: string;
  /** What you must have before starting. */
  needs: string;
  /** The honest catch. Never hidden, never softened. */
  limits: string;
  best?: boolean;
};

export type ConnDef = {
  key: ConnKey;
  title: string;
  group: "Audiences" | "Ad performance" | "AI" | "Market data" | "Messaging" | "Website analytics";
  what: string;
  unlocks: string;
  breaks: string;
  /** Credential kinds (src/lib/credentials.ts) that feed this connection. */
  kinds: string[];
  /** Friendly names for kinds that aren't in src/lib/credentials.ts yet. */
  kindNames?: Record<string, string>;
  /** true → any one of `kinds` is enough; false → all of them are needed. */
  anyKind: boolean;
  routes: RouteDef[];
  /** Lower number = more useful to the product; drives the "next best action" banner. */
  priority: number;
  docs?: string;
  /** Where the equivalent expert screen lives. */
  settingsHref?: string;
};

/** Credential kinds the Data Manager panel may use; both spellings are accepted. */
export const DATA_MANAGER_KINDS = ["google_data_manager", "google_datamanager"];

const FILE_ROUTE: RouteDef = {
  key: "file",
  title: "Download a file and upload it yourself",
  effort: "Easiest · about 5 minutes · nothing to connect",
  needs: "Nothing. You just need to be able to sign in to the ad platform in your browser.",
  limits:
    "Nothing is automatic. You repeat it whenever the segment changes, and Audience+ can't show you the match rate or warn you if the upload fails.",
};

export const CONNECTIONS: ConnDef[] = [
  {
    key: "google_audiences",
    title: "Google Ads audiences",
    group: "Audiences",
    what: "Gets a segment into Google Ads as a Customer Match audience.",
    unlocks: "Retarget and exclude your own consented audiences in Google Ads.",
    breaks: "Segments stay inside Audience+. You can still download a file and upload it in Google Ads by hand.",
    kinds: ["google_ads", ...DATA_MANAGER_KINDS],
    kindNames: { google_data_manager: "Google Data Manager API", google_datamanager: "Google Data Manager API" },
    anyKind: true,
    priority: 1,
    settingsHref: "/settings?tab=ads",
    routes: [
      FILE_ROUTE,
      {
        key: "datamanager",
        title: "Automatic sync via Google's Data Manager API",
        effort: "Recommended for automatic · about 15 minutes, no waiting on Google",
        needs:
          "Drop in one service-account key file and paste a Google Ads link — both IDs are read out of it, and the audience can be created for you. No developer token, no app review, nothing to type.",
        limits:
          "Someone with edit access to the Google Ads account has to add the service-account email once. Only SHA-256 hashes leave Audience+.",
        best: true,
      },
      {
        key: "windsor",
        title: "Windsor.ai (one API key)",
        effort: "Easy · about 10 minutes · one key to paste",
        needs:
          "A Windsor.ai account with this brand's Google Ads account connected inside it, the account enrolled in Customer Match, and — if it was connected before Windsor's migration — reconnected once so the connection carries Google's Data Manager permission.",
        limits:
          "Windsor.ai holds the Google login, so it does the hashing — normalised emails and phone numbers of consented people are sent to Windsor over TLS instead of hashes only. You tick a disclosure before it turns on. Uploads are asynchronous: Google usually matches within minutes but can take up to 24 hours, and the audience can't be targeted until it finishes. Google Ads only; Meta is not available this way.",
      },
      {
        key: "oauth",
        title: "Sign in with Google (reads the account, won't sync audiences)",
        effort: "Diagnostics and account names only · about 10 minutes",
        needs: "A Google Cloud OAuth client owned by your agency. Nothing to apply for: developer tokens were retired on 9 September 2026, and Google Ads API access now depends on the Cloud project instead.",
        limits:
          "This route reads account names and structure, and it will not sync audiences — Google closed Google Ads API Customer Match uploads to new integrations on 1 April 2026, so a brand set up after that date cannot upload however perfectly this is configured. For automatic sync use the Data Manager route above, which is Google's replacement and works today.",
      },
    ],
  },
  {
    key: "google_datamanager",
    title: "Google audiences — automatic (Data Manager)",
    group: "Audiences",
    what: "Google's current API for Customer Match: a service-account key, one scope, no developer token.",
    unlocks: "Hashed audience sync to Google Ads without manual uploads.",
    breaks: "Google audiences have to be uploaded as a file by hand every time the segment changes.",
    kinds: DATA_MANAGER_KINDS,
    kindNames: { google_data_manager: "Google Data Manager API", google_datamanager: "Google Data Manager API" },
    anyKind: true,
    priority: 2,
    docs: "https://developers.google.com/data-manager",
    routes: [
      {
        key: "datamanager",
        title: "Drop in a service-account key file",
        effort: "About 15 minutes, nothing to apply for",
        needs:
          "A service-account key file (JSON) — drag it onto the card — and a link from Google Ads. The card reads the account and audience IDs out of that link, checks the Data Manager API and the account access for you, and can create the Customer Match list itself.",
        limits:
          "The key file is a secret — keep the copy you pasted out of email and chat. Someone with edit access on the Google Ads account still has to add the service-account address once; the card gives you the address and the exact page. The panel tests everything for free before anything is saved.",
        best: true,
      },
    ],
  },
  {
    key: "meta_audiences",
    title: "Meta audiences",
    group: "Audiences",
    what: "Sends a segment to Meta as a Custom Audience (Facebook and Instagram).",
    unlocks: "Retarget and exclude your own consented audiences on Facebook and Instagram, with match rates on Audience.",
    breaks:
      "Segments stay inside Audience+. You can still download a file and upload it in Meta Ads Manager by hand. Windsor.ai is not an option here — it reads Meta ad spend but has no custom-audience action at all, so a system-user token and the file export are the only two routes that exist.",
    kinds: ["meta_ads"],
    anyKind: true,
    priority: 3,
    settingsHref: "/settings?tab=ads",
    routes: [
      FILE_ROUTE,
      {
        key: "meta_token",
        title: "System-user token from Business settings",
        effort: "Recommended · about 10 minutes, all of it inside Meta Business settings · one paste and one tick here",
        needs: "Admin access to the Meta Business account that owns the brand's ad account. Nothing to type here but the token — the ad account is ticked from the list Meta gives us.",
        limits:
          "No app review needed — a new Meta app already has the Standard Access that creating Custom Audiences requires (App Review only raises rate limits far above anything we use). Two things do matter, and Audience+ checks both before the first sync: the token must belong to the business that owns the ad account, and the Custom Audience terms have to be accepted once per ad account. Accepting them is a legal agreement, so we link to that account's own terms page and re-check — we never click it for you. A system-user token generated with expiry Never doesn't expire; a personal login token does, and we say which one you pasted.",
        best: true,
      },
      {
        key: "oauth",
        title: "Continue with Facebook (advanced)",
        effort: "Harder · needs an app with redirect URIs configured",
        needs: "A Meta app owned by your agency with Facebook Login set up and this app's redirect URI added.",
        limits:
          "Works, but a login token expires (about 60 days) and every client has to sign in again when it does. The system-user token above does the same uploads and doesn't expire.",
      },
    ],
  },
  {
    key: "windsor",
    title: "Windsor.ai — ad spend",
    group: "Ad performance",
    what: "Pulls daily spend, clicks and platform conversions for the Google and Meta accounts you tick.",
    unlocks: "Cost per real lead and cost per real sale on Campaigns — your own outcomes against platform spend.",
    breaks: "Campaigns can still show leads and sales, but with no spend there is no cost per lead or cost per sale.",
    kinds: ["windsor"],
    anyKind: true,
    // One key covers Google Ads, Meta, GA4 and Search Console, so it is the first thing to set up.
    priority: 1,
    docs: "https://onboard.windsor.ai/app/api-key",
    settingsHref: "/connections",
    routes: [
      {
        key: "key",
        title: "Paste the Windsor.ai API key",
        effort: "Easiest · one key covers four sources",
        needs: "A Windsor.ai account with the brand's accounts connected inside it.",
        limits: "Only the accounts you tick for this brand are ever read. Figures arrive up to a day behind the platforms.",
        best: true,
      },
    ],
  },
  {
    key: "ai_models",
    title: "AI models",
    group: "AI",
    what: "OpenRouter for cheap naming and narration, Anthropic for the reasoning-heavy work.",
    unlocks: "AI narration in Deep Research, named segments on Audience, and written lead-intent reasoning on Leads.",
    breaks: "Everything still works and every number is still computed — you get rule-based summaries instead of written ones.",
    kinds: ["openrouter", "anthropic"],
    anyKind: true,
    priority: 5,
    docs: "https://openrouter.ai/keys",
    settingsHref: "/settings?tab=credentials",
    routes: [
      {
        key: "key",
        title: "Paste an API key",
        effort: "Easiest · 2 minutes each",
        needs: "An OpenRouter key, an Anthropic key, or both. Both are self-service sign-ups with a card.",
        limits: "Usage is billed by the provider, not by us. Brand Uplift and Deep Research need the Anthropic key specifically.",
        best: true,
      },
    ],
  },
  {
    key: "market_data",
    title: "Market data (DataForSEO / Ahrefs)",
    group: "Market data",
    what: "Search volumes and ranking positions for the market around your brand.",
    unlocks: "Market demand next to your own demand on Search-to-Sale, and competitor visibility on Benchmarks.",
    breaks: "Search-to-Sale still measures your own traffic and sales, but can't say whether the whole market moved.",
    kinds: ["dataforseo", "ahrefs"],
    anyKind: true,
    priority: 6,
    docs: "https://app.dataforseo.com/api-access",
    settingsHref: "/settings?tab=credentials",
    routes: [
      {
        key: "key",
        title: "Paste the API login and password",
        effort: "Easy · 5 minutes",
        needs: "A DataForSEO account (API login + API key), or an Ahrefs API key.",
        limits: "Both are paid per request. DataForSEO's API key is not your account password — it is on the API access page, labelled there as \"API password\".",
        best: true,
      },
    ],
  },
  {
    key: "whatsapp",
    title: "WhatsApp enquiries",
    group: "Messaging",
    what: "Turns WhatsApp messages to the brand's number into leads in Audience+. Same Meta Business and same system user as the Meta audience token — a different permission and a different asset.",
    unlocks: "WhatsApp enquiries appear on Leads, scored and routed to the right dealer like any web enquiry.",
    breaks: "WhatsApp enquiries stay invisible to Audience+, so dealer follow-up and scoring miss them.",
    kinds: ["whatsapp_bsp"],
    anyKind: true,
    priority: 7,
    docs: "https://developers.facebook.com/docs/whatsapp/cloud-api",
    settingsHref: "/settings?tab=credentials",
    routes: [
      {
        key: "key",
        title: "Paste the Cloud API token and phone number ID",
        effort: "Medium · 15 minutes, or ask whoever set up your WhatsApp number · shorter if the Meta token is already done",
        needs:
          "The WhatsApp Cloud API access token and phone number ID from the Meta app, or from your BSP. If you already made a system user for Meta audiences, reuse it: same Business, same Business settings screen, but tick whatsapp_business_messaging (not ads_management) and assign the WhatsApp Business Account rather than the ad account.",
        limits:
          "Don't use the token on the app dashboard's WhatsApp → API setup page: that one lasts 24 hours. The permanent one is the system-user token. The phone number ID is the internal ID, not the phone number. Incoming messages also need a webhook on a public HTTPS URL that Meta can reach — on a localhost install that part cannot work at all, however the token is set up. If a BSP (Gupshup, Wati, and similar) runs your number, only they can issue these — use Ask someone else to do this.",
        best: true,
      },
    ],
  },
  {
    key: "apify",
    title: "Brand mentions (Apify)",
    group: "Market data",
    what: "Collects news, review and social mentions of the brand.",
    unlocks: "Sentiment → Demand: how mentions move dealer-locator demand, and with what lag.",
    breaks: "Sentiment → Demand has nothing to correlate and stays empty.",
    kinds: ["apify"],
    anyKind: true,
    priority: 8,
    docs: "https://console.apify.com/account/integrations",
    settingsHref: "/settings?tab=data",
    routes: [
      { key: "key", title: "Paste the Apify API token", effort: "Easy · 5 minutes", needs: "An Apify account.", limits: "Each run costs Apify credits.", best: true },
    ],
  },
  {
    key: "ga4_gsc",
    title: "The client's website data",
    group: "Website analytics",
    what: "Reads the brand's own GA4 property and Search Console through Windsor.ai — nothing is added to their website.",
    unlocks: "Insights → Site and Search Console: sessions, channels, landing pages, demand by state, search queries, and brand demand split from market demand. It also feeds the Findings that compare channels and spot states with demand but no dealer.",
    breaks: "Audience+ can still work from leads, dealer outcomes and imports, but it cannot see what happens on the website at all.",
    kinds: ["windsor", "google_oauth"],
    kindNames: { google_oauth: "Google OAuth client (legacy route)" },
    anyKind: true,
    // The highest-value connection in the product now: it is the only one that produces first-party
    // website data without a developer touching the client's site.
    priority: 2,
    docs: "https://onboard.windsor.ai/app/api-key",
    settingsHref: "/connections",
    routes: [
      {
        key: "windsor",
        title: "Through Windsor.ai — no code on the client's site",
        effort: "Easiest · one API key, then tick the properties",
        needs: "A Windsor.ai account with the brand's GA4 and Search Console properties connected inside it.",
        limits: "Aggregate only. Recordings, heatmaps and tying behaviour to a named lead still need the Audience+ tag. If the brand has several GA4 properties for one website, pick one — Audience+ warns when two measure the same site.",
        best: true,
      },
      {
        key: "oauth",
        title: "Paste a Google OAuth client and refresh token",
        effort: "Hard · needs a Google Cloud project",
        needs: "A Google Cloud OAuth client and a refresh token for an account that can see the GA4 property.",
        limits: "Does the same job as the Windsor route with far more setup. Only worth it if the brand will not use Windsor.",
      },
    ],
  },
  {
    key: "calendarific",
    title: "Festival calendar",
    group: "Market data",
    what: "Imports state-level Indian holidays into the festival calendar.",
    unlocks: "Automatic state-wise festival dates on Festival timing, instead of typing them in.",
    breaks: "Festival timing still works — reference dates are pre-loaded and you can add your own.",
    kinds: ["calendarific"],
    anyKind: true,
    priority: 10,
    docs: "https://calendarific.com/account",
    settingsHref: "/settings?tab=data",
    routes: [
      { key: "key", title: "Paste the Calendarific API key", effort: "Easiest · 2 minutes", needs: "A free Calendarific account.", limits: "The free plan covers a limited number of calls a month.", best: true },
    ],
  },
];

export const CONN_BY_KEY = Object.fromEntries(CONNECTIONS.map((c) => [c.key, c])) as Record<ConnKey, ConnDef>;

/** Credential kind → the connection card it belongs to (first match wins). */
export function connForKind(kind: string): ConnDef | null {
  if (DATA_MANAGER_KINDS.includes(kind)) return CONN_BY_KEY.google_datamanager;
  return CONNECTIONS.find((c) => c.kinds.includes(kind)) ?? null;
}

/**
 * The numbered click-path for a Meta system-user token. Each step is one thing to do, and the
 * last of them is a paste rather than a second value to type — the ad account is ticked from the
 * list Meta returns. No App Review anywhere in it: a new app's default Standard Access already
 * covers creating and updating Custom Audiences on ad accounts the same business owns.
 *
 * The canonical copy lives in ./meta/steps.ts (pure, shared with the setup card and the test) and
 * is re-exported here in the shape this catalogue has always published.
 */
export { META_TOKEN_STEPS } from "./meta/steps";

/** The Data Manager route's prerequisites, for the placeholder when the panel isn't available. */
export const DATA_MANAGER_SUMMARY =
  "Drag in one service-account key file, paste a Google Ads link, and add the service-account address to the Google Ads account once. Both IDs are read from the link and the audience can be created for you — no developer token, no app review, nothing to retype.";

/**
 * Windsor.ai for Google audiences, step by step. Step 2 is the one that bites: Windsor now
 * uploads through Google's Data Manager API, which needs the datamanager OAuth scope, and a
 * Google account connected to Windsor before that change keeps working for spend reporting
 * while failing every audience upload.
 */
export const WINDSOR_GOOGLE_STEPS: { title: string; body: string; link?: string }[] = [
  {
    title: "Get the Windsor.ai API key",
    body: "Sign in to Windsor.ai and copy the key from the API key page. One key covers the whole workspace; this brand only ever reads the accounts you tick.",
    link: "https://onboard.windsor.ai/app/api-key",
  },
  {
    title: "Reconnect this brand's Google account inside Windsor if it's an old connection",
    body: "Windsor uploads audiences through Google's Data Manager API, which needs a newer Google permission. If the account was connected a while ago, disconnect and reconnect it in Windsor so the connection includes the Data Manager permission — otherwise spend reporting keeps working but audience upload fails with a missing-permission error.",
    link: "https://onboard.windsor.ai",
  },
  {
    title: "Check the Google Ads account is enrolled in Customer Match",
    body: "In Google Ads, under Audience manager, the account must be allowed to use Customer Match. If it isn't, creating the audience fails with a policy message — Google grants this per account based on its history and policy compliance.",
  },
  {
    title: "Paste the key here and press Test",
    body: "We call Windsor once with your key and tell you exactly what it answered, including which Google accounts it can see.",
  },
  {
    title: "Pick this brand's Google Ads account, tick the disclosure, done",
    body: "The disclosure matters: because Windsor does the hashing, consented contact details reach Windsor rather than hashes only. After that, uploads run like any other sync — Google matches in minutes, sometimes up to a day, and the audience isn't targetable until it finishes.",
  },
];

/** The one fix for Windsor's missing-scope upload failure. Used verbatim in the card's fix text. */
export const WINDSOR_SCOPE_FIX =
  "Disconnect and reconnect this brand's Google account inside Windsor.ai so the connection includes Google's Data Manager permission. Spend reporting works without it; audience upload doesn't. Retrying the sync without reconnecting will fail the same way.";

/** Honest wording for an upload that Google is still matching. */
export const WINDSOR_ASYNC_NOTE =
  "Uploaded — Google is matching now. That's usually a few minutes and can take up to 24 hours, and the audience can't be targeted until it finishes. A low match rate afterwards almost always means the source contact data, not a failed upload.";
