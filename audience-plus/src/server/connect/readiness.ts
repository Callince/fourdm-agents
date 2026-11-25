/**
 * Turns the raw state of the vault + the brand's ad settings into the board the Connection
 * Manager shows: one card per connection in plain language, plus the single most useful next
 * step. Every "needs attention" card carries what to do about it — never just that it's broken.
 *
 * Pure: takes a snapshot, returns the board. No DB, no network (so the test can drive every
 * combination of sources).
 */

import { CRED_BY_KIND } from "@/lib/credentials";
import { CONNECTIONS, DATA_MANAGER_KINDS, WINDSOR_SCOPE_FIX, type ConnDef, type ConnKey, type RouteDef, type RouteKey } from "./catalog";
import { recommendGoogleRoutes, type GoogleSignals } from "./google/routes";

export type CredState = {
  /** 'ok' | 'failed' | 'untested' */
  status: string;
  fields: string[];
  lastTestedAt: string | null;
  lastTestMessage: string | null;
  updatedAt: string | null;
};

export type ConnectInput = {
  creds: Record<string, CredState>;
  ads: {
    google?: { source?: "oauth" | "manual" | "windsor"; connectionId?: string; customerId?: string; accountName?: string; windsorAccount?: string; windsorAck?: { by: string; at: string } };
    meta?: { source?: "oauth" | "manual"; connectionId?: string; adAccountId?: string; accountName?: string };
    windsor?: { google_ads?: string[]; facebook?: string[]; lastPull?: { at: string; rows: number; ok: boolean; message: string } };
  };
  oauth: { id: string; provider: "google" | "meta"; label: string; status: string; expiresAt: string | null; lastError: string | null }[];
  /** Whether the agency has an OAuth app configured at all (the advanced route's prerequisite). */
  apps: { google: boolean; meta: boolean };
  /** Last error from the most recent audience sync, per platform — the truest signal we have. */
  syncErrors?: { google_ads?: string | null; meta?: string | null };
};

export type CardState = "connected" | "attention" | "none";

export type Card = Pick<ConnDef, "key" | "title" | "group" | "what" | "unlocks" | "breaks" | "priority" | "docs" | "settingsHref"> & {
  state: CardState;
  stateLabel: string;
  /** What is true right now, in one sentence. */
  detail: string;
  /** Which route is in use, if any. */
  via: string | null;
  /** What to do next. Present on every card that isn't fully working. */
  fix: string | null;
  /** Required credential fields still empty (labels). */
  missing: string[];
  lastTest: { at: string | null; ok: boolean; message: string | null } | null;
  routes: RouteDef[];
  /** The one primary action for the card. */
  action: { label: string; kind: "setup" | "retest" | "link"; route?: RouteKey; href?: string };
  /** Covered by another card's route — don't let it claim the "next step" banner. */
  bannerSkip?: boolean;
};

export type Readiness = {
  done: number;
  total: number;
  headline: string;
  detail: string;
  cta: { label: string; conn: ConnKey } | null;
};

export type Board = { cards: Card[]; readiness: Readiness };

const LABEL: Record<CardState, string> = {
  connected: "Connected and working",
  attention: "Needs attention",
  none: "Not connected",
};

/** Google closed Ads-API Customer Match to new integrations on 2026-04-01. */
const GOOGLE_ADS_API_CLOSED =
  "Google closed Google Ads API Customer Match uploads to new integrations on 1 April 2026, so this route can read the account but won't sync audiences for a brand set up after that.";
const GOOGLE_ALT = "Use the Data Manager route for automatic sync (a service-account key, no developer token), Windsor.ai, or download a file and upload it yourself.";

const isScopeError = (m?: string | null) => !!m && /data\s*manager|datamanager|scope|permission/i.test(m);

/** Meta refuses Custom Audience calls with subcode 1870034 / 1870090 until the terms are accepted. */
const isMetaTermsError = (m?: string | null) => !!m && (/1870034|1870090/.test(m) || /custom audience.{0,40}(terms|tos)|terms of service|accept.{0,20}terms/i.test(m));
const META_TERMS_FIX =
  "accept the Custom Audience terms once for this ad account in Ads Manager → Audiences, then press Check again on Connections → Meta audiences — it re-asks Meta rather than waiting for the next sync to fail. It is a legal agreement, so a person has to click it.";

const fieldLabels = (kind: string, keys: string[]) =>
  keys.map((k) => CRED_BY_KIND[kind]?.fields.find((f) => f.key === k)?.label ?? k);

