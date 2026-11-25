/**
 * Credential kinds held in the per-tenant vault (§10 step 5). Every module reads secrets by
 * these exact kind + field names via getCredential(q, tenantId, kind).
 */
export type CredField = { key: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string; help?: string };
export type CredKind = { kind: string; name: string; group: "AI models" | "Ad platforms" | "Messaging" | "Analytics & SEO"; fields: CredField[]; docs?: string; purpose: string };

export const CREDENTIAL_KINDS: CredKind[] = [
  { kind: "openrouter", name: "OpenRouter", group: "AI models", purpose: "Low-cost models for segment naming and stat narration", docs: "https://openrouter.ai/keys",
    fields: [{ key: "api_key", label: "API key", secret: true, placeholder: "sk-or-v1-…" }] },
  { kind: "anthropic", name: "Anthropic (Claude)", group: "AI models", purpose: "Lead scoring rationale, Brand Uplift and Deep Research", docs: "https://console.anthropic.com/settings/keys",
    fields: [{ key: "api_key", label: "API key", secret: true, placeholder: "sk-ant-…" }] },
  { kind: "google_ads", name: "Google Ads — Customer Match (legacy API)", group: "Ad platforms", purpose: "Upload hashed segment members to Customer Match lists on an integration that was already uploading before 1 April 2026", docs: "https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match",
    fields: [
      { key: "client_id", label: "OAuth client ID" },
      { key: "client_secret", label: "OAuth client secret", secret: true },
      { key: "refresh_token", label: "OAuth refresh token", secret: true },
      { key: "customer_id", label: "Customer ID", placeholder: "123-456-7890" },
      { key: "login_customer_id", label: "Manager (MCC) ID", optional: true, placeholder: "Only if accessed via a manager account" },
      { key: "api_version", label: "API version", optional: true, placeholder: "v21" },
      { key: "developer_token", label: "Developer token — legacy, only if you already have one", secret: true, optional: true,
        help: "Leave this blank. Google retired developer tokens on 9 September 2026, so there is nothing to apply for, and API access now depends on the Google Cloud project instead. If you already hold a token from before then, paste it and Audience+ keeps sending it on this older route." },
    ] },
  // Google closed Customer Match uploads through the Ads API to new integrations on 1 April 2026;
  // this is the route Google now supports. A service-account key — no developer token, no OAuth
  // redirect, no allowlisting. Normally set up from the Google Data Manager card (Settings → Ad
  // accounts) or the Connection Manager's smart paste; the field keys below are the ones both write.
  { kind: "google_data_manager", name: "Google Data Manager (Customer Match)", group: "Ad platforms", purpose: "Upload hashed segment members to a Customer Match audience with a Google service account", docs: "https://developers.google.com/data-manager/api/get-started/set-up-access",
    fields: [
      { key: "service_account_json", label: "Service-account key (JSON)", secret: true, help: "The whole JSON file from Google Cloud → IAM & Admin → Service accounts → Keys. Test runs a validate-only upload: it proves the whole chain and stores nothing." },
      { key: "client_email", label: "Service-account email", optional: true, placeholder: "…@….iam.gserviceaccount.com", help: "Read from the key. Add it as a user with Standard access in Google Ads → Admin → Access and security." },
      { key: "audience_id", label: "Customer Match audience ID", optional: true, placeholder: "987654321", help: "You don't have to find this: the Data Manager card reads it out of a pasted Google Ads link, or creates the Customer Match list for you. Google Ads → Tools → Audience manager → your Customer list, if you'd rather do it by hand." },
      { key: "operating_account_id", label: "Google Ads customer ID", optional: true, placeholder: "123-456-7890", help: "Also read out of a pasted Google Ads link. By hand it's the 10 digits at the top right of Google Ads." },
      { key: "login_account_id", label: "Manager (MCC) ID", optional: true, placeholder: "Only if accessed via a manager account" },
    ] },
  // Normally filled from the Meta card in Connections (paste the token → tick the ad account);
  // these are the field keys that card writes, and the ones the sync reads.
  { kind: "meta_ads", name: "Meta Marketing API", group: "Ad platforms", purpose: "Sync hashed segment members to Custom Audiences", docs: "https://developers.facebook.com/docs/marketing-api/system-users",
    fields: [
      { key: "access_token", label: "System user access token", secret: true,
        help: "Business settings → Users → System users → Generate new token, with ads_management ticked and expiry Never. It starts with EAA. No App Review is needed for this — a new Meta app already has the access that Custom Audiences require. The Connections card checks it with Meta before it is saved and tells you which business, app and expiry it really has." },
      { key: "ad_account_id", label: "Ad account ID", placeholder: "act_1234567890",
        help: "Choose it from the list on the Connections → Meta card rather than typing it: only accounts the token can actually see are offered, with the currency, the account status and whether the Custom Audience terms are accepted." },
      { key: "api_version", label: "Graph API version", optional: true, placeholder: "v21.0", help: "Leave blank unless you need to pin a version — Audience+ uses a current one by default." },
    ] },
  { kind: "windsor", name: "Windsor.ai", group: "Ad platforms", purpose: "Ad spend & performance for Google Ads and Meta; optional Customer Match fallback", docs: "https://onboard.windsor.ai/app/api-key",
    fields: [{ key: "api_key", label: "API key", secret: true }] },
  { kind: "apify", name: "Apify", group: "Analytics & SEO", purpose: "Optional Google News / dealer-review mentions for Sentiment → Demand", docs: "https://console.apify.com/account/integrations",
    fields: [{ key: "api_token", label: "API token", secret: true }] },
  { kind: "calendarific", name: "Calendarific", group: "Analytics & SEO", purpose: "Import state-level Indian holidays into the festival calendar", docs: "https://calendarific.com/account",
    fields: [{ key: "api_key", label: "API key", secret: true }] },
  { kind: "linkedin_ads", name: "LinkedIn Matched Audiences", group: "Ad platforms", purpose: "Stretch: hashed-email matched audiences on request", docs: "https://learn.microsoft.com/linkedin/marketing/matched-audiences/matched-audiences",
    fields: [
      { key: "access_token", label: "Access token", secret: true },
      { key: "ad_account_id", label: "Ad account ID", placeholder: "urn:li:sponsoredAccount:…" },
    ] },
  { kind: "whatsapp_bsp", name: "WhatsApp Business (Cloud API / BSP)", group: "Messaging", purpose: "Ingest WhatsApp enquiries into the event layer and lead routing", docs: "https://developers.facebook.com/docs/whatsapp/cloud-api",
    fields: [
      { key: "access_token", label: "Access token", secret: true,
        help: "Use a system-user token from Business settings with the whatsapp_business_messaging permission — the same Business and system user as the Meta audience token, but a different permission and the WhatsApp Business Account assigned instead of the ad account. Not the token on the app dashboard's API setup page: that one expires in 24 hours." },
      { key: "phone_number_id", label: "Phone number ID", placeholder: "109876543210987", help: "The internal ID from the Meta app → WhatsApp → API setup, not the phone number itself." },
      { key: "verify_token", label: "Webhook verify token", secret: true, optional: true,
        help: "Only needed for incoming messages, and those also need a webhook on a public HTTPS URL Meta can reach — a localhost install cannot receive them at all." },
      { key: "app_secret", label: "App secret (for signature checks)", secret: true, optional: true },
    ] },
  { kind: "google_oauth", name: "GA4 & Search Console", group: "Analytics & SEO", purpose: "Read GA4 and Search Console via OAuth for cross-reference", docs: "https://developers.google.com/identity/protocols/oauth2",
    fields: [
      { key: "client_id", label: "OAuth client ID" },
      { key: "client_secret", label: "OAuth client secret", secret: true },
      { key: "refresh_token", label: "OAuth refresh token", secret: true },
      { key: "ga4_property_id", label: "GA4 property ID", optional: true, placeholder: "properties/123456789" },
      { key: "gsc_site", label: "Search Console site", optional: true, placeholder: "sc-domain:brand.com" },
    ] },
  { kind: "dataforseo", name: "DataForSEO", group: "Analytics & SEO", purpose: "Market keyword volume and SERP rankings for Search Intent and SEO correlation", docs: "https://app.dataforseo.com/api-access",
    fields: [
      { key: "login", label: "API login (email)" },
      { key: "password", label: "API key", secret: true, help: "The auto-generated key from app.dataforseo.com/api-access — DataForSEO's own page labels it \"API password\". Never your account password. A base64 login:key blob is also accepted here." },
    ] },
  { kind: "ahrefs", name: "Ahrefs", group: "Analytics & SEO", purpose: "Ranking positions and competitor visibility", docs: "https://ahrefs.com/api",
    fields: [{ key: "api_key", label: "API key", secret: true }] },
];

export const CRED_BY_KIND = Object.fromEntries(CREDENTIAL_KINDS.map((c) => [c.kind, c]));
