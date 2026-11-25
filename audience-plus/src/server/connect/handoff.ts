/**
 * "Ask someone else to do this" — the brand's ad-ops person, agency or BSP usually holds the
 * access. This writes the request for them: what to send, where to click, and a line telling
 * them not to send passwords. Audience+ sends no email itself; the user copies it or opens
 * their own mail/WhatsApp app.
 *
 * Pure: no DB, no network.
 */

import { CONN_BY_KEY, type ConnKey } from "./catalog";

export type HandoffInput = {
  conn: ConnKey;
  brandName: string;
  /** Who is asking (used in the sign-off only). */
  requesterName?: string;
  /** Optional hints the user already knows, to remove a round trip. */
  adAccountId?: string;
  customerId?: string;
  website?: string;
};

export type Handoff = {
  conn: ConnKey;
  subject: string;
  /** The whole message, ready to paste into email. */
  body: string;
  /** Same content, compressed for a chat app. */
  whatsapp: string;
  mailto: string;
  whatsappUrl: string;
  /** The bullet list on its own, for the UI. */
  asks: string[];
  safetyLine: string;
};

const SAFETY =
  "Please don't send me any password, and don't share your own login — I only need the values listed above. If anything here needs a password to create, keep the password and send only the result.";

type Spec = { asks: string[]; where: string[]; why: string; extra?: string };

function spec(conn: ConnKey, i: HandoffInput): Spec {
  switch (conn) {
    case "meta_audiences":
      return {
        why: "so our audience platform can create and refresh Custom Audiences for this brand automatically",
        asks: [
          `A Meta system-user access token with the ads_management permission for the ad account ${i.adAccountId || "(the brand's ad account)"} — it starts with EAA and should be set to never expire.`,
          `The ad account ID itself, in the form act_1234567890${i.adAccountId ? ` (I believe it is ${i.adAccountId} — please confirm)` : ""}.`,
        ],
        where: [
          "business.facebook.com/settings → Users → System users → Add (role: Employee)",
          "Add assets → Ad accounts → tick this brand's account → switch on Manage campaigns → Save",
          "Generate new token → pick the business app → tick ads_management → expiry: Never → copy the token (Meta shows it only once)",
          "Ads Manager → Audiences on that ad account → accept the Custom Audience terms once (uploads are refused until someone does)",
        ],
        extra:
          "No app review is needed for this — a new Meta app already has the access level that creating Custom Audiences requires. The only two things that matter are that the token belongs to the business owning the ad account, and that the Custom Audience terms have been accepted once for that account.",
      };
    case "google_audiences":
    case "google_datamanager":
      return {
        why: "so our audience platform can keep a Customer Match audience in Google Ads up to date automatically (Google's current API for this is Data Manager — no developer token and no app review involved)",
        asks: [
          "A service-account key file (JSON) for a Google Cloud project with the Data Manager API enabled.",
          "That service account's email granted access on this brand's Google Ads account (Admin → Access and security → add the service-account email). Standard access is enough.",
          "The Customer Match audience ID we should upload into — or tell me to create a new audience and I'll send you the name to approve.",
          "The Google Ads customer ID for this brand (the 10-digit number top-right)" + (i.customerId ? ` — I think it is ${i.customerId}, please confirm.` : "."),
        ],
        where: [
          "Cloud project + key file: console.cloud.google.com → APIs & Services → enable Data Manager API → Credentials → Service accounts → Keys → Add key (JSON)",
          "Google Ads access: Google Ads → Admin → Access and security → paste the service-account email",
          "Audience ID: Google Ads → Tools → Audience manager → your Customer Match list",
        ],
        extra:
          "The key file is a secret: if you can, send it through a password manager or a private link rather than plain email, and tell me so I can delete the copy once it's in.",
      };
    case "windsor":
      return {
        why: "so we can report cost per real lead and cost per real sale, not just platform-reported conversions",
        asks: [
          "The Windsor.ai API key for the workspace that has this brand's ad accounts connected (onboard.windsor.ai → API key).",
          "Confirmation of which Google Ads and Meta accounts in that workspace belong to this brand, by name and ID — we will only read those.",
          "If the Google account was connected to Windsor a while ago, please disconnect and reconnect it there. Windsor now uploads audiences through Google's Data Manager API, and an older connection keeps reporting spend fine while refusing every audience upload.",
        ],
        where: ["onboard.windsor.ai/app/api-key", "Windsor.ai → Data sources, to list the connected accounts and to reconnect one"],
      };
    case "whatsapp":
      return {
        why: "so WhatsApp enquiries land in the same place as web enquiries and get routed to the right dealer",
        asks: [
          "The WhatsApp Cloud API access token for the brand's number.",
          "The phone number ID (the internal ID, not the phone number).",
          "The webhook verify token, if one is set.",
        ],
        where: [
          "Meta app → WhatsApp → API setup (token and phone number ID)",
          "If a BSP such as Gupshup or Wati runs the number, ask their support for API access instead",
        ],
      };
    case "ai_models":
      return {
        why: "so the platform can write the summaries and name audience segments",
        asks: [
          "An OpenRouter API key (starts with sk-or-v1-), and/or an Anthropic API key (starts with sk-ant-).",
          "Confirmation of whose account it is billed to, so we can budget it.",
        ],
        where: ["openrouter.ai/keys", "console.anthropic.com/settings/keys"],
      };
    case "market_data":
      return {
        why: "so we can compare the brand's demand against the whole market's search demand",
        asks: [
          "The DataForSEO API login (an email) and API key from their API access page, where it is labelled \"API password\" — not your account password.",
          "Or, if you use Ahrefs instead, an Ahrefs API key.",
        ],
        where: ["app.dataforseo.com/api-access", "ahrefs.com/api"],
      };
    case "ga4_gsc":
      return {
        why: "so we can reconcile our figures against GA4 and Search Console",
        asks: [
          "The GA4 property ID (properties/123456789) and the Search Console property (sc-domain:example.com).",
          "Read access for a Google account we can connect, or an OAuth client ID, client secret and refresh token if you already have one.",
        ],
        where: ["GA4 → Admin → Property details", "Search Console → Settings"],
      };
    case "calendarific":
      return { why: "so state-wise festival dates load automatically", asks: ["A Calendarific API key (calendarific.com/account — the free plan is enough)."], where: ["calendarific.com/account"] };
    case "apify":
      return { why: "so we can track news and review mentions of the brand", asks: ["An Apify API token (console.apify.com/account/integrations)."], where: ["console.apify.com/account/integrations"] };
  }
}

