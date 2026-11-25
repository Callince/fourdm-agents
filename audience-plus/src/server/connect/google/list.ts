import "server-only";
import { adsSettings } from "@/server/oauth";
import { windsorAction, windsorKey } from "@/server/windsor";
import { PlatformError } from "@/server/adsync/http";
import { classifyGoogleFailure } from "./checklist";
import { formatCustomerId } from "./ids";

/**
 * Creating the Customer Match list for the marketer, instead of making them create an empty
 * audience in the Google Ads UI first.
 *
 * That step is the most confusing one in the whole setup: it asks somebody to make an empty
 * thing whose only purpose is to be filled in by software they are in the middle of connecting.
 * When a Windsor.ai key and a Google Ads account are already present we can just make it —
 * Windsor exposes `create_customer_match_list` (and `rename_customer_match_list`) on the
 * google_ads connector — and the returned `user_list_id` is an ordinary Google audience id, so
 * it works for BOTH the Windsor upload and the Data Manager upload. Nothing is created without
 * an explicit click, and the caller is told in words what will be created, and where, first.
 *
 * The Data Manager API itself has no "create audience" call — it writes members into a list that
 * already exists — which is why this goes through Windsor when Windsor is there, and falls back
 * to two clicks plus the exact settings when it isn't.
 */

/** Google's documented range, plus the sentinel that means "never expires". */
export const LIFESPAN_MIN_DAYS = 1;
export const LIFESPAN_MAX_DAYS = 540;
export const LIFESPAN_NO_EXPIRY = 10_000;

export type ListPlanVia = "windsor" | "manual";

export type ListPlan = {
  via: ListPlanVia;
  /** Exactly what will be created, in words, for the confirmation before the click. */
  willCreate: string;
  name: string;
  description: string;
  membershipLifeSpanDays: number;
  /** Which Google Ads account it lands in. */
  accountId: string | null;
  accountDisplay: string | null;
  /** Why the automatic route isn't available, when via === "manual". */
  why?: string;
  /** The two clicks for the manual route. */
  manual?: { href: string; settings: { label: string; value: string }[]; steps: string[] };
};

const clampLifespan = (d: number | undefined | null): number => {
  const n = Number(d);
  if (n === LIFESPAN_NO_EXPIRY) return LIFESPAN_NO_EXPIRY;
  if (!Number.isFinite(n)) return LIFESPAN_MAX_DAYS;
  return Math.max(LIFESPAN_MIN_DAYS, Math.min(LIFESPAN_MAX_DAYS, Math.round(n)));
};

/** A list name a human will recognise in Google Ads a year from now. */
export function listNameFor(brand: string, segment: string): string {
  return `Audience+ · ${brand} · ${segment}`.replace(/\s+/g, " ").trim().slice(0, 255);
}

export const lifespanWords = (days: number) => (days === LIFESPAN_NO_EXPIRY ? "members never expire" : `members drop out after ${days} days`);

/**
 * What creating the list would do, worked out before anything is created. Pure apart from
 * reading this brand's saved Windsor key and account selection.
 */
export async function planCustomerMatchList(
  tenantId: string,
  input: { name: string; description?: string; membershipLifeSpanDays?: number; accountId?: string | null },
): Promise<ListPlan> {
  const days = clampLifespan(input.membershipLifeSpanDays ?? LIFESPAN_MAX_DAYS);
  const name = input.name.trim().slice(0, 255);
  const description = (input.description ?? "Created by Audience+. Only members whose consent covers marketing are uploaded, as SHA-256 hashes.").slice(0, 1024);
  const [key, ads] = await Promise.all([windsorKey(tenantId), adsSettings(tenantId)]);
  const account = String(input.accountId ?? ads.google?.windsorAccount ?? ads.windsor?.google_ads?.[0] ?? "").replace(/\D/g, "") || null;
  const display = account ? formatCustomerId(account) : null;

  if (key && account)
    return {
      via: "windsor",
      willCreate: `A new, empty Customer Match list called "${name}" in Google Ads account ${display} — ${lifespanWords(days)}. Nothing is uploaded into it by this step.`,
      name,
      description,
      membershipLifeSpanDays: days,
      accountId: account,
      accountDisplay: display,
    };

  const why = !key
    ? "No Windsor.ai key is saved for this brand, and Google's Data Manager API can fill a list but cannot create one."
    : "No Google Ads account is chosen inside Windsor for this brand, so we don't know which account to create it in.";
  return {
    via: "manual",
    willCreate: `Google Ads has to create this one. It takes two clicks, and the exact settings are below.`,
    name,
    description,
    membershipLifeSpanDays: days,
    accountId: account,
    accountDisplay: display,
    why,
    manual: {
      href: `https://ads.google.com/aw/audiences/management${account ? `?__c=${account}` : ""}`,
      settings: [
        { label: "Segment type", value: "Customer list" },
        { label: "Segment name", value: name },
        { label: "Data source", value: "Upload nothing — Audience+ fills it" },
        { label: "Membership duration", value: days === LIFESPAN_NO_EXPIRY ? "Unlimited" : `${days} days` },
      ],
      steps: [
        "Open Audience manager on this account (the button below opens it on the right one).",
        "Press + → Customer list, use the settings above, save without uploading a file, then paste the page's web address back here — we read the audience ID out of it.",
      ],
    },
  };
}