function missingFields(kind: string, c: CredState | undefined) {
  const def = CRED_BY_KIND[kind];
  if (!def) return []; // a kind we don't own the definition of (Data Manager) — it validates itself
  const have = new Set(c?.fields ?? []);
  return def.fields.filter((f) => !f.optional && !have.has(f.key)).map((f) => f.key);
}

function credTest(c: CredState | undefined) {
  return c ? { at: c.lastTestedAt, ok: c.status === "ok", message: c.lastTestMessage } : null;
}

const pick = (creds: Record<string, CredState>, kinds: string[]) => kinds.map((k) => creds[k]).find(Boolean);

/**
 * What this brand already has, for the Google route recommendation. Derived from the same
 * snapshot the board is already built from — nothing new is stored, and no other card moves.
 */
export function googleSignalsOf(input: ConnectInput): GoogleSignals {
  const dm = pick(input.creds, DATA_MANAGER_KINDS);
  return {
    windsorKey: !!input.creds.windsor,
    windsorKeyOk: input.creds.windsor?.status === "ok",
    windsorAccount: input.ads.google?.windsorAccount ?? input.ads.windsor?.google_ads?.[0] ?? null,
    dmKey: !!dm,
    dmOk: dm?.status === "ok",
    manualGoogle: (input.creds.google_ads?.status as GoogleSignals["manualGoogle"]) ?? null,
  };
}

/** A single-credential connection (keys, tokens): saved + tested ⇒ working. */
function keyCard(def: ConnDef, input: ConnectInput): Card {
  const states = def.kinds.map((k) => ({ kind: k, c: input.creds[k] }));
  const saved = states.filter((s) => s.c);
  const okOnes = saved.filter((s) => s.c!.status === "ok");
  const failed = saved.filter((s) => s.c!.status === "failed");
  const untested = saved.filter((s) => s.c!.status === "untested");
  const name = (k: string) => CRED_BY_KIND[k]?.name ?? def.kindNames?.[k] ?? def.title;

  let state: CardState = "none";
  let detail = `Nothing saved yet.`;
  let fix: string | null = `Set it up: ${def.routes[0].title.toLowerCase()}.`;
  let via: string | null = null;
  let missing: string[] = [];

  if (okOnes.length) {
    state = "connected";
    via = okOnes.map((s) => name(s.kind)).join(" + ");
    detail = `${via} answered our last test.`;
    fix = null;
    if (failed.length) {
      state = "attention";
      detail = `${via} works, but ${failed.map((s) => name(s.kind)).join(" and ")} failed its last test.`;
      fix = `Re-test it, or replace the key. Last message: ${failed[0].c!.lastTestMessage ?? "no detail"}.`;
    }
  } else if (failed.length) {
    state = "attention";
    via = failed.map((s) => name(s.kind)).join(", ");
    detail = `Saved, but the last test failed.`;
    fix = `${failed[0].c!.lastTestMessage ?? "The platform rejected it"} — replace it, and it is tested again the moment you save.`;
  } else if (untested.length) {
    state = "attention";
    via = untested.map((s) => name(s.kind)).join(", ");
    detail = `Saved but never tested successfully.`;
    fix = `Press Re-test — if it fails you'll get the platform's own reason.`;
  }
  for (const s of saved) {
    const m = missingFields(s.kind, s.c);
    if (m.length) {
      missing = fieldLabels(s.kind, m);
      state = state === "connected" ? "attention" : state;
      detail = `${name(s.kind)} is only half filled in.`;
      fix = `Still needs ${missing.join(", ").toLowerCase()}.`;
    }
  }
  // Anthropic is the only provider that can do Deep Research and Brand Uplift.
  if (def.key === "ai_models" && state === "connected" && input.creds.anthropic?.status !== "ok")
    detail += ` Deep Research and Brand Uplift need the Anthropic key specifically — until it's added they fall back to rule-based summaries.`;
  if (def.key === "windsor" && state === "connected") {
    const picked = (input.ads.windsor?.google_ads?.length ?? 0) + (input.ads.windsor?.facebook?.length ?? 0);
    if (!picked) {
      state = "attention";
      detail = `The key works, but no ad account is ticked for this brand, so nothing is pulled.`;
      fix = `Tick this brand's Google Ads and Meta accounts — only the ones you tick are ever read.`;
    } else {
      const lp = input.ads.windsor?.lastPull;
      detail = `Key works · ${picked} account${picked === 1 ? "" : "s"} ticked for this brand.`;
      if (lp && !lp.ok) {
        state = "attention";
        detail = `${picked} account${picked === 1 ? "" : "s"} ticked, but the last pull had errors.`;
        fix = `${lp.message} — check those accounts are still connected inside Windsor, then pull again.`;
      }
    }
  }
  return {
    key: def.key, title: def.title, group: def.group, what: def.what, unlocks: def.unlocks, breaks: def.breaks,
    priority: def.priority, docs: def.docs, settingsHref: def.settingsHref,
    state, stateLabel: LABEL[state], detail, via, fix, missing,
    lastTest: credTest(saved[0]?.c) ?? null,
    routes: def.routes,
    action: state === "connected" ? { label: "Re-test", kind: "retest" } : { label: saved.length ? "Fix this" : "Set up", kind: "setup" },
  };
}

