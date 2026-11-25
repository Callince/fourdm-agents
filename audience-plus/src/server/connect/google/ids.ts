/**
 * "Paste whatever Google showed you" — the end of hand-typed Google Ads IDs.
 *
 * Somebody setting up Customer Match used to have to read a 10-digit customer ID off the top
 * right of Google Ads and an audience ID out of Audience manager, and retype both. Both are
 * already in the address bar of the page they are looking at, so this reads them out of a pasted
 * URL — and, failing that, out of a pasted line, a pasted block, or a bare number.
 *
 * What it is deliberately strict about, because guessing here is worse than asking:
 *  - `ocid` is Google's *obfuscated* account reference. It is not the customer ID, and it is
 *    never silently saved as one. It is reported as a low-confidence candidate with that said
 *    out loud, and the validate-only probe settles it.
 *  - `act_1234567890` is a Meta ad account. Saying "that's Meta's, not Google's" is more useful
 *    than failing a regex.
 *  - A number that reads like a phone number is left alone.
 *
 * Pure: no DB, no network, no secrets. scripts/google-connect-test.mts drives it directly.
 *
 * KEEP THIS FILE CLIENT-SAFE. The Data Manager card imports it directly so the echo ("Customer
 * ID 123-456-7890, audience 987654321 — is that the list you meant?") appears as you paste, with
 * no round trip; the server re-parses authoritatively before anything is saved. No "server-only",
 * no node: imports, no DB.
 */

export type GoogleIdKind = "customer" | "login_customer" | "audience" | "campaign" | "ocid";
export type GoogleIdConfidence = "certain" | "likely" | "unsure";

export type GoogleIdHit = {
  kind: GoogleIdKind;
  /** Digits only, exactly as it will be stored. */
  value: string;
  /** How it is written back to the human (customer ids get their dashes back). */
  display: string;
  confidence: GoogleIdConfidence;
  /** Where it came from, in words. */
  from: string;
};

export type GoogleIdProblem = {
  code: "meta_account" | "service_account_json" | "secret_pasted" | "nothing_found" | "ambiguous";
  message: string;
  /** Every problem ends with what to do next. */
  next: string;
};

export type GoogleIdParse = {
  customerId: string | null;
  customerIdDisplay: string | null;
  loginCustomerId: string | null;
  loginCustomerIdDisplay: string | null;
  audienceId: string | null;
  campaignId: string | null;
  /** Recognised but never used as the customer id. */
  ocid: string | null;
  hits: GoogleIdHit[];
  problems: GoogleIdProblem[];
  /** What is still missing before the route can work. */
  missing: ("customer" | "audience")[];
  /** What we understood, in a sentence, for the human to confirm. */
  echo: string;
  /** True when nothing usable was found at all. */
  empty: boolean;
};

const D = (s: string) => String(s ?? "").replace(/\D/g, "");

