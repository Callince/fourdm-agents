/**
 * Every word the Meta setup says, and the pure functions that pick which words to say.
 *
 * No DB, no network, no `server-only` — the setup card imports this directly and
 * scripts/meta-connect-test.mts asserts on it.
 *
 * Two facts drive most of this copy, both verified against Meta's own behaviour:
 *  1. A new Meta app has **Standard Access** to Ads Management by default, and Standard Access is
 *     enough to create and update Custom Audiences on ad accounts the same business owns. App
 *     Review / Advanced Access only raises rate limits (≈5k vs ≈190k audience calls an hour),
 *     which Audience+ volumes never approach. So nothing here tells anyone to apply for review.
 *  2. A Custom Audience call is refused with subcode 1870034 / 1870090 until someone accepts the
 *     Custom Audience terms once per ad account. It is a legal agreement: Audience+ detects it and
 *     links to it, and never accepts it on anyone's behalf.
 */

import type { MetaAdAccount, MetaInspect, MetaStep, MetaZeroCause } from "./types";

/** The single biggest confidence blocker for anyone who has read Meta's docs. Said once, plainly. */
export const META_NO_APP_REVIEW =
  "No App Review is needed. A new Meta app already has Standard Access to Ads Management, and that is enough to create and update Custom Audiences on ad accounts your own business owns — App Review only raises rate limits far above anything Audience+ uses.";

/** Route honesty: Windsor cannot do this, so nobody should go looking for it there. */
export const META_ROUTE_HONESTY =
  "Windsor.ai cannot activate a Meta audience. It reads Meta ad spend, but it has no custom-audience action at all, so the only two ways to get a segment into Meta are the system-user token below and the file you upload yourself in Ads Manager.";

/** The one-time legal step, in the product's own words. */
export const META_TOS_EXPLAINER =
  "Meta refuses every Custom Audience call on an ad account until someone has accepted the Custom Audience terms for that account, once. It is a legal agreement, so Audience+ will never click it for you — this opens the page for this exact ad account, and then re-checks with Meta.";

/** That ad account's own Custom Audience terms page. */
export function metaTosUrl(adAccountId: string): string {
  const digits = String(adAccountId ?? "").replace(/^act_/, "").replace(/\D/g, "");
  return digits
    ? `https://business.facebook.com/ads/manage/customaudiences/tos?act=${digits}`
    : "https://business.facebook.com/ads/manage/customaudiences/tos";
}

/** Business settings, scoped to a business when we know which one. */
export function metaSystemUsersUrl(businessId?: string | null): string {
  return businessId
    ? `https://business.facebook.com/settings/system-users?business_id=${encodeURIComponent(businessId)}`
    : "https://business.facebook.com/settings/system-users";
}

/**
 * The guided walkthrough. One thing to do per step, a deep link to the screen it happens on,
 * a copy button wherever a value has to be typed on Meta's side, and — where it applies — what
 * Audience+ verifies for you afterwards, so nobody has to trust their own reading of the screen.
 */
