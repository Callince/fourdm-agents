/**
 * The four steps that actually stand between a brand and a working Google Customer Match
 * upload — and, for each one, how we know whether it is done without asking the user to assert
 * anything.
 *
 *   1  key       the service-account JSON key is saved            (we can see it)
 *   2  api       the Data Manager API is enabled in that project  (derived from the probe)
 *   3  access    the service-account email is a user on the Ads account (derived from the probe)
 *   4  audience  a Customer Match list is selected or created     (we can see it)
 *
 * Steps 2 and 3 are invisible from here: Google only tells you about them when you try. So the
 * validate-only probe IS the check, and its failure signature is classified into exactly one
 * step. Getting a *later* failure is itself proof that the earlier steps passed — a 404 on the
 * audience means the sign-in, the API and the account access all worked — so a single probe can
 * tick several boxes at once. That is the whole trick, and it is why nothing here asks
 * "have you done this yet?".
 *
 * Pure: no DB, no network, no secrets. Classification runs over the text Google returned (and
 * over the sentences this product writes about it), never over an error code alone.
 */

export type GoogleFailureCode =
  | "no_key"
  | "key_invalid"
  | "clock"
  | "api_disabled"
  | "auth"
  | "no_access"
  | "terms"
  | "audience_missing"
  | "not_enrolled"
  | "rate_limit"
  | "google_down"
  | "shape"
  | "network"
  | "unknown";

export type GoogleStepKey = "key" | "api" | "access" | "audience";
export const GOOGLE_STEP_ORDER: GoogleStepKey[] = ["key", "api", "access", "audience"];

export type GoogleFailure = {
  code: GoogleFailureCode;
  /** Which of the four steps is at fault. */
  step: GoogleStepKey;
  /** What went wrong, with no Google error code left untranslated. */
  headline: string;
  /** The single next action. */
  next: string;
  /** True when Google told us the account itself isn't allowed to use Customer Match. */
  ineligible?: boolean;
};

const has = (t: string, re: RegExp) => re.test(t);

/**
 * Classify one failure. `text` is whatever we have: Google's message, our own translated
 * sentence, or both concatenated — the signatures are chosen to match either.
 */
export function classifyGoogleFailure(text: string | null | undefined, status?: number | null): GoogleFailure {
  const t = String(text ?? "");
  if (!t.trim() && status == null) return { code: "unknown", step: "api", headline: "No answer from Google was recorded.", next: "Press Test — it repeats exactly what Google says, and uploads nothing." };
  // Our own recorded messages start "Step N of 4 …". Trust that over any regex when it's there,
  // so a stored result classifies back to exactly the step it was classified into.
  const stated = /\bstep ([1-4]) of 4\b/i.exec(t);
  const out = (f: GoogleFailure): GoogleFailure => (stated ? { ...f, step: GOOGLE_STEP_ORDER[Number(stated[1]) - 1] } : f);
  return out(classify(t, status));
}