export function buildHandoff(i: HandoffInput): Handoff {
  const def = CONN_BY_KEY[i.conn];
  if (!def) throw new Error(`Unknown connection ${i.conn}`);
  const s = spec(i.conn, i);
  const brand = i.brandName || "our brand";
  const subject = `${brand}: access needed for ${def.title.toLowerCase()}`;
  const sign = i.requesterName ? `\n\nThanks,\n${i.requesterName}` : "\n\nThanks!";
  const body =
    `Hi,\n\n` +
    `We're setting up ${brand}${i.website ? ` (${i.website})` : ""} on Audience+, ${s.why}. ` +
    `You hold the access for this, so could you send me the following?\n\n` +
    s.asks.map((a, n) => `${n + 1}. ${a}`).join("\n") +
    `\n\nWhere to find it:\n` +
    s.where.map((w) => `- ${w}`).join("\n") +
    (s.extra ? `\n\n${s.extra}` : "") +
    `\n\n${SAFETY}\n\n` +
    `Once you send it back I'll paste it in — nothing else is needed from you.` +
    sign;
  const whatsapp =
    `Hi! Setting up ${brand} on Audience+ — ${s.why}. Could you send:\n` +
    s.asks.map((a, n) => `${n + 1}. ${a}`).join("\n") +
    `\n\n${SAFETY}`;
  return {
    conn: i.conn,
    subject,
    body,
    whatsapp,
    asks: s.asks,
    safetyLine: SAFETY,
    mailto: `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    whatsappUrl: `https://wa.me/?text=${encodeURIComponent(whatsapp)}`,
  };
}