export const META_WALKTHROUGH: MetaStep[] = [
  {
    id: "business",
    title: "Open Meta Business settings as an admin",
    body:
      "Sign in as an admin of the Business that owns this brand's ad account. If the top-left picker shows several businesses, choose the one whose name matches the brand — a token minted in the wrong business is the single most common reason uploads fail, and it looks perfectly valid until it doesn't.",
    link: "https://business.facebook.com/settings",
    verify: "We name the business your token belongs to, so you can check it against the brand.",
  },
  {
    id: "system_users",
    title: "In the left menu, open Users → System users",
    body:
      "It sits under the Users heading, below People and Partners. If System users isn't there at all, you aren't an admin of this business — stop here and use “Ask someone else to do this”; no amount of clicking will produce a token without that role.",
    link: "https://business.facebook.com/settings/system-users",
  },
  {
    id: "add",
    title: "Click Add and name the system user",
    body: "Call it something you will still recognise in a year. Role: Employee — Admin is not needed for audience uploads.",
    copy: "Audience+ audience sync",
  },
  {
    id: "assign",
    title: "Add assets → Ad accounts → tick this brand's ad account → Manage campaigns",
    body:
      "Switch on Manage campaigns for that account and save. Without this one permission Meta hands out a token quite happily and then refuses every upload, which is why this step has its own check below.",
    verify: "We list every ad account the token can actually see. If the list is empty, this step is usually why.",
  },
  {
    id: "generate",
    title: "Click Generate new token → tick ads_management → expiry Never",
    body:
      "Pick the business's app (no app yet? create one at developers.facebook.com — a new app already has the access this needs). Tick ads_management; nothing else in that long list is required. Leave expiry as Never. Meta shows the token exactly once, so copy the whole thing before closing the dialog.",
    copy: "ads_management",
    link: "https://developers.facebook.com/apps",
    verify: "We read the token's type, its permissions and its expiry back to you in words before anything is saved.",
  },
  {
    id: "paste",
    title: "Paste the token here",
    body:
      "It starts with EAA and is a few hundred characters long. We check it with Meta, tell you what it is, and then show every ad account it can see so you can tick the right one. You never type an account ID.",
    verify: "Token type, business, app, permissions, expiry, and the list of ad accounts — all read from Meta, not guessed.",
  },
  {
    id: "tos",
    title: "Accept the Custom Audience terms for that ad account, once",
    body:
      "If the account you tick hasn't had them accepted, we show a button that opens that account's own terms page, and a Check again that re-asks Meta. This is a legal agreement, so it has to be a person clicking it.",
    link: "https://business.facebook.com/ads/manage/customaudiences/tos",
    verify: "We ask Meta directly, before the first sync, instead of letting the first upload fail.",
  },
];

/** Kept as the catalogue's META_TOKEN_STEPS shape (title/body/copy/link). */
export const META_TOKEN_STEPS: { title: string; body: string; copy?: string; link?: string }[] = META_WALKTHROUGH.map((s) => ({
  title: s.title,
  body: s.body,
  ...(s.copy ? { copy: s.copy } : {}),
  ...(s.link ? { link: s.link } : {}),
}));

/**
 * The three real reasons a valid token sees no ad account. Exactly one is reported, with the
 * click path for that one — not a list of everything it could possibly be.
 */
export const META_ZERO_CAUSES: Record<MetaZeroCause, { title: string; why: string; steps: string[]; docsUrl: string }> = {
  missing_ads_management: {
    title: "The token doesn't carry ads_management",
    why: "Meta issued this token without the one permission that lets it see ad accounts, so the list is empty no matter which business it belongs to.",
    steps: [
      "Open business.facebook.com/settings/system-users and select the system user.",
      "Click Generate new token.",
      "Pick the business's app, then tick ads_management in the permission list (nothing else is needed).",
      "Set expiry to Never, generate, and copy the token — Meta shows it only once.",
      "Paste the new token above and check it again.",
    ],
    docsUrl: "https://developers.facebook.com/docs/marketing-api/system-users",
  },
  not_assigned: {
    title: "The ad account hasn't been assigned to this system user",
    why: "The token can see the business, so it is the right business — but nobody has given this system user the ad account itself, and Meta only lists assets that were assigned.",
    steps: [
      "Open business.facebook.com/settings/system-users and select the system user.",
      "Click Add assets → Ad accounts.",
      "Tick this brand's ad account.",
      "Switch on Manage campaigns for it, then Save changes.",
      "Come back and check the same token again — no new token is needed.",
    ],
    docsUrl: "https://www.facebook.com/business/help/442345745885606",
  },
  wrong_business: {
    title: "This token belongs to a different business",
    why: "The token can't see any business that owns ad accounts, which is what happens when it was generated inside another Business Manager than the one that owns this brand's ad account. A token from the wrong business is valid; it just can't see anything here.",
    steps: [
      "In Business settings, open the business picker at the top left and switch to the business that owns this brand's ad account (Accounts → Ad accounts lists what each business owns).",
      "In that business, open Users → System users and add one there (or select the existing one).",
      "Add assets → Ad accounts → tick this brand's account → switch on Manage campaigns → Save.",
      "Generate new token there, with ads_management ticked and expiry Never.",
      "Paste that token above. If you can't switch to that business, you aren't an admin of it — use “Ask someone else to do this”.",
    ],
    docsUrl: "https://www.facebook.com/business/help/1710077379203657",
  },
};