export type CreatedList = { userListId: string; name: string; accountId: string; accountDisplay: string; note: string };

/** Pull the created list's id out of whatever shape Windsor answers with. */
export function pickUserListId(result: unknown): string | null {
  if (result && typeof result === "object") {
    const o = result as Record<string, unknown>;
    for (const k of ["user_list_id", "userListId", "id", "resource_name", "resourceName"]) {
      const v = o[k];
      if (v == null) continue;
      const d = String(v).match(/\d{5,16}/)?.[0];
      if (d) return d;
    }
  }
  const s = typeof result === "string" ? result : JSON.stringify(result ?? "");
  return s.match(/user_?list_?id"?\s*[:=]\s*"?(\d{5,16})/i)?.[1] ?? s.match(/userLists\/(\d{5,16})/)?.[1] ?? s.match(/\b(\d{6,16})\b/)?.[1] ?? null;
}

/**
 * Create it. Only ever called from an explicit click, and only after the plan above was shown.
 * Never touches the audience id the brand already has — the caller stores the result.
 */
export async function createCustomerMatchList(tenantId: string, plan: ListPlan): Promise<CreatedList> {
  if (plan.via !== "windsor" || !plan.accountId)
    throw new PlatformError(
      "Audience+ can't create the list for this brand automatically",
      null,
      plan.why ? `${plan.why} Follow the two steps on the card to make it in Google Ads, then paste the page's address back here.` : "Follow the two steps on the card to make it in Google Ads, then paste the page's address back here.",
    );
  const key = await windsorKey(tenantId);
  if (!key) throw new PlatformError("The Windsor.ai key disappeared between checking and creating", null, "Re-save the Windsor.ai key in Connections, then press Create again.");

  const r = await windsorAction(key, "google_ads", plan.accountId, "create_customer_match_list", {
    name: plan.name,
    description: plan.description,
    membership_life_span_days: plan.membershipLifeSpanDays,
  });
  if (!r.ok) {
    const f = classifyGoogleFailure(r.error, r.status);
    // A policy refusal here is about the ACCOUNT, not about anything the marketer typed.
    throw new PlatformError(`Google wouldn't create the list: ${f.headline}`, r.status, f.next);
  }
  const id = pickUserListId(r.result);
  if (!id)
    throw new PlatformError(
      "The list may have been created, but no audience ID came back",
      null,
      "Open Google Ads → Tools → Audience manager, find the list, and paste that page's web address here — we'll read the ID out of it.",
    );
  return {
    userListId: id,
    name: plan.name,
    accountId: plan.accountId,
    accountDisplay: plan.accountDisplay ?? formatCustomerId(plan.accountId),
    note: `Created Customer Match list "${plan.name}" (${id}) in Google Ads account ${plan.accountDisplay ?? plan.accountId}. It is empty until the first sync runs, and ${lifespanWords(plan.membershipLifeSpanDays)}.`,
  };
}

/** Rename an existing list — used when a segment is renamed, so Google doesn't drift out of date. */
export async function renameCustomerMatchList(tenantId: string, accountId: string, userListId: string, name: string) {
  const key = await windsorKey(tenantId);
  if (!key) throw new PlatformError("No Windsor.ai key is saved for this brand", null, "Rename the list in Google Ads → Tools → Audience manager instead — the audience ID doesn't change.");
  const r = await windsorAction(key, "google_ads", String(accountId).replace(/\D/g, ""), "rename_customer_match_list", { user_list_id: userListId, name: name.trim().slice(0, 255) });
  if (!r.ok) {
    const f = classifyGoogleFailure(r.error, r.status);
    throw new PlatformError(`Google wouldn't rename the list: ${f.headline}`, r.status, f.next);
  }
  return { ok: true as const, userListId, name };
}