/** Google / Meta audiences: several possible routes, only one of them actually in use. */
function audienceCard(def: ConnDef, input: ConnectInput): Card {
  const isGoogle = def.key === "google_audiences";
  const sel = isGoogle ? input.ads.google : input.ads.meta;
  const kind = isGoogle ? "google_ads" : "meta_ads";
  const cred = input.creds[kind];
  const dm = isGoogle ? pick(input.creds, DATA_MANAGER_KINDS) : undefined;
  const syncError = isGoogle ? input.syncErrors?.google_ads : input.syncErrors?.meta;
  const platform = isGoogle ? "Google Ads" : "Meta";
  const source = sel?.source ?? (cred ? "manual" : undefined);
  /**
   * Google's four routes are not equally good for a given brand: if a Windsor key is already
   * here, Google audiences are two minutes away with no developer console. Derived, never
   * stored, and the routes themselves are untouched — only their order and their one-line why.
   */
  const rec = isGoogle ? recommendGoogleRoutes(def.routes, googleSignalsOf(input)) : null;

  let state: CardState = "none";
  let via: string | null = null;
  let detail = `No route set up, so segments aren't leaving Audience+.`;
  let fix: string | null = null;
  let missing: string[] = [];
  let lastTest: Card["lastTest"] = credTest(cred);

  if (isGoogle && dm && dm.status === "ok" && source !== "windsor") {
    // The current, supported automatic route.
    state = "connected";
    via = "Google Data Manager API";
    detail = `Segments sync automatically through Google's Data Manager API. Only SHA-256 hashes leave Audience+.`;
    lastTest = credTest(dm);
    if (isScopeError(syncError) || (syncError && /data manager/i.test(syncError))) {
      state = "attention";
      detail = `Set up through the Data Manager API, but the last sync failed.`;
      fix = `${syncError} — check the service-account email still has access on the Google Ads account, then run the sync again.`;
    }
  } else if (source === "windsor" && isGoogle) {
    const g = input.ads.google!;
    const key = input.creds.windsor;
    via = `Windsor.ai · account ${g.windsorAccount ?? "not chosen"}`;
    lastTest = credTest(key);
    if (key?.status === "ok" && g.windsorAccount && g.windsorAck) {
      state = "connected";
      detail = `Uploads go through Windsor.ai to ${platform} account ${g.windsorAccount}. Google matches in minutes, sometimes up to a day.`;
      if (isScopeError(syncError)) {
        state = "attention";
        detail = `Windsor.ai is set up, but the last audience upload was refused for a missing Google permission.`;
        fix = WINDSOR_SCOPE_FIX;
      } else if (syncError) {
        state = "attention";
        detail = `Windsor.ai is set up, but the last audience upload failed.`;
        fix = `${syncError} — if it mentions Customer Match enrolment, the Google Ads account itself has to be enrolled before a list can be created.`;
      }
    } else {
      state = "attention";
      const why = !key
        ? "no Windsor.ai API key is saved"
        : key.status !== "ok"
          ? "the Windsor.ai key failed its last test"
          : !g.windsorAccount
            ? "no Google Ads account was chosen in Windsor"
            : "the data-sharing disclosure wasn't ticked";
      detail = `Set to use Windsor.ai, but ${why}.`;
      fix = !key || key.status !== "ok"
        ? `Paste a working Windsor.ai API key, then choose the account.`
        : !g.windsorAccount
          ? `Choose the brand's Google Ads account from the list Windsor returns.`
          : `Tick the disclosure — because Windsor does the hashing, consented contact details reach Windsor rather than hashes only.`;
    }
  } else if (source === "oauth") {
    const conn = input.oauth.find((o) => o.id === sel?.connectionId) ?? null;
    const account = isGoogle ? input.ads.google?.customerId : input.ads.meta?.adAccountId;
    via = conn ? `Signed in as ${conn.label}` : `Signed-in account`;
    lastTest = null;
    if (!conn) {
      state = "attention";
      detail = `Set to use a signed-in ${platform} account, but that login is gone.`;
      fix = isGoogle ? GOOGLE_ALT : `Sign in again, or switch to a system-user token, which doesn't expire.`;
    } else if (conn.status !== "ok") {
      state = "attention";
      detail = `The ${platform} login stopped working.`;
      fix = `${conn.lastError ?? "The platform rejected the login"} — ${isGoogle ? GOOGLE_ALT : "sign in again, or switch to a system-user token, which doesn't expire."}`;
    } else if (!account) {
      state = "attention";
      detail = `Signed in as ${conn.label}, but no ad account has been chosen.`;
      fix = `Choose which ${platform} account this brand uploads to.`;
    } else if (isGoogle) {
      // The login is healthy; the route still can't upload.
      state = "attention";
      detail = `Signed in as ${conn.label} and reading ${sel?.accountName ?? account} fine — but ${GOOGLE_ADS_API_CLOSED}`;
      fix = GOOGLE_ALT;
    } else {
      state = "connected";
      detail = `Signed in as ${conn.label}, uploading to ${sel?.accountName ?? account}. Only SHA-256 hashes leave Audience+.`;
      if (conn.expiresAt) detail += ` This login expires — a system-user token wouldn't.`;
      if (syncError) {
        state = "attention";
        detail = `Signed in as ${conn.label}, but the last upload failed.`;
        fix = isMetaTermsError(syncError) ? `${syncError} — ${META_TERMS_FIX}` : `${syncError} — check the signed-in person still has Manage campaigns on this ad account.`;
      }
    }
  } else if (source === "manual") {
    const m = missingFields(kind, cred);
    missing = fieldLabels(kind, m);
    via = isGoogle ? `Pasted Google Ads credentials` : `Pasted system-user token`;
    if (!cred) {
      state = "none";
      detail = `Set to use a pasted ${platform} credential, but nothing has been pasted yet.`;
      fix = isGoogle ? GOOGLE_ALT : `Follow the Business settings steps to make a system-user token.`;
    } else if (m.length) {
      state = "attention";
      detail = `Only half filled in.`;
      fix = `Still needs ${missing.join(", ").toLowerCase()}.${isGoogle ? ` ${GOOGLE_ALT}` : ""}`;
    } else if (cred.status === "ok") {
      state = "connected";
      detail = isGoogle
        ? `Google accepted the saved credentials. Only SHA-256 hashes leave Audience+. Note that ${GOOGLE_ADS_API_CLOSED}`
        : `Uploading to ${input.ads.meta?.adAccountId ?? "the pasted ad account"}. Only SHA-256 hashes leave Audience+, and a system-user token doesn't expire.`;
      if (syncError) {
        state = "attention";
        detail = `The credential tests fine, but the last upload failed.`;
        fix = !isGoogle && isMetaTermsError(syncError)
          ? `${syncError} — ${META_TERMS_FIX}`
          : isGoogle
            ? `${syncError} — ${GOOGLE_ALT}`
            : `${syncError} — check the system user still has Manage campaigns on this ad account, then re-check the token on Connections → Meta audiences.`;
      }
    } else if (cred.status === "failed") {
      state = "attention";
      detail = `${platform} rejected the saved credential.`;
      fix = isGoogle
        ? `${cred.lastTestMessage ?? "No detail from Google"} — ${GOOGLE_ALT}`
        : `${cred.lastTestMessage ?? "No detail from Meta"}. Paste the token again on Connections → Meta audiences — it asks Meta which of the three real causes this is (the token belongs to a different business, the ad account was never assigned to the system user, or the token has no ads_management) and gives you the click path for that one.`;
    } else {
      state = "attention";
      detail = `Saved but never tested successfully.`;
      fix = `Press Re-test to get ${platform}'s own answer.`;
    }
  }
  // Google: lead with the cheapest route for THIS brand rather than listing four equal options.
  if (isGoogle && rec && state === "none" && !fix) fix = `${rec.headline} ${rec.next} A file download always works with no setup at all.`;
  if (state === "none" && !fix) {
    const names = def.routes
      .filter((r) => r.key !== "oauth")
      .map((r) => (r.key === "file" ? "the file download" : r.key === "windsor" ? "Windsor.ai" : r.key === "datamanager" ? "the Data Manager API" : "a system-user token"));
    fix = `Pick a route: ${names.join(", ")} — none of them needs a developer account.`;
  }
  return {
    key: def.key, title: def.title, group: def.group, what: def.what, unlocks: def.unlocks, breaks: def.breaks,
    priority: def.priority, docs: def.docs, settingsHref: def.settingsHref,
    state, stateLabel: LABEL[state], detail, via, fix, missing, lastTest, routes: rec?.routes ?? def.routes,
    action: state === "connected" ? { label: "Re-test", kind: "retest" } : { label: state === "none" ? "Set up" : "Fix this", kind: "setup" },
  };
}