function classify(t: string, status?: number | null): GoogleFailure {

  if (has(t, /no (?:google )?service-account key|paste the service-account|isn't a service account|missing: (?:project_id|client_email|private_key)|isn't a PEM private key|couldn't be used to sign|isn't valid JSON|service-account key is missing or unreadable/i))
    return { code: "key_invalid", step: "key", headline: "The service-account key is missing or unreadable.", next: "Drop the .json file Google Cloud downloaded onto step 1 again, unchanged." };

  if (has(t, /\bclock\b|out of time|\biat\b|too early|too late/i) && has(t, /jwt|sign|grant|token/i))
    return { code: "clock", step: "key", headline: "Google rejected the signed request because this server's clock is wrong.", next: "Fix the system time on the server, then press Test again." };

  if (has(t, /has not been used in project|serviceusage|service_disabled|api has not been enabled|data ?manager api (?:is ?n['\u2019]?t|is not) switched on|enable the data manager api|data manager api page|invalid_scope|refused the data manager scope/i))
    return {
      code: "api_disabled",
      step: "api",
      headline: "The Data Manager API is not switched on in that Google Cloud project.",
      next: "Open the Data Manager API page for this project and press Enable, wait a minute, then press Test again.",
    };

  if (has(t, /customer match.{0,40}(?:(?:is ?n['\u2019]?t|not) (?:enabled|allowed|eligible|enrolled)|policy)|(?:is ?n['\u2019]?t|not) (?:enabled|allowed|eligible|enrolled).{0,40}customer match|customer_match_not|not eligible for customer match|CUSTOMER_MATCH_NOT|isn't allowed to use customer match/i) && has(t, /polic|eligib|enroll|allow/i))
    return {
      code: "not_enrolled",
      step: "access",
      headline: "Google says this Ads account isn't allowed to use Customer Match.",
      next: "Google grants Customer Match per account on policy and history — open Google Ads → Tools → Audience manager on that account to see what it asks for, or use a file download meanwhile.",
      ineligible: true,
    };

  if (has(t, /terms of service|termsofservice|customer match terms|accept the terms/i))
    return {
      code: "terms",
      step: "access",
      headline: "The Customer Match terms have not been accepted on this Google Ads account.",
      next: "Open Google Ads → Tools → Audience manager → Your data, accept the Customer Match terms once, then tick the acknowledgement here and press Test.",
    };

  if (status === 401 || has(t, /invalid_grant|unauthorized_client|invalid_client|sign-in failed|didn't recognise this service account|(?:wouldn't|would not) accept the sign-in|accept the service account's sign-in/i))
    return { code: "auth", step: "key", headline: "Google would not accept the service account's sign-in.", next: "The key was probably deleted or the account disabled — create a fresh JSON key in Google Cloud and drop it on step 1." };

  if (status === 403 || has(t, /permission|permission_denied|denied|unauthoriz|can't act on google ads account|caller does not have|not a user on that google ads account|access and security/i))
    return {
      code: "no_access",
      step: "access",
      headline: "The service-account address is not a user on that Google Ads account yet.",
      next: "In Google Ads → Admin → Access and security, invite the service-account address shown here with Standard access, then press Test again.",
    };

  if (status === 404 || has(t, /productdestinationid|user ?list|audience id .{0,40}(?:is ?n['\u2019]?t|is not)|not found|does not exist|invalid audience|customer match list this account can reach/i))
    return {
      code: "audience_missing",
      step: "audience",
      headline: "That audience ID isn't a Customer Match list this account can reach.",
      next: "Open Audience manager on that account and paste the link to the right list — we read the audience ID straight out of it — or press \"Create the list for me\". That ID may simply belong to a different Ads account.",
    };

  if (status === 429 || has(t, /quota|rate[- ]?limit|resource_exhausted|too many requests/i))
    return { code: "rate_limit", step: "api", headline: "Google is rate-limiting this Cloud project right now.", next: "Nothing was lost — wait a few minutes and press Test again." };

  if ((status ?? 0) >= 500 || has(t, /internal error|backend error|unavailable|try again later|having trouble at its end/i))
    return { code: "google_down", step: "api", headline: "Google's Data Manager API is having trouble at its end.", next: "Nothing was lost — press Test again in a few minutes." };

  if (has(t, /couldn't reach|network error|timed out|timeout/i))
    return { code: "network", step: "api", headline: "This server couldn't reach Google at all.", next: "Check the server's outbound network, then press Test again." };

  if (status === 400 || has(t, /invalid_argument|invalid argument|composite|upload key|uploadkeytype|rejected the shape of the request/i))
    return {
      code: "shape",
      step: "audience",
      headline: "Google rejected the shape of the request — usually the account number and the audience ID the wrong way round.",
      next: "Paste the Google Ads link again so both IDs are read from it, then press Test.",
    };

  return { code: "unknown", step: "api", headline: `Google refused the check: ${t.slice(0, 180)}`, next: "Press Test again; if it says the same thing, paste the Google Ads link again so both IDs come straight from Google." };
}

// ───────────────────────── the four steps ─────────────────────────

export type GoogleStepState = "done" | "todo" | "blocked" | "unknown";

export type GoogleStep = {
  key: GoogleStepKey;
  n: number;
  title: string;
  state: GoogleStepState;
  done: boolean;
  /** What is true right now, one sentence. */
  detail: string;
  /** Exactly one thing to do, or null when the step is done. */
  action: {
    label: string;
    /** A deep link to the precise console page, when Google has one. */
    href?: string;
    /** The value to paste there, with a copy button. */
    copy?: { label: string; value: string };
    /** Something to do on this card rather than in Google. */
    inApp?: "key" | "paste" | "create" | "test";
  } | null;
};

export type ChecklistInput = {
  keySaved: boolean;
  projectId: string | null;
  /** Full service-account address — the value the user must paste into Google Ads. */
  clientEmail: string | null;
  operatingAccountId: string | null;
  audienceId: string | null;
  lastTest: { ok: boolean; message: string | null } | null;
};

export const cloudLibraryUrl = (projectId?: string | null) =>
  `https://console.cloud.google.com/apis/library/datamanager.googleapis.com${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`;
/** Google Ads deep links take the account as `__c`, so the right account is already open. */
export const adsAccessUrl = (customerId?: string | null) =>
  `https://ads.google.com/aw/settings/access${customerId ? `?__c=${encodeURIComponent(String(customerId).replace(/\D/g, ""))}` : ""}`;
export const adsAudiencesUrl = (customerId?: string | null) =>
  `https://ads.google.com/aw/audiences/management${customerId ? `?__c=${encodeURIComponent(String(customerId).replace(/\D/g, ""))}` : ""}`;

/**
 * The live checklist. A failure at step N is proof that steps before N passed, so one probe can
 * tick several boxes; steps after the failure stay `unknown` rather than claiming to be wrong.
 */
export function googleChecklist(i: ChecklistInput): GoogleStep[] {
  const fail = i.lastTest && !i.lastTest.ok ? classifyGoogleFailure(i.lastTest.message) : null;
  const passed = !!i.lastTest?.ok;
  const failIdx = fail ? GOOGLE_STEP_ORDER.indexOf(fail.step) : -1;

  /** Everything before the failing step is proven good; everything after is simply not known yet. */
  const derived = (key: GoogleStepKey): GoogleStepState => {
    if (passed) return "done";
    if (!fail) return "unknown";
    const idx = GOOGLE_STEP_ORDER.indexOf(key);
    if (idx < failIdx) return "done";
    if (idx === failIdx) return "blocked";
    return "unknown";
  };

  const acct = i.operatingAccountId;
  const steps: GoogleStep[] = [];

  // ── 1 ── the key
  {
    const state: GoogleStepState = !i.keySaved ? "todo" : derived("key") === "blocked" ? "blocked" : "done";
    steps.push({
      key: "key",
      n: 1,
      title: "Service-account key saved",
      state,
      done: state === "done",
      detail: !i.keySaved
        ? "Nothing saved yet. Drag the .json file Google Cloud downloaded straight onto this card, or paste its contents."
        : state === "blocked"
          ? (fail?.headline ?? "Google refused this key.")
          : `Saved${i.projectId ? ` · Cloud project ${i.projectId}` : ""}. The private key is never shown again.`,
      action:
        state === "done"
          ? null
          : { label: i.keySaved ? "Replace the key" : "Drop or paste the JSON key", inApp: "key", href: "https://console.cloud.google.com/iam-admin/serviceaccounts" },
    });
  }

  // ── 2 ── the API
  {
    const state = i.keySaved ? derived("api") : "unknown";
    steps.push({
      key: "api",
      n: 2,
      title: "Data Manager API switched on in that project",
      state,
      done: state === "done",
      detail:
        state === "done"
          ? `Google answered this key, so the API is on${i.projectId ? ` in ${i.projectId}` : ""}.`
          : state === "blocked"
            ? (fail?.headline ?? "Google says the API isn't enabled in that project.")
            : i.keySaved
              ? "Not checked yet — the Test at the bottom proves it without uploading anything."
              : "Checked automatically once a key is saved.",
      action:
        state === "done"
          ? null
          : state === "blocked"
            ? { label: "Enable the Data Manager API", href: cloudLibraryUrl(i.projectId), copy: i.projectId ? { label: "Project ID", value: i.projectId } : undefined }
            : { label: "Run the test", inApp: "test" },
    });
  }

  // ── 3 ── the Ads account user
  {
    const state = i.keySaved && acct ? derived("access") : i.keySaved ? "todo" : "unknown";
    const notEnrolled = fail?.ineligible && state === "blocked";
    steps.push({
      key: "access",
      n: 3,
      title: "Service-account address added to the Google Ads account",
      state,
      done: state === "done",
      detail:
        state === "done"
          ? `Google let this key act on Ads account ${acct ?? "—"}.`
          : notEnrolled
            ? (fail?.headline ?? "This Ads account isn't enrolled in Customer Match.")
            : state === "blocked"
              ? (fail?.headline ?? "The service-account address isn't a user on that account yet.")
              : !acct
                ? "Paste the Google Ads link (or the 10-digit account number) below and this fills itself in."
                : `Add the address below as a user on Ads account ${acct}, with Standard access. Google shows it as pending — that's normal, and uploads work anyway.`,
      action:
        state === "done"
          ? null
          : !acct
            ? { label: "Paste the Google Ads link", inApp: "paste" }
            : {
                label: notEnrolled ? "Open Audience manager for this account" : "Open Access and security for this account",
                href: notEnrolled ? adsAudiencesUrl(acct) : adsAccessUrl(acct),
                copy: i.clientEmail ? { label: "Service-account address to invite", value: i.clientEmail } : undefined,
              },
    });
  }

  // ── 4 ── the audience
  {
    const state: GoogleStepState = !i.audienceId ? "todo" : derived("audience") === "blocked" ? "blocked" : i.audienceId && passed ? "done" : "unknown";
    steps.push({
      key: "audience",
      n: 4,
      title: "Customer Match list chosen",
      state,
      done: state === "done",
      detail: !i.audienceId
        ? "None chosen. We can create one for you in that account, or read the ID out of an Audience manager link."
        : state === "blocked"
          ? (fail?.headline ?? "Google couldn't reach that audience from this account.")
          : state === "done"
            ? `Google validated an upload into audience ${i.audienceId}.`
            : `Audience ${i.audienceId} is set, but not yet proved — press Test.`,
      action:
        state === "done"
          ? null
          : !i.audienceId
            ? { label: "Create the list for me", inApp: "create", href: adsAudiencesUrl(acct) }
            : state === "blocked"
              ? { label: "Pick a different list", inApp: "paste", href: adsAudiencesUrl(acct) }
              : { label: "Run the test", inApp: "test" },
    });
  }

  return steps;
}

// ───────────────────────── the eligibility truth, said once ─────────────────────────

/** Google's documented thresholds, quoted rather than paraphrased into vagueness. */
export const GOOGLE_TARGETING_SPEND_USD = 50_000;
export const GOOGLE_TARGETING_HISTORY_DAYS = 90;
export const GOOGLE_LIST_MIN_MEMBERS = 100;
export const GOOGLE_LIST_GOOD_MEMBERS = 1_000;
export const GOOGLE_MEMBER_MAX_AGE_DAYS = 540;

export type EligibilityNote = {
  /** What this account can certainly do with an uploaded list. */
  can: string[];
  /** What it may not be able to do, and why. */
  conditional: string[];
  /** One line about the list itself. */
  size: string;
  /** Set when Google itself told us the account is not eligible. */
  blocked: string | null;
};

/**
 * Said once, after a successful test — not as a wall of warnings before one.
 * `uploaded` is the number of members actually sent, when we know it.
 */
export function eligibilityNote(opts: { uploaded?: number | null; lastTestMessage?: string | null } = {}): EligibilityNote {
  const f = opts.lastTestMessage ? classifyGoogleFailure(opts.lastTestMessage) : null;
  const blocked = f?.ineligible ? `${f.headline} ${f.next}` : null;
  const n = opts.uploaded ?? null;
  return {
    can: ["Observation — see how these people perform in existing campaigns.", "Exclusions — stop spending on people you already have."],
    conditional: [
      `Targeting — only on accounts with ${GOOGLE_TARGETING_HISTORY_DAYS} days of history and more than USD $${GOOGLE_TARGETING_SPEND_USD.toLocaleString("en-US")} lifetime spend. Google decides this per account; it is not something Audience+ can grant.`,
    ],
    size:
      n == null
        ? `A list needs at least ${GOOGLE_LIST_MIN_MEMBERS} members, updated within ${GOOGLE_MEMBER_MAX_AGE_DAYS} days, before it can be used at all — and matches best above about ${GOOGLE_LIST_GOOD_MEMBERS.toLocaleString("en-US")} people who have recently signed in to Google.`
        : n < GOOGLE_LIST_MIN_MEMBERS
          ? `${n.toLocaleString("en-IN")} member(s) uploaded — under Google's minimum of ${GOOGLE_LIST_MIN_MEMBERS}, so the list stays unusable in campaigns until it grows.`
          : n < GOOGLE_LIST_GOOD_MEMBERS
            ? `${n.toLocaleString("en-IN")} member(s) uploaded — past Google's minimum of ${GOOGLE_LIST_MIN_MEMBERS}, though match rates only settle down above about ${GOOGLE_LIST_GOOD_MEMBERS.toLocaleString("en-US")}.`
            : `${n.toLocaleString("en-IN")} member(s) uploaded — comfortably above the ${GOOGLE_LIST_GOOD_MEMBERS.toLocaleString("en-US")} where Customer Match starts matching well.`,
    blocked,
  };
}
