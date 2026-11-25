/**
 * Plain-language dictionary for the concrete failures Google and Meta actually return
 * (see src/server/adsync/google.ts, src/server/adsync/meta.ts and the OAuth token endpoints).
 *
 * Each entry says, in one sentence, what the error means; then a numbered click-path; then
 * whether an easier route (file export, or Windsor for Google) avoids the problem entirely.
 * Nothing here is generated from an exception — the strings are written for a marketer.
 */

export type DictEntry = {
  id: string;
  platform: "google" | "meta";
  /** What the user sees as the headline. */
  title: string;
  /** One sentence: what it means. */
  means: string;
  /** Numbered click-path. */
  fix: string[];
  docsUrl?: string;
  /** How an easier route avoids it, or null when the easier route doesn't help. */
  easierRoute: string | null;
  /** Worth pressing "Re-run checks" after acting? */
  canRetry: boolean;
};

const FILE_EXPORT = "The file export avoids this completely: it produces a hashed CSV you upload by hand in the ad platform, with no API access at all.";
const WINDSOR_OR_FILE =
  "The file export avoids this completely (hashed CSV uploaded by hand), and Windsor.ai can push Customer Match for Google without your own developer token.";

export const ERROR_DICTIONARY: Record<string, DictEntry> = {
  // ───────────── Google — OAuth token endpoint ─────────────
  invalid_grant: {
    id: "invalid_grant",
    platform: "google",
    title: "Google has stopped accepting the saved sign-in",
    means:
      "The stored refresh token no longer works — the account was disconnected, the password changed, or the consent screen is still in Testing mode, where Google expires every refresh token after 7 days.",
    fix: [
      "Open Google Cloud Console → APIs & Services → OAuth consent screen.",
      "If Publishing status says Testing, click Publish app and confirm (In production). Testing-mode logins die every 7 days, so this will keep happening until you publish.",
      "In Audience+, go to Settings → Ad accounts and remove the dead Google sign-in.",
      "Click Sign in with Google and sign in as the person who can see the Google Ads account.",
      "Re-run these checks.",
    ],
    docsUrl: "https://developers.google.com/identity/protocols/oauth2#expiration",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },
  invalid_client: {
    id: "invalid_client",
    platform: "google",
    title: "Google doesn't recognise the OAuth client secret",
    means: "The client ID and client secret saved for the agency don't match a live OAuth client in Google Cloud — usually a mistyped secret or a client that was deleted or rotated.",
    fix: [
      "Open Google Cloud Console → APIs & Services → Credentials.",
      "Click the OAuth 2.0 Client ID named for Audience+ (type: Web application).",
      "Press the copy icon next to Client ID, then Reset secret (or copy the existing secret) — copy both exactly, with no spaces.",
      "In Audience+, Settings → Ad accounts → Google → edit the agency app and paste both.",
      "Save, then re-run these checks.",
    ],
    docsUrl: "https://console.cloud.google.com/apis/credentials",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },
  unauthorized_client: {
    id: "unauthorized_client",
    platform: "google",
    title: "This OAuth client isn't allowed to do that",
    means: "The OAuth client exists but is the wrong kind (for example Desktop or Android instead of Web application), so Google refuses the code-for-token exchange.",
    fix: [
      "Open Google Cloud Console → APIs & Services → Credentials.",
      "Click Create credentials → OAuth client ID and choose Application type: Web application.",
      "Under Authorised redirect URIs, click Add URI and paste the redirect URI shown in the check above.",
      "Click Create, then copy the new Client ID and Client secret into Settings → Ad accounts → Google.",
      "Sign in again and re-run these checks.",
    ],
    docsUrl: "https://console.cloud.google.com/apis/credentials",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },
  redirect_uri_mismatch: {
    id: "redirect_uri_mismatch",
    platform: "google",
    title: "The redirect URI doesn't match what's registered",
    means: "Google compares the redirect URI character for character, and the one Audience+ sends isn't in the client's Authorised redirect URIs list — a trailing slash, http instead of https, or a different port is enough.",
    fix: [
      "Copy the redirect URI from the check above (use the copy button — don't retype it).",
      "Open Google Cloud Console → APIs & Services → Credentials → your Web application client.",
      "Under Authorised redirect URIs, click Add URI and paste it. Remove any near-miss entry that differs only by a slash or http/https.",
      "Click Save and wait a minute — Google can take a few minutes to apply it.",
      "Use the redirect URI comparison tool below to confirm the two strings are identical, then sign in again.",
    ],
    docsUrl: "https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  access_denied: {
    id: "access_denied",
    platform: "google",
    title: "The sign-in was cancelled or refused",
    means: "Whoever signed in pressed Cancel, or the consent screen is in Testing mode and that Google account isn't on the test-users list.",
    fix: [
      "Open Google Cloud Console → APIs & Services → OAuth consent screen.",
      "If Publishing status is Testing, either click Publish app, or under Test users click Add users and add the exact Google account that will sign in.",
      "In Audience+, Settings → Ad accounts → Sign in with Google.",
      "On Google's screen, choose the account that can see the Google Ads account and press Continue (not Cancel) on every permission.",
    ],
    docsUrl: "https://support.google.com/cloud/answer/10311615",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  admin_policy_enforced: {
    id: "admin_policy_enforced",
    platform: "google",
    title: "The Google Workspace admin blocks this app",
    means: "The account's Workspace administrator restricts which third-party apps may use the Google Ads scope, so consent is refused before it is shown.",
    fix: [
      "Ask the client's Google Workspace admin to open admin.google.com → Security → Access and data control → API controls → Manage third-party app access.",
      "Ask them to add the OAuth client ID as Trusted (Configure new app → OAuth App Name or Client ID).",
      "Alternatively, sign in with a Google account outside that Workspace that has access to the Google Ads account.",
      "Re-run these checks after they confirm.",
    ],
    docsUrl: "https://support.google.com/a/answer/7281227",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },

  // ───────────── Google — Ads API ─────────────
  DEVELOPER_TOKEN_NOT_APPROVED: {
    id: "DEVELOPER_TOKEN_NOT_APPROVED",
    platform: "google",
    title: "The Cloud project only has Test access to the Google Ads API",
    means:
      "The wording is left over from the developer-token system Google retired on 9 September 2026. Nothing is wrong with your token, and there is no token to apply for: API access level now belongs to the Google Cloud project, and a new project starts at Test access, which never works against a real spending account. For Customer Match it makes no difference either way — Google closed that route on the Ads API to new integrations on 1 April 2026.",
    fix: [
      "For audience sync, stop here and switch route — this error can't be cleared for Customer Match: use Connections → Google Data Manager (a service-account key), the file export, or Windsor.ai.",
      "Only if you also want Audience+ to read Google Ads account names and structure: open console.cloud.google.com and select the Cloud project whose OAuth client Audience+ uses.",
      "Complete brand verification for the project (the OAuth consent screen's app name, logo and domain must match a verified brand), then apply for Basic access for the project — an automated review.",
      "Re-run these checks once Google confirms the project's access level.",
    ],
    docsUrl: "https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },
  DEVELOPER_TOKEN_ONLY_FOR_TEST_ACCOUNTS: {
    id: "DEVELOPER_TOKEN_ONLY_FOR_TEST_ACCOUNTS",
    platform: "google",
    title: "This Cloud project can only call test accounts",
    means:
      "The message still names the developer token, but Google retired those on 9 September 2026: this is the Google Cloud project sitting at Test access level, so Google answers for test accounts and refuses the client's real Google Ads account. The token string you hold, or don't hold, has nothing to do with it — and for Customer Match the Ads API route has been closed to new integrations since 1 April 2026 regardless.",
    fix: [
      "For audience sync, change route rather than chasing this: Connections → Google Data Manager (a service-account key), the file export, or Windsor.ai.",
      "Only if you also want Google Ads account names read into Audience+: open console.cloud.google.com → the project behind the Audience+ OAuth client.",
      "Finish brand verification for the project on the OAuth consent screen, then apply for Basic access to the Google Ads API for that project (automated review).",
      "Nothing in Audience+ has to change — the same credentials start working once the project's level changes.",
      "Re-run these checks after Google confirms.",
    ],
    docsUrl: "https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match",
    easierRoute: WINDSOR_OR_FILE,
    canRetry: true,
  },
  CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE: {
    id: "CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE",
    platform: "google",
    title: "Google closed Customer Match on the Ads API to new integrations",
    means:
      "Since 1 April 2026, OfflineUserDataJobService and UserDataService reject Customer Match ingest and remove requests from any Google Cloud project that hadn't already been sending them, so a brand-new, perfectly configured OAuth client still cannot upload — Google directs new integrations to the Data Manager API instead.",
    fix: [
      "Don't keep re-checking the OAuth setup — nothing you change in Google Cloud or Google Ads reopens this route.",
      "Use the Data Manager API connection instead: it authenticates with a Google Cloud service account, needs no developer token and no allowlisting, and asks for the scope https://www.googleapis.com/auth/datamanager.",
      "Or use the file export today: it produces the same hashed list as a CSV you upload in Google Ads → Audience manager → Your data segments → Customer list.",
      "Or route Google Customer Match through Windsor.ai, which uploads with its own already-eligible integration.",
    ],
    docsUrl: "https://developers.google.com/google-ads/api/docs/remarketing/audience-segments/customer-match/get-started",
    easierRoute: "Yes — the Data Manager API, the file export and Windsor.ai all work on setups the Ads API Customer Match path now refuses.",
    canRetry: false,
  },
  DATA_MANAGER_API_NOT_ENABLED: {
    id: "DATA_MANAGER_API_NOT_ENABLED",
    platform: "google",
    title: "The Data Manager API isn't enabled in the Cloud project",
    means: "The replacement route exists but the Google Cloud project hasn't switched the Data Manager API on (or the service account hasn't been granted the datamanager scope), so its calls are refused before they reach Google Ads.",
    fix: [
      "Open console.cloud.google.com → APIs & Services → Library and search for \"Data Manager API\".",
      "Click Enable for the project Audience+ uses.",
      "Under IAM & Admin → Service accounts, open (or create) the service account Audience+ uses and download a JSON key.",
      "In Google Ads, link that service account's email to the account under Admin → Access and security (Standard or Admin).",
      "Save the service account in Audience+ → Settings → Ad accounts → Google (Data Manager), then re-run these checks.",
    ],
    docsUrl: "https://developers.google.com/data-manager/api/get-started",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  CUSTOMER_NOT_ENABLED: {
    id: "CUSTOMER_NOT_ENABLED",
    platform: "google",
    title: "That Google Ads account isn't active",
    means: "The chosen customer ID exists but is cancelled, suspended or never finished billing setup, so the API refuses to work with it.",
    fix: [
      "Open ads.google.com and switch to that account using the account picker.",
      "Check Billing → Summary: add or fix the payment method if it asks.",
      "If the account is closed, pick a different account in Settings → Ad accounts.",
      "Re-run these checks.",
    ],
    docsUrl: "https://support.google.com/google-ads/answer/7474263",
    easierRoute: null,
    canRetry: true,
  },
  USER_PERMISSION_DENIED: {
    id: "USER_PERMISSION_DENIED",
    platform: "google",
    title: "The signed-in person can't see that ad account",
    means: "The Google account that signed in has no access to the customer ID you chose — or it reaches it through a manager account whose ID hasn't been set.",
    fix: [
      "In Google Ads, open Admin → Access and security for the account and check the signed-in email is listed (Standard or Admin).",
      "If it isn't, click the + button to invite that email and accept the invitation from their inbox.",
      "If access is via a manager (MCC) account, set that manager's 10-digit ID as the Manager (MCC) ID in Settings → Ad accounts.",
      "Re-run these checks.",
    ],
    docsUrl: "https://support.google.com/google-ads/answer/6372672",
    easierRoute: null,
    canRetry: true,
  },
  CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH: {
    id: "CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH",
    platform: "google",
    title: "This account isn't cleared for Customer Match",
    means: "Google gates Customer Match per account on policy compliance and spend history, and this account hasn't been cleared — uploads are refused even though the credentials are fine.",
    fix: [
      "Open ads.google.com → Tools → Shared library → Audience manager → Your data segments.",
      "Click + → Customer list and read the notice at the top: it states whether the account may use Customer Match.",
      "Accept the Customer Match terms if they are offered.",
      "If they aren't, your Google rep or Google Ads support has to enable it for the account (policy compliance plus a spend history is usually required).",
      "Until then, use the file export — a hashed CSV uploaded by hand in Audience manager works on accounts the API refuses.",
    ],
    docsUrl: "https://support.google.com/google-ads/answer/6379332",
    easierRoute: "The file export avoids this only partly — the account still needs Customer Match, but a manual CSV upload in Audience manager does not need API access or a developer token.",
    canRetry: true,
  },

  // ───────────── Meta ─────────────
  "190": {
    id: "190",
    platform: "meta",
    title: "The Facebook access token is no longer valid",
    means: "Meta rejected the token outright — it expired, was revoked, or was invalidated by a password change.",
    fix: [
      "In Audience+, open Settings → Ad accounts.",
      "Click Continue with Facebook and sign in as a person with access to the ad account.",
      "Allow every permission Facebook asks for, including managing ads.",
      "Re-run these checks.",
    ],
    docsUrl: "https://developers.facebook.com/docs/facebook-login/guides/access-tokens/debugging",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "190/458": {
    id: "190/458",
    platform: "meta",
    title: "The person removed the Audience+ app",
    means: "The token's owner uninstalled the app from their Facebook account, so every token issued to it stopped working.",
    fix: [
      "Ask the person to open facebook.com → Settings & privacy → Settings → Apps and websites and confirm the app is gone (nothing to remove if so).",
      "In Audience+, Settings → Ad accounts → Continue with Facebook.",
      "Complete the login and allow the ads permissions.",
    ],
    docsUrl: "https://developers.facebook.com/docs/graph-api/guides/error-handling",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "190/460": {
    id: "190/460",
    platform: "meta",
    title: "The Facebook password changed",
    means: "Facebook invalidates existing tokens when the account's password changes, so the saved login has to be repeated.",
    fix: ["In Audience+, open Settings → Ad accounts.", "Click Continue with Facebook and sign in with the new password.", "Allow the ads permissions.", "Re-run these checks."],
    docsUrl: "https://developers.facebook.com/docs/graph-api/guides/error-handling",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "190/463": {
    id: "190/463",
    platform: "meta",
    title: "The Facebook token expired",
    means: "User tokens last about 60 days; this one aged out and has to be replaced by signing in again (or by a system-user token, which doesn't expire).",
    fix: [
      "In Audience+, open Settings → Ad accounts and click Continue with Facebook.",
      "To stop this recurring, create a system-user token instead: business.facebook.com → Business settings → Users → System users → Add.",
      "Give the system user the ad account with Manage campaigns, then Generate new token with ads_management and no expiry.",
      "Paste that token into Settings → Credentials → Meta Marketing API.",
    ],
    docsUrl: "https://developers.facebook.com/docs/marketing-api/system-users",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "190/467": {
    id: "190/467",
    platform: "meta",
    title: "Facebook invalidated the token",
    means: "Facebook cancelled the token for a security reason — often a checkpoint on the account or suspicious activity.",
    fix: [
      "Ask the person to log in at facebook.com and clear any security checkpoint they are shown.",
      "In Audience+, Settings → Ad accounts → Continue with Facebook.",
      "Allow the ads permissions and re-run these checks.",
    ],
    docsUrl: "https://developers.facebook.com/docs/graph-api/guides/error-handling",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "200": {
    id: "200",
    platform: "meta",
    title: "The token lacks permission on this ad account",
    means: "The login worked, but this person or system user hasn't been given the ad account with the right task, so Meta refuses audience work on it.",
    fix: [
      "Open business.facebook.com → Business settings → Accounts → Ad accounts and select the ad account.",
      "Under People (or System users), add the account that signed in.",
      "Tick Manage campaigns — Custom Audiences need it — and save.",
      "Re-run these checks.",
    ],
    docsUrl: "https://www.facebook.com/business/help/442345745885606",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "10": {
    id: "10",
    platform: "meta",
    title: "This token's user isn't allowed on that ad account",
    means:
      "Standard Access to Ads Management (what every Meta app has by default) is enough to create and update Custom Audiences — but only for people who hold a role on the ad account's business, so Meta reads this as a missing role rather than a missing app permission.",
    fix: [
      "Open business.facebook.com → Business settings → Accounts → Ad accounts and select the ad account.",
      "Under People (or System users), add the account that signed in and tick Manage campaigns.",
      "If the ad account belongs to a different business than the Meta app, also add the app: Business settings → Accounts → Apps, then share the ad account with it.",
      "Re-run these checks. (Advanced Access via App Review only raises rate limits — roughly 5,000 to 190,000 audience calls an hour — which Audience+ volumes never reach, so it isn't what's blocking you.)",
    ],
    docsUrl: "https://developers.facebook.com/docs/marketing-api/overview/authorization",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
  "17": {
    id: "17",
    platform: "meta",
    title: "Meta is rate-limiting this app",
    means: "Too many Graph API calls in a short window; Meta is asking you to wait rather than reporting a real fault.",
    fix: ["Wait a few minutes — nothing is broken.", "Re-run these checks.", "If it repeats all day, check whether another tool is using the same Meta app heavily."],
    docsUrl: "https://developers.facebook.com/docs/graph-api/overview/rate-limiting",
    easierRoute: null,
    canRetry: true,
  },
  "80004": {
    id: "80004",
    platform: "meta",
    title: "Too many ad-account calls right now",
    means: "This is the ads-specific rate limit for the ad account, again a wait-and-retry, not a misconfiguration.",
    fix: ["Wait 10–15 minutes.", "Re-run these checks.", "Avoid running several syncs on the same ad account at once."],
    docsUrl: "https://developers.facebook.com/docs/marketing-api/overview/rate-limiting",
    easierRoute: null,
    canRetry: true,
  },
  "1870034": {
    id: "1870034",
    platform: "meta",
    title: "The Custom Audience terms haven't been accepted",
    means: "Meta requires someone with admin rights on the ad account to accept the Custom Audience terms of service once, before any customer list can be uploaded.",
    fix: [
      "Open business.facebook.com/ads/manage/customaudiences/tos while logged in as an admin of that ad account.",
      "Pick the right ad account at the top of the page.",
      "Read and click Accept terms (it only has to be done once per ad account).",
      "Re-run these checks.",
    ],
    docsUrl: "https://business.facebook.com/ads/manage/customaudiences/tos",
    easierRoute: "No — a manual CSV upload in Ads Manager needs the same terms accepted. This one is worth doing; it takes a minute.",
    canRetry: true,
  },
  "1870090": {
    id: "1870090",
    platform: "meta",
    title: "The Custom Audience terms need accepting for this account",
    means: "Same as the other terms error: this specific ad account hasn't had the Custom Audience terms accepted by an admin.",
    fix: [
      "Open business.facebook.com/ads/manage/customaudiences/tos as an admin of the ad account.",
      "Select the ad account, then click Accept terms.",
      "If the page says you lack permission, ask the account's admin to do it.",
      "Re-run these checks.",
    ],
    docsUrl: "https://business.facebook.com/ads/manage/customaudiences/tos",
    easierRoute: "No — a manual CSV upload in Ads Manager needs the same terms accepted.",
    canRetry: true,
  },
  uri_blocked: {
    id: "uri_blocked",
    platform: "meta",
    title: "Facebook says \"URL blocked\"",
    means: "The redirect URI Audience+ sends isn't in the app's Valid OAuth Redirect URIs list, so Facebook stops the login before it starts.",
    fix: [
      "Copy the redirect URI from the check above with the copy button.",
      "Open developers.facebook.com → your app → Use cases → Facebook Login → Settings (or Products → Facebook Login → Settings).",
      "Paste it into Valid OAuth Redirect URIs and click Save changes.",
      "Make sure Client OAuth login and Web OAuth login are both on.",
      "Use the comparison tool below to confirm the strings match, then try the login again.",
    ],
    docsUrl: "https://developers.facebook.com/docs/facebook-login/security#surfacearea",
    easierRoute: FILE_EXPORT,
    canRetry: true,
  },
};

/**
 * Codes the user can't clear today by themselves (Google's project review, Google's April 2026
 * Customer Match closure, a Workspace admin, a missing business role) — the verdict then names
 * the easier route instead of asking them to keep fiddling with the console.
 */
export const NEEDS_APPROVAL = new Set([
  "DEVELOPER_TOKEN_NOT_APPROVED",
  "DEVELOPER_TOKEN_ONLY_FOR_TEST_ACCOUNTS",
  "CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE",
  "CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH",
  "admin_policy_enforced",
]);

const GOOGLE_API_CODES = [
  "CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE",
  "DEVELOPER_TOKEN_NOT_APPROVED",
  "DEVELOPER_TOKEN_ONLY_FOR_TEST_ACCOUNTS",
  "CUSTOMER_NOT_ENABLED",
  "USER_PERMISSION_DENIED",
  "CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH",
  "DATA_MANAGER_API_NOT_ENABLED",
];
const GOOGLE_OAUTH_CODES = ["invalid_grant", "invalid_client", "unauthorized_client", "redirect_uri_mismatch", "access_denied", "admin_policy_enforced"];

export const lookup = (id: string): DictEntry | null => ERROR_DICTIONARY[id] ?? null;

/**
 * Classify a Google response body (OAuth error field or Ads API error payload) by scanning
 * for the codes we know. Order matters: the most specific wins.
 */
export function googleError(raw: string): DictEntry | null {
  const text = raw ?? "";
  for (const c of GOOGLE_API_CODES) if (text.includes(c)) return ERROR_DICTIONARY[c];
  for (const c of GOOGLE_OAUTH_CODES) if (new RegExp(`\\b${c}\\b`).test(text)) return ERROR_DICTIONARY[c];
  if (/only.{0,30}test account|test account.{0,30}only/i.test(text)) return ERROR_DICTIONARY.DEVELOPER_TOKEN_ONLY_FOR_TEST_ACCOUNTS;
  if (/developer token.{0,40}not.{0,20}approved|developer token is not approved/i.test(text)) return ERROR_DICTIONARY.DEVELOPER_TOKEN_NOT_APPROVED;
  if (/customer match/i.test(text) && /(previously sent|not sent|data manager|no longer (accept|support))/i.test(text)) return ERROR_DICTIONARY.CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE;
  if (/customer match/i.test(text) && /(allowlist|whitelist|not eligible|terms|policy)/i.test(text)) return ERROR_DICTIONARY.CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH;
  if (/data ?manager/i.test(text) && /(not enabled|disabled|has not been used|enable it)/i.test(text)) return ERROR_DICTIONARY.DATA_MANAGER_API_NOT_ENABLED;
  return null;
}

/** Classify a Graph API error by code + subcode, falling back to the message text. */
export function metaError(e: { code?: number; error_subcode?: number; message?: string } | null | undefined): DictEntry | null {
  if (!e) return null;
  const sub = e.error_subcode ? String(e.error_subcode) : "";
  if (sub && ERROR_DICTIONARY[sub]) return ERROR_DICTIONARY[sub];
  if (e.code && sub && ERROR_DICTIONARY[`${e.code}/${sub}`]) return ERROR_DICTIONARY[`${e.code}/${sub}`];
  if (e.code && ERROR_DICTIONARY[String(e.code)]) return ERROR_DICTIONARY[String(e.code)];
  const msg = e.message ?? "";
  if (/url blocked|uri blocked|redirect_uri/i.test(msg)) return ERROR_DICTIONARY.uri_blocked;
  if (/terms|tos/i.test(msg) && /audience/i.test(msg)) return ERROR_DICTIONARY["1870034"];
  return null;
}

/** Every entry, for the panel's "what can go wrong" reference and for tests. */
export const dictionaryEntries = () => Object.values(ERROR_DICTIONARY);