function dataManagerCard(def: ConnDef, input: ConnectInput, googleCard: Card): Card {
  const card = keyCard(def, input);
  const cred = pick(input.creds, DATA_MANAGER_KINDS);
  if (!cred) {
    card.fix = `Paste a service-account key file in the Data Manager panel — it's checked for free before anything is saved.`;
    if (googleCard.state === "connected" && googleCard.via !== "Google Data Manager API") {
      card.bannerSkip = true;
      card.detail = `Not set up — this brand already gets Google audiences another way (${googleCard.via}), so this is optional.`;
    } else {
      card.detail = `Not set up. This is Google's current route for automatic Customer Match: no developer token, no app review.`;
    }
  }
  return card;
}

export function buildBoard(input: ConnectInput): Board {
  const cards: Card[] = [];
  for (const def of CONNECTIONS) {
    if (def.key === "google_datamanager") continue;
    cards.push(def.key === "google_audiences" || def.key === "meta_audiences" ? audienceCard(def, input) : keyCard(def, input));
  }
  const google = cards.find((c) => c.key === "google_audiences")!;
  cards.push(dataManagerCard(CONNECTIONS.find((c) => c.key === "google_datamanager")!, input, google));
  cards.sort((a, b) => a.priority - b.priority);
  return { cards, readiness: readiness(cards) };
}

