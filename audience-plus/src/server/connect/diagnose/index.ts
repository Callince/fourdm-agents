import "server-only";
import { check } from "./kit";
import { GOOGLE_CLOSED_ROUTE_ID, GOOGLE_STEPS, googleChecks } from "./google";
import { META_STEPS, metaChecks } from "./meta";
import { loadGoogle, loadMeta } from "./load";
import { NEEDS_APPROVAL } from "./dictionary";
import { diffRedirectUri } from "./redirect";
import { redirectUri } from "@/server/oauth";
import type { Check, Diagnosis, DiagnosePlatform, EasierRoute, Verdict } from "./types";

export { diffRedirectUri };
export { ERROR_DICTIONARY, dictionaryEntries } from "./dictionary";
export type { Check, Diagnosis, Verdict } from "./types";

/**
 * The check runner. It never throws: a failure anywhere becomes one more reported check.
 * Platform calls happen outside any transaction (everything from the database is read first).
 */

/** Where the panel sends people when OAuth isn't the way in. Wired by the Connection Manager. */
export const ROUTES: Record<string, EasierRoute> = {
  fileExport: {
    label: "Use the file export instead",
    href: "/connections?open=google_audiences&route=file",
    why: "It produces the same hashed list as a CSV you upload by hand in the ad platform — no console, no tokens, no approvals, and it works today.",
  },
  fileExportMeta: {
    label: "Use the file export instead",
    href: "/connections?open=meta_audiences&route=file",
    why: "It produces the same hashed list as a CSV you upload by hand in Ads Manager — no app, no token, no review, and it works today.",
  },
  dataManager: {
    label: "Switch to the Data Manager API",
    href: "/connections?open=google_audiences&route=datamanager",
    why: "Google's replacement for Customer Match uploads: a Google Cloud service account, no developer token and no allowlisting.",
  },
  windsor: {
    label: "Route Google through Windsor.ai",
    href: "/settings?tab=ads",
    why: "Windsor.ai uploads Customer Match with its own already-eligible integration, so none of this setup has to be approved for you.",
  },
};

const counts = (checks: Check[]): Verdict["counts"] => ({
  pass: checks.filter((c) => c.state === "pass").length,
  fail: checks.filter((c) => c.state === "fail").length,
  warn: checks.filter((c) => c.state === "warn").length,
  skip: checks.filter((c) => c.state === "skip").length,
});

const ESSENTIAL: Record<DiagnosePlatform, string[]> = {
  google: ["google.refresh_token", "google.scope", "google.project_access", "google.account", "google.customer_match"],
  meta: ["meta.token", "meta.permissions", "meta.ad_account", "meta.custom_audience_tos"],
};

/** A check whose fix needs someone else's approval (or Google's closed door). */
function needsApproval(c: Check) {
  if (NEEDS_APPROVAL.has(c.id)) return true;
  const blob = `${c.evidence ?? ""} ${c.detail}`;
  return [...NEEDS_APPROVAL].some((code) => blob.includes(code));
}

