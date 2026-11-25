/**
 * Which way into Google Ads is cheapest for THIS brand, given what it already has.
 *
 * The board used to show four routes as four equal tiles, so the first decision anybody made
 * about Google was a research project. Every one of those routes still exists and still works
 * the same way — what changes here is the order, and the one line that says why you would pick
 * it. Nothing is hidden, nothing is persisted: this is derived from the vault state the board
 * already reads.
 *
 * The ranking, and the reason for each rung:
 *   1. Data Manager, when a service-account key is already saved — you are most of the way
 *      through the only route Google itself supports for a new integration.
 *   2. Windsor.ai, when a Windsor key is already saved — nothing to create in a developer
 *      console; reconnect Google inside Windsor, tick the account, done.
 *   3. Data Manager otherwise — Google's current route, ~15 minutes, nothing to apply for.
 *   4. The file download, always visible, always zero setup.
 *   5. Sign in with Google, last and honest: it reads the account and cannot sync audiences.
 *
 * Pure: no DB, no network. scripts/google-connect-test.mts drives every combination.
 */

import type { RouteDef, RouteKey } from "../catalog";

export type GoogleSignals = {
  /** A Windsor.ai API key is saved for this brand (any status). */
  windsorKey: boolean;
  /** …and it passed its last test. */
  windsorKeyOk?: boolean;
  /** The Google Ads account chosen inside Windsor for this brand, if any. */
  windsorAccount?: string | null;
  /** A Google service-account key is saved (the Data Manager route). */
  dmKey: boolean;
  /** …and the validate-only probe passed. */
  dmOk?: boolean;
  /** The old pasted Google Ads API credential, if any. */
  manualGoogle?: "ok" | "failed" | "untested" | null;
};

export type GoogleRecommendation = {
  lead: RouteKey;
  /** The headline for the lead route, in the brand's own situation. */
  headline: string;
  /** The single next action, in words. */
  next: string;
  /** Minutes of work left, honestly rounded. */
  minutes: number;
  /** Every route, lead first, each carrying its own one-line reason. */
  routes: RouteDef[];
};

const FILE_WHY = "Zero setup: works right now, but you repeat it by hand every time the segment changes.";
const OAUTH_WHY = "Reads account names only — Google closed Ads-API Customer Match to new integrations on 1 April 2026, so it cannot sync.";

function reason(key: RouteKey, s: GoogleSignals): string {
  switch (key) {
    case "datamanager":
      return s.dmOk
        ? "Already working: Google accepted the last validate-only check on this key."
        : s.dmKey
          ? "Half done: the key is saved — finish the checklist and press Test."
          : "Google's current route · about 15 minutes · no developer token, no app review, nothing to apply for.";
    case "windsor":
      return s.windsorAccount
        ? `About two minutes: the Windsor key and account ${s.windsorAccount} are already here — reconnect Google inside Windsor if it's an old connection, and you're done.`
        : s.windsorKey
          ? "About two minutes, no developer console: the Windsor key is already saved — reconnect Google inside Windsor, tick the account, done."
          : "One API key, but Windsor does the hashing, so consented contact details leave Audience+ instead of hashes only.";
    case "file":
      return FILE_WHY;
    case "oauth":
      return OAUTH_WHY;
    default:
      return "";
  }
}

/** The order for this brand. Ties are broken towards the route that needs no new account. */
export function rankGoogleRoutes(s: GoogleSignals): RouteKey[] {
  if (s.dmKey) return ["datamanager", "windsor", "file", "oauth"];
  if (s.windsorKey) return ["windsor", "datamanager", "file", "oauth"];
  return ["datamanager", "windsor", "file", "oauth"];
}

export function recommendGoogleRoutes(defs: RouteDef[], s: GoogleSignals): GoogleRecommendation {
  const order = rankGoogleRoutes(s);
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const routes: RouteDef[] = [];
  for (const [i, key] of order.entries()) {
    const def = byKey.get(key);
    if (!def) continue;
    byKey.delete(key);
    routes.push({ ...def, effort: reason(key, s), best: i === 0 });
  }
  // Anything the catalogue gains later still shows, just last and unchanged.
  for (const rest of byKey.values()) routes.push({ ...rest, best: false });

  const lead = routes[0]?.key ?? "datamanager";
  const dmMinutes = s.dmOk ? 1 : s.dmKey ? 5 : 15;
  const wMinutes = s.windsorAccount ? 2 : s.windsorKey ? 2 : 10;

  const headline =
    lead === "datamanager"
      ? s.dmOk
        ? "Google is already set up through the Data Manager API — pick or create the audience and switch it on."
        : s.dmKey
          ? "You are most of the way through Google's own route: the service-account key is saved."
          : "Google's own route takes about 15 minutes and needs nothing you have to apply for."
      : "Google audiences can be on in about two minutes, with no developer console.";
  const next =
    lead === "datamanager"
      ? s.dmKey
        ? "Work down the four-step checklist on this card — each step ticks itself the moment it passes."
        : "Drop the service-account JSON key on step 1; everything after it is checked for you."
      : s.windsorAccount
        ? `Reconnect Google inside Windsor.ai if that connection is older than Windsor's Data Manager migration, then create or pick the audience here.`
        : "Reconnect Google inside Windsor.ai, tick this brand's account, then create or pick the audience here.";

  return { lead, headline, next, minutes: lead === "datamanager" ? dmMinutes : wMinutes, routes };
}

/** One sentence for the connection card when Google has no route at all yet. */
export function googleLeadFix(s: GoogleSignals): string {
  const r = recommendGoogleRoutes([], s);
  return `${r.headline} ${r.next} A file download always works with no setup at all.`;
}