/** The single most useful next step, named. */
export function readiness(cards: Card[]): Readiness {
  const done = cards.filter((c) => c.state === "connected").length;
  const total = cards.length;
  const eligible = cards.filter((c) => !c.bannerSkip);
  const working = cards.filter((c) => c.state === "connected").sort((a, b) => a.priority - b.priority);
  const broken = eligible.filter((c) => c.state === "attention").sort((a, b) => a.priority - b.priority);
  const absent = eligible.filter((c) => c.state === "none").sort((a, b) => a.priority - b.priority);
  const praise = working.length ? `${working.slice(0, 2).map((c) => c.title).join(" and ")} ${working.length === 1 ? "is" : "are"} working.` : "";

  if (broken.length) {
    const c = broken[0];
    return {
      done, total,
      headline: `${c.title} needs attention${praise ? ` — ${praise.replace(/\.$/, "")}` : ""}.`,
      detail: `${c.detail} ${c.fix ?? ""}`.trim(),
      cta: { label: c.action.label, conn: c.key },
    };
  }
  if (absent.length) {
    const c = absent[0];
    // Don't offer a route that can't do the job: Google's OAuth path no longer uploads audiences.
    const routeNames = c.routes
      .filter((r) => !(c.key === "google_audiences" && r.key === "oauth"))
      .map((r) =>
        r.key === "file"
          ? "a file export"
          : r.key === "datamanager"
            ? "Google's Data Manager API"
            : r.key === "windsor"
              ? "Windsor.ai"
              : r.key === "meta_token"
                ? "a system-user token"
                : r.key === "oauth"
                  ? "full OAuth"
                  : "an API key",
      );
    return {
      done, total,
      headline: `${praise ? `${praise} ` : ""}${c.title} still needs one of: ${routeNames.join(", ")}.`,
      detail: `Without it: ${c.breaks.charAt(0).toLowerCase()}${c.breaks.slice(1)} With it: ${c.unlocks.charAt(0).toLowerCase()}${c.unlocks.slice(1)}`,
      cta: { label: "Set up", conn: c.key },
    };
  }
  return {
    done, total,
    headline: `All ${total} connections are working.`,
    detail: `Nothing needs your attention. Re-test them whenever a client changes their ad accounts or someone rotates a key.`,
    cta: null,
  };
}