/** Meta's account_status codes, in words, with what each means for an upload. */
export const META_ACCOUNT_STATUS: Record<number, { label: string; ok: boolean; note: string | null }> = {
  1: { label: "active", ok: true, note: null },
  2: { label: "disabled", ok: false, note: "Meta has disabled this ad account — usually policy or payment. Audiences can't be uploaded until it's resolved in Ads Manager." },
  3: { label: "unsettled", ok: false, note: "There's an unpaid balance; audiences stay unusable until billing is settled." },
  7: { label: "pending risk review", ok: false, note: "Meta is reviewing the account; nothing can be uploaded until the review clears." },
  8: { label: "pending settlement", ok: false, note: "A payment is pending settlement on this account." },
  9: { label: "in grace period", ok: true, note: "In a billing grace period — audiences still work, but fix billing before it lapses." },
  100: { label: "pending closure", ok: false, note: "This account is being closed — pick another one." },
  101: { label: "closed", ok: false, note: "This ad account is closed — pick another one." },
  201: { label: "active", ok: true, note: null },
  202: { label: "closed", ok: false, note: "This ad account is closed — pick another one." },
};

export function accountStatus(code: number | null | undefined): { label: string; ok: boolean; note: string | null } {
  if (code == null) return { label: "status unknown", ok: true, note: "Meta didn't report a status for this account." };
  return META_ACCOUNT_STATUS[code] ?? { label: `status ${code}`, ok: true, note: `Meta reports an unfamiliar status code (${code}) — check it in Ads Manager before relying on a sync.` };
}

const DATE = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/**
 * The expiry sentence. "This token doesn't expire" is said **only** when Meta reported no expiry
 * at all; anything else states the date, and under 14 days it also warns.
 */
export function expiryWords(i: Pick<MetaInspect, "tokenType" | "neverExpires" | "expiresAt" | "expiresInDays">): string {
  if (i.neverExpires)
    return i.tokenType === "system_user"
      ? "This token doesn't expire."
      : "Meta reports no expiry on this token, but it is not a system-user token — it still dies when that person changes their password, leaves the business or removes the app. A system-user token is the one to rely on.";
  if (!i.expiresAt) return "Meta didn't say when this token expires, so treat it as short-lived and replace it with a system-user token.";
  const d = i.expiresInDays;
  if (d != null && d <= 0) return `This token expired on ${DATE(i.expiresAt)}. Uploads will fail until it's replaced.`;
  if (d != null && d <= 14)
    return `This token expires on ${DATE(i.expiresAt)} — ${d} day${d === 1 ? "" : "s"} away. Syncs stop working that day unless someone replaces it; a system-user token from Business settings doesn't expire.`;
  return `This token expires on ${DATE(i.expiresAt)}${d != null ? ` (${d} days away)` : ""}. A system-user token from Business settings wouldn't, if you'd rather not diarise it.`;
}

