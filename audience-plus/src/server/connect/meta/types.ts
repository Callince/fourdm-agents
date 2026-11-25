/**
 * Shapes shared by the Meta setup server code, its API routes and the setup card.
 *
 * Deliberately free of `server-only` and of any import that touches the network or the DB, so the
 * client component and scripts/meta-connect-test.mts can both use them.
 */

export type MetaTokenType = "system_user" | "user" | "page" | "app" | "unknown";

/** Why /me/adaccounts came back empty. Exactly one of these, each with its own click path. */
export type MetaZeroCause = "missing_ads_management" | "not_assigned" | "wrong_business";

export type MetaAdAccount = {
  /** act_1234567890 — what gets saved, and what the picker returns. */
  id: string;
  /** The digits only, for deep links. */
  accountId: string;
  name: string;
  /** Meta's account_status in words ("active", "disabled", …). */
  status: string;
  statusOk: boolean;
  /** What a non-active status means for uploads, when it isn't active. */
  statusNote: string | null;
  currency: string | null;
  business: { id: string; name: string } | null;
  /**
   * Custom Audience terms: true accepted, false not accepted, null = Meta didn't say.
   * null is never rendered as "accepted" — the live check before saving is what decides.
   */
  termsAccepted: boolean | null;
  /** That account's own terms page. */
  tosUrl: string;
};

/** The one-sentence-plus-click-path answer when the person can't do this themselves. */
export type MetaRightsProblem = {
  /** What is true, in one sentence. */
  what: string;
  /** The role they need, named. */
  roleNeeded: string;
  /** Offer the handoff generator pre-filled. */
  handoff: boolean;
};

export type MetaInspect = {
  ok: boolean;
  /** What this token is, in one sentence. */
  message: string;
  /** What to do next. Always present when ok is false. */
  hint: string | null;
  tokenType: MetaTokenType;
  /** Only true when Meta reports no expiry at all — never inferred from the token type. */
  neverExpires: boolean;
  expiresAt: string | null;
  expiresInDays: number | null;
  /** Set when the token expires in under 14 days (or has already). */
  expiryWarning: string | null;
  dataAccessExpiresAt: string | null;
  scopes: string[];
  hasAdsManagement: boolean;
  hasWhatsAppMessaging: boolean;
  /** Who Meta says the token belongs to (/me) — a name, never a secret. */
  identity: { id: string; name: string } | null;
  /** The app the token was issued for, when Meta names it. */
  app: { id: string | null; name: string | null } | null;
  /** Businesses this token can see at all — the evidence behind the zero-accounts verdict. */
  businesses: { id: string; name: string }[];
  /** Every ad account the token can actually see. The user ticks one; nothing is ever typed. */
  adAccounts: MetaAdAccount[];
  /** Set only when adAccounts is empty. */
  zeroCause: MetaZeroCause | null;
  /** The exact click path for that one cause. */
  zeroSteps: string[];
  /** Plain-words recap of what was pasted, line by line. */
  summary: string[];
  /** Named when the person doing the setup can't finish it themselves. */
  rightsProblem: MetaRightsProblem | null;
  /** Last 4 only. The token itself is never stored, logged or echoed. */
  masked: string;
};

export type MetaTermsReason = "ok" | "terms" | "permission" | "invalid_token" | "unknown";

export type MetaTermsCheck = {
  adAccountId: string;
  accepted: boolean;
  reason: MetaTermsReason;
  message: string;
  /** Always present: what to do next. */
  hint: string;
  /** Deep link to this account's own Custom Audience terms page. */
  tosUrl: string;
  /** Meta's subcode, when it gave one (1870034 / 1870090 are the terms ones). */
  subcode: number | null;
};

/** One step of the guided walkthrough. */
export type MetaStep = {
  id: string;
  title: string;
  body: string;
  /** Deep link straight to the Meta screen this step is about. */
  link?: string;
  /** A value that must be typed on Meta's side — offered with a copy button. */
  copy?: string;
  /** What Audience+ checks for you once the token is pasted. */
  verify?: string;
};