/** 1234567890 → 123-456-7890 (Google's own spelling). Anything else is returned unchanged. */
export function formatCustomerId(id: string | null | undefined): string {
  const d = D(id ?? "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : d;
}

/** Google Ads customer ids are 10 digits. We accept 8–12 to survive a truncated paste, and say so. */
const isCustomerish = (d: string) => d.length >= 8 && d.length <= 12;
const isAudienceish = (d: string) => d.length >= 5 && d.length <= 16;

const PHONE_NEAR = /(?:phone|mobile|whatsapp|contact|call|tel|\+91|\+1\b)[^\n]{0,24}$/i;

type Cand = { kind: GoogleIdKind; value: string; confidence: GoogleIdConfidence; from: string };

const URL_KEYS: { re: RegExp; kind: GoogleIdKind; confidence: GoogleIdConfidence; from: string }[] = [
  { re: /^(?:customer_?id|cid|__c)$/i, kind: "customer", confidence: "certain", from: "the customer id in the link" },
  { re: /^(?:login_?customer_?id|manager_?id|__e)$/i, kind: "login_customer", confidence: "likely", from: "the manager account in the link" },
  { re: /^(?:user_?list_?id|audience_?id|list_?id)$/i, kind: "audience", confidence: "certain", from: "the audience id in the link" },
  { re: /^campaign_?id$/i, kind: "campaign", confidence: "certain", from: "the campaign in the link" },
  { re: /^ocid$/i, kind: "ocid", confidence: "unsure", from: "the ocid in the link" },
];

/** Query params, including the ones Google hides behind the `#` fragment on older screens. */
function paramsOf(url: URL): [string, string][] {
  const out: [string, string][] = [...url.searchParams.entries()];
  const frag = url.hash.replace(/^#/, "");
  if (frag.includes("=")) for (const [k, v] of new URLSearchParams(frag).entries()) out.push([k, v]);
  return out;
}

function fromUrl(raw: string, push: (c: Cand) => void): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const isGoogleAds = /(^|\.)ads\.google\.(com|co\.[a-z]{2}|[a-z]{2,3})$/i.test(url.hostname) || /googleadservices|adwords\.google/i.test(url.hostname);
  for (const [k, v] of paramsOf(url)) {
    const d = D(v);
    if (!d) continue;
    const def = URL_KEYS.find((x) => x.re.test(k));
    if (!def) continue;
    if (def.kind === "audience" && !isAudienceish(d)) continue;
    if ((def.kind === "customer" || def.kind === "login_customer") && !isCustomerish(d)) continue;
    push({ kind: def.kind, value: d, confidence: isGoogleAds ? def.confidence : "likely", from: def.from });
  }
  // Resource-name style paths: customers/1234567890/userLists/987654321
  for (const m of url.pathname.matchAll(/customers\/(\d{8,12})/gi)) push({ kind: "customer", value: m[1], confidence: "certain", from: "the account in the link's path" });
  for (const m of url.pathname.matchAll(/userLists?\/(\d{5,16})/gi)) push({ kind: "audience", value: m[1], confidence: "certain", from: "the audience in the link's path" });
  return true;
}

/** Labelled values written out in prose or a resource name — "audience ID: 987654321". */
const LABELLED: { re: RegExp; kind: GoogleIdKind; from: string }[] = [
  { re: /\b(?:manager|mcc|login[ _-]?customer)\b[^0-9\n]{0,24}(\d{3}-\d{3}-\d{4}|\d{8,12})/gi, kind: "login_customer", from: "the manager id you wrote" },
  { re: /\b(?:customer|account|ads)\s*(?:account\s*)?(?:id|number|#)\b[^0-9\n]{0,24}(\d{3}-\d{3}-\d{4}|\d{8,12})/gi, kind: "customer", from: "the customer id you wrote" },
  { re: /\b(?:audience|user\s*list|customer\s*list|segment)\s*(?:id|list)?\b[^0-9\n]{0,24}(\d{5,16})/gi, kind: "audience", from: "the audience id you wrote" },
  { re: /\buserLists?[\/:= ]\s*(\d{5,16})/gi, kind: "audience", from: "the userList reference you wrote" },
  { re: /\bcustomers?[\/:=]\s*(\d{8,12})/gi, kind: "customer", from: "the customers/… resource name you wrote" },
];

/**
 * @param text anything: a URL, an id, a dashed id, an `act_…` mistake, or a whole pasted block.
 * @param have what is already saved, so "what's still missing" is honest.
 */
export function parseGoogleIds(text: string, have: { customerId?: string | null; audienceId?: string | null } = {}): GoogleIdParse {
  const src = String(text ?? "");
  const cands: Cand[] = [];
  const problems: GoogleIdProblem[] = [];
  const push = (c: Cand) => {
    if (!cands.some((x) => x.kind === c.kind && x.value === c.value)) cands.push(c);
  };

  // ── things that are not Google Ads ids at all ──
  if (/"type"\s*:\s*"service_account"/.test(src) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(src))
    problems.push({
      code: "service_account_json",
      message: "That looks like the service-account key file, not an ID.",
      next: "Drop the .json file on the key box in step 1 instead — this box only wants the Google Ads link or the IDs.",
    });
  for (const m of src.matchAll(/\bact_(\d{6,})\b/g))
    problems.push({
      code: "meta_account",
      message: `act_${m[1]} is a Meta ad account, not a Google Ads account.`,
      next: "Google Ads account numbers are 10 digits, like 123-456-7890 — it's at the top right of Google Ads. Paste the Meta one on the Meta card instead.",
    });
  if (/\b(?:EAA[A-Za-z0-9_-]{25,}|sk-[a-z-]*[A-Za-z0-9]{20,}|1\/\/[A-Za-z0-9_-]{25,}|ya29\.[A-Za-z0-9._-]{20,})/.test(src))
    problems.push({
      code: "secret_pasted",
      message: "There's an access token or API key in that paste. It was not read and not stored.",
      next: "Remove it and paste only the Google Ads link or the IDs — nothing here ever needs a token.",
    });

  // ── URLs first; their spans are then removed so a campaignId can't become a customer id ──
  let rest = src;
  for (const m of src.matchAll(/\bhttps?:\/\/[^\s<>"'`)\]]+/gi)) {
    if (fromUrl(m[0], push)) rest = rest.replace(m[0], " ");
  }

  // ── labelled values in the remaining prose ──
  for (const def of LABELLED)
    for (const m of rest.matchAll(def.re)) {
      const d = D(m[1]);
      if (!d) continue;
      if (def.kind === "audience" ? !isAudienceish(d) : !isCustomerish(d)) continue;
      push({ kind: def.kind, value: d, confidence: "certain", from: def.from });
      rest = rest.replace(m[0], " ");
    }

  // ── a dashed 123-456-7890 is unambiguously a Google Ads account ──
  for (const m of rest.matchAll(/\b\d{3}-\d{3}-\d{4}\b/g)) {
    push({ kind: "customer", value: D(m[0]), confidence: "certain", from: "the dashed account number" });
    rest = rest.replace(m[0], " ");
  }

  // ── bare numbers: 10 digits is an account, anything else numeric is an audience ──
  for (const m of rest.matchAll(/(?<![\d.\-+/])(\d{5,16})(?![\d.\-/])/g)) {
    const d = m[1];
    const before = rest.slice(Math.max(0, m.index! - 40), m.index!);
    if (PHONE_NEAR.test(before)) continue; // an Indian mobile is also 10 digits
    if (d.length === 10) push({ kind: "customer", value: d, confidence: "likely", from: "ten digits on their own" });
    else if (isAudienceish(d)) push({ kind: "audience", value: d, confidence: "likely", from: "a number on its own that is the right length for an audience" });
  }

  // ── resolve: highest confidence wins per field, first one wins on a tie ──
  const rank: Record<GoogleIdConfidence, number> = { certain: 0, likely: 1, unsure: 2 };
  const best = (kind: GoogleIdKind) => cands.filter((c) => c.kind === kind).sort((a, b) => rank[a.confidence] - rank[b.confidence])[0] ?? null;

  const customerHit = best("customer");
  const loginHit = best("login_customer");
  const audienceHit = best("audience");
  const campaignHit = best("campaign");
  const ocidHit = best("ocid");

  let customerId = customerHit?.value ?? null;
  const ocid = ocidHit?.value ?? null;
  // The ocid is NOT the customer id. Offer it only when there is nothing better, and say so.
  if (!customerId && ocid && isCustomerish(ocid)) {
    customerId = ocid;
    problems.push({
      code: "ambiguous",
      message: `That link only carried an "ocid" (${formatCustomerId(ocid)}) — Google's internal reference for the account, which is usually not the customer ID.`,
      next: "Press Test: if Google doesn't recognise it, copy the 10-digit number from the top right of Google Ads instead.",
    });
  }
  // A manager id that matched nothing else is not also the operating account.
  const loginCustomerId = loginHit && loginHit.value !== customerId ? loginHit.value : null;

  const hits: GoogleIdHit[] = [];
  const add = (c: Cand | null, forced?: GoogleIdConfidence) => {
    if (!c) return;
    hits.push({
      kind: c.kind,
      value: c.value,
      display: c.kind === "customer" || c.kind === "login_customer" ? formatCustomerId(c.value) : c.value,
      confidence: forced ?? c.confidence,
      from: c.from,
    });
  };
  add(customerHit ?? (customerId && customerId === ocid ? { kind: "customer", value: ocid, confidence: "unsure", from: "the ocid in the link" } : null));
  add(loginCustomerId ? loginHit : null);
  add(audienceHit);
  add(campaignHit);
  if (ocid && customerId !== ocid) add(ocidHit);

  const audienceId = audienceHit?.value ?? null;
  const missing: ("customer" | "audience")[] = [];
  if (!(customerId ?? have.customerId)) missing.push("customer");
  if (!(audienceId ?? have.audienceId)) missing.push("audience");

  const empty = !customerId && !audienceId && !loginCustomerId;
  if (empty && !problems.length)
    problems.push({
      code: "nothing_found",
      message: "No Google Ads account number or audience ID in that.",
      next: "Open Google Ads → Tools → Audience manager, click your Customer list, and paste the whole web address from the address bar.",
    });

  return {
    customerId,
    customerIdDisplay: customerId ? formatCustomerId(customerId) : null,
    loginCustomerId,
    loginCustomerIdDisplay: loginCustomerId ? formatCustomerId(loginCustomerId) : null,
    audienceId,
    campaignId: campaignHit?.value ?? null,
    ocid,
    hits,
    problems,
    missing,
    echo: echoOf({ customerId, loginCustomerId, audienceId, empty }),
    empty,
  };
}

/** What we understood, said back in words so a mistake is obvious before anything is saved. */
function echoOf(p: { customerId: string | null; loginCustomerId: string | null; audienceId: string | null; empty: boolean }): string {
  if (p.empty) return "I couldn't find a Google Ads account number or an audience ID in that — paste the whole address bar from Google Ads, or the 10-digit ID at the top right.";
  const bits: string[] = [];
  if (p.customerId) bits.push(`Customer ID ${formatCustomerId(p.customerId)}`);
  if (p.loginCustomerId) bits.push(`through manager account ${formatCustomerId(p.loginCustomerId)}`);
  if (p.audienceId) bits.push(`audience ${p.audienceId}`);
  const list = bits.join(", ");
  if (p.customerId && p.audienceId) return `${list} — is that the list you meant?`;
  if (p.audienceId) return `${list} — is that the list you meant? I still need the 10-digit Google Ads account number.`;
  return `${list} — is that the account you meant? I still need the audience, which I can create for you or read from the Audience manager link.`;
}