function verdictFor(platform: DiagnosePlatform, checks: Check[]): Verdict {
  const c = counts(checks);
  const byId = new Map(checks.map((x) => [x.id, x]));
  const firstFail = checks.find((x) => x.state === "fail") ?? null;
  const essentialsPass = ESSENTIAL[platform].every((id) => byId.get(id)?.state === "pass");

  // ── Google: the Ads API Customer Match route is closed to new integrations (1 Apr 2026) ──
  if (platform === "google") {
    const closed = byId.get(GOOGLE_CLOSED_ROUTE_ID);
    if (closed?.state === "fail") {
      const otherFails = checks.filter((x) => x.state === "fail" && x.id !== GOOGLE_CLOSED_ROUTE_ID);
      return {
        readyToSync: false,
        headline: "Google closed this route to new integrations on 1 April 2026",
        nextAction:
          "Don't spend more time in the Google console — Customer Match uploads over the Google Ads API are refused for any Cloud project that wasn't already using them. Set up the Data Manager API connection instead, or use the file export today." +
          (otherFails.length
            ? ` (Your OAuth setup also has ${otherFails.length} thing${otherFails.length > 1 ? "s" : ""} to fix — worth doing, because the sign-in itself is reused — but fixing them won't reopen the upload.)`
            : " Everything else in your Google sign-in checks out, so nothing here is your mistake."),
        blocked: true,
        blockedBy: GOOGLE_CLOSED_ROUTE_ID,
        easierRoute: ROUTES.dataManager,
        counts: c,
      };
    }
  }

  if (!firstFail && essentialsPass) {
    return {
      readyToSync: true,
      headline: platform === "google" ? "Google Ads is ready to sync" : "Meta is ready to sync",
      nextAction: c.warn ? `Nothing is blocking a sync. ${c.warn} item${c.warn > 1 ? "s" : ""} below are worth a look, but you can create a destination and run it now.` : "Nothing is blocking a sync — create a destination for a segment and run it.",
      blocked: false,
      blockedBy: null,
      easierRoute: null,
      counts: c,
    };
  }

  if (!firstFail) {
    const pendingEssential = ESSENTIAL[platform].find((id) => byId.get(id) && byId.get(id)!.state !== "pass");
    const p = pendingEssential ? byId.get(pendingEssential)! : null;
    return {
      readyToSync: false,
      headline: "Almost there — one thing is still unconfirmed",
      nextAction: p ? p.fix[0] ?? `Check "${p.title}" below.` : "Re-run the checks once the remaining items are confirmed.",
      blocked: false,
      blockedBy: p?.id ?? null,
      easierRoute: null,
      counts: c,
    };
  }

  const approval = checks.find((x) => x.state === "fail" && needsApproval(x)) ?? null;
  if (approval) {
    return {
      readyToSync: false,
      headline: approval.title,
      nextAction: `${approval.fix[0] ?? approval.detail} This one waits on somebody else, so don't hold the campaign for it.`,
      blocked: true,
      blockedBy: approval.id,
      easierRoute: platform === "google" ? ROUTES.windsor : ROUTES.fileExportMeta,
      counts: c,
    };
  }

  // A missing ads_management usually means waiting on whoever administers the client's Business
  // Manager, so offer the file export alongside the fix rather than only after it.
  const offerExport = firstFail.id === "meta.permissions" || firstFail.id === "meta.token";
  return {
    readyToSync: false,
    headline: firstFail.title,
    nextAction: firstFail.fix[0] ?? firstFail.detail,
    blocked: false,
    blockedBy: firstFail.id,
    easierRoute: offerExport ? ROUTES.fileExportMeta : null,
    counts: c,
  };
}

export type DiagnoseInput = { tenantId: string; agencyId: string | null; origin: string };

export async function diagnose(platform: DiagnosePlatform, input: DiagnoseInput): Promise<Diagnosis> {
  const generatedAt = new Date().toISOString();
  const redirect = redirectUri(input.origin, platform);
  const steps = platform === "google" ? GOOGLE_STEPS : META_STEPS;

  if (!input.agencyId) {
    const checks = steps.map((s, i) =>
      check(s.id, s.title, "skip", "Not set up yet — this brand isn't attached to an agency, so there's no OAuth app to check.", {
        fix: i === 0 ? ["Ask an Audience+ admin to attach this brand to an agency, then re-run these checks."] : ["Attach this brand to an agency first (see the first item)."],
      }),
    );
    return { platform, generatedAt, redirectUri: redirect, checks, verdict: verdictFor(platform, checks) };
  }

  let checks: Check[];
  try {
    checks =
      platform === "google"
        ? await googleChecks(await loadGoogle(input.tenantId, input.agencyId, input.origin))
        : await metaChecks(await loadMeta(input.tenantId, input.agencyId, input.origin));
  } catch {
    // Diagnostics must never be the thing that breaks: report it as a check and keep the list.
    checks = steps.map((s, i) =>
      check(s.id, s.title, i === 0 ? "warn" : "skip", i === 0 ? "The checks couldn't be run against your saved settings this time. Nothing was changed." : "Not checked — the run stopped before this step.", {
        fix: ["Press Re-run checks.", "If it keeps failing, the saved OAuth app or sign-in may be unreadable — re-save it in Settings → Ad accounts."],
      }),
    );
  }
  return { platform, generatedAt, redirectUri: redirect, checks, verdict: verdictFor(platform, checks) };
}