/** The token, described back to the person who pasted it. Pure, so the test can read every line. */
export function describeToken(i: MetaInspect): string[] {
  const out: string[] = [];
  out.push(
    i.tokenType === "system_user"
      ? "This is a system-user token — the kind that belongs to the business rather than to a person."
      : i.tokenType === "user"
        ? "This is a personal login token: it belongs to whoever signed in, not to the business."
        : i.tokenType === "page"
          ? "This is a Page token. Pages can't manage ad accounts, so it can't upload audiences."
          : i.tokenType === "app"
            ? "This is an app token, not a user or system-user token — it can't see ad accounts."
            : "Meta didn't say what kind of token this is.",
  );
  if (i.identity?.name) out.push(`Meta says it belongs to ${i.identity.name}.`);
  const biz = i.businesses.length ? i.businesses.map((b) => b.name).join(", ") : null;
  if (biz) out.push(`Business: ${biz}. Check that against the brand — a token from another business is valid but blind here.`);
  if (i.app?.name || i.app?.id) out.push(`App: ${i.app.name ?? `ID ${i.app.id}`}. ${META_NO_APP_REVIEW}`);
  out.push(
    i.scopes.length
      ? `Permissions on it: ${i.scopes.join(", ")}.${i.hasAdsManagement ? " ads_management is there, which is the only one audience uploads need." : " ads_management is missing, and it is the only one audience uploads need."}`
      : i.hasAdsManagement
        ? "Meta didn't list this token's permissions — normal for some system-user tokens — but it can read ad accounts, which is the real test."
        : "Meta didn't list any permissions for this token, so we couldn't confirm ads_management from the token itself.",
  );
  out.push(expiryWords(i));
  if (i.dataAccessExpiresAt && !i.expiresAt)
    out.push(`Separately, Meta's data access for this app lapses on ${DATE(i.dataAccessExpiresAt)} unless the app stays in use — that's about the app, not the token.`);
  out.push(
    i.adAccounts.length
      ? `It can see ${i.adAccounts.length} ad account${i.adAccounts.length === 1 ? "" : "s"} — tick the one that belongs to this brand.`
      : "It can't see any ad account, which is fixable — see below.",
  );
  return out;
}

/** The terms line for one account in the picker. `null` is never shown as accepted. */
export function termsWords(a: Pick<MetaAdAccount, "termsAccepted">): { label: string; tone: "good" | "warn" | "muted" } {
  if (a.termsAccepted === true) return { label: "Custom Audience terms accepted", tone: "good" };
  if (a.termsAccepted === false) return { label: "Custom Audience terms not accepted", tone: "warn" };
  return { label: "terms not confirmed yet", tone: "muted" };
}

/**
 * WhatsApp, once a Meta token is connected: what genuinely carries over, and what does not.
 * Nothing here pretends the webhook works on localhost, because it can't.
 */
export function whatsappReuse(state: { metaConnected: boolean; businessName?: string | null; publicUrl?: string | null }): {
  headline: string;
  reusable: string[];
  different: string[];
  localhost: string;
} {
  const biz = state.businessName ? ` (${state.businessName})` : "";
  return {
    headline: state.metaConnected
      ? `Some of this is already done: the same Meta Business${biz} and the same system user can mint the WhatsApp token too.`
      : "WhatsApp uses the same Meta Business as the audience sync, so it is worth doing them in one sitting.",
    reusable: state.metaConnected
      ? [
          "The Meta Business and the system user you already made — no second business, no second system user.",
          "Business settings is the same screen: Users → System users → your user → Generate new token.",
          "The same “Never” expiry, so the WhatsApp token doesn't need diarising either.",
        ]
      : [
          "One Meta Business and one system user cover both the audience sync and WhatsApp.",
          "Both tokens are generated from the same Business settings screen.",
        ],
    different: [
      "A different permission: WhatsApp needs whatsapp_business_messaging, not ads_management. Ticking one does not give you the other.",
      "A different asset: the WhatsApp Business Account (and its phone number) has to be assigned to the system user, the way the ad account was.",
      "A different ID: WhatsApp needs the phone number ID — the internal ID from the app's WhatsApp → API setup screen, not the phone number itself.",
      "Not the token on the app dashboard: the temporary one there lasts 24 hours. The system-user token is the permanent one.",
      "If a BSP (Gupshup, Wati and similar) runs the number, only they can issue these — ask them instead.",
    ],
    localhost:
      state.publicUrl && !/^https?:\/\/localhost|127\.0\.0\.1/.test(state.publicUrl)
        ? `Incoming messages also need a webhook Meta can reach over public HTTPS. This install is at ${state.publicUrl}, so use that plus /api/ingest/whatsapp when Meta asks for a callback URL.`
        : "Incoming messages also need a webhook on a public HTTPS URL. This install is running on localhost, which Meta cannot reach — sending works, but WhatsApp enquiries will not arrive until Audience+ is on a public HTTPS address.",
  };
}
