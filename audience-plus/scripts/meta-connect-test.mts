/**
 * Meta connection tests — the whole setup, with Meta itself mocked.
 *   AUDIENCE_DATA_DIR=<a copy of apdata-template> node --conditions=react-server --import tsx scripts/meta-connect-test.mts
 *
 * Covers: token type detection (system-user vs personal login vs Page), the expiry wording rule
 * ("this token doesn't expire" only when Meta actually said so), the three causes of an empty ad
 * account list with a distinct click path each, the Custom Audience terms subcodes 1870034 /
 * 1870090 surfacing the accept step and clearing once accepted, the account list the user ticks,
 * the save path going through the existing credential API, permission-missing wording that never
 * sends anyone to App Review, the pre-filled handoff, and a secret-leak assertion over every
 * response the server produces.
 *
 * `fetch` is replaced with a scripted Meta, so nothing here touches the network. Every token below
 * is fake.
 */

import fs from "node:fs";
import path from "node:path";
import { sys } from "@/server/db";
import type { ConnectInput } from "@/server/connect/readiness";

let pass = 0;
const fails: string[] = [];
function ok(cond: unknown, what: string, extra?: unknown) {
  if (cond) pass++;
  else fails.push(`${what}${extra === undefined ? "" : ` — got ${JSON.stringify(extra)}`}`);
}
const section = (s: string) => console.log(`\n── ${s} ──`);

/* ─────────────────────────── the scripted Meta (all fake) ─────────────────────────── */

const T_SYS = "EAAsysuserFAKEtoken0123456789abcdefGHIJ1111";
const T_USER = "EAAuserloginFAKEtoken0123456789abcdef2222";
const T_PAGE = "EAApagetokenFAKEvalue0123456789abcdef3333";
const T_SOON = "EAAexpiringFAKEtoken0123456789abcdefGH4444";
const T_NOSCOPE = "EAAnoscopeFAKEtoken0123456789abcdefGHI5555";
const T_UNASSIGNED = "EAAunassignedFAKEtoken0123456789abcd6666";
const T_WRONGBIZ = "EAAwrongbizFAKEtoken0123456789abcdefG7777";
const T_TOS_34 = "EAAtos34FAKEtoken0123456789abcdefGHIJK8888";
const T_TOS_90 = "EAAtos90FAKEtoken0123456789abcdefGHIJK9999";
const T_REVOKED = "EAArevokedFAKEtoken0123456789abcdefGH0000";
const T_NEVERSEEN = "EAAunknownFAKEtoken0123456789abcdefGHAAAA";

/** Every token that must never come back from the server in full. */
const SECRETS = [T_SYS, T_USER, T_PAGE, T_SOON, T_NOSCOPE, T_UNASSIGNED, T_WRONGBIZ, T_TOS_34, T_TOS_90, T_REVOKED, T_NEVERSEEN];

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

type Dbg = { type: string; app_id?: string; application?: string; is_valid?: boolean; expires_at?: number; data_access_expires_at?: number; scopes?: string[] };
type Acct = { id: string; account_id: string; name: string; account_status: number; currency: string; business?: { id: string; name: string }; tos_accepted?: Record<string, number> };
type GErr = { message: string; type?: string; code?: number; error_subcode?: number };

const ADS = "ads_management";
const BIZ = { id: "9001", name: "Voltra Motors Business" };

const acct = (n: number, over: Partial<Acct> = {}): Acct => ({
  id: `act_10000000${n}`,
  account_id: `10000000${n}`,
  name: `Voltra ${n === 1 ? "India" : "South"}`,
  account_status: 1,
  currency: "INR",
  business: BIZ,
  tos_accepted: { custom_audience_tos: 1 },
  ...over,
});

/** Flipped by the test to simulate a person accepting the terms in Ads Manager. */
const accepted = new Set<string>();

type Script = { debug?: Dbg; debugError?: GErr; me?: { id: string; name: string }; accounts?: Acct[]; accountsError?: GErr; businesses?: { id: string; name: string }[] };

const SCRIPT: Record<string, Script> = {
  [T_SYS]: {
    debug: { type: "SYSTEM_USER", app_id: "77001", application: "Voltra Marketing", is_valid: true, expires_at: 0, scopes: [ADS, "business_management"] },
    me: { id: "555", name: "Audience+ audience sync" },
    accounts: [acct(1), acct(2, { account_status: 2, currency: "INR", tos_accepted: {} })],
  },
  [T_USER]: {
    debug: { type: "USER", app_id: "77001", application: "Voltra Marketing", is_valid: true, expires_at: now() + 45 * DAY, data_access_expires_at: now() + 80 * DAY, scopes: [ADS] },
    me: { id: "556", name: "Asha Rao" },
    accounts: [acct(1)],
  },
  [T_PAGE]: { debug: { type: "PAGE", is_valid: true, expires_at: 0, scopes: ["pages_show_list"] }, me: { id: "557", name: "Voltra India Page" } },
  [T_SOON]: {
    debug: { type: "USER", app_id: "77001", is_valid: true, expires_at: now() + 7 * DAY, scopes: [ADS] },
    me: { id: "558", name: "Asha Rao" },
    accounts: [acct(1)],
  },
  // cause 1 — the token has no ads_management
  [T_NOSCOPE]: {
    debug: { type: "SYSTEM_USER", app_id: "77001", is_valid: true, expires_at: 0, scopes: ["business_management"] },
    me: { id: "559", name: "Audience+ audience sync" },
    accounts: [],
  },
  // cause 2 — right business, but the ad account was never assigned to the system user
  [T_UNASSIGNED]: {
    debug: { type: "SYSTEM_USER", app_id: "77001", is_valid: true, expires_at: 0, scopes: [ADS] },
    me: { id: "560", name: "Audience+ audience sync" },
    accounts: [],
    businesses: [BIZ],
  },
  // cause 3 — a token minted in some other business entirely
  [T_WRONGBIZ]: {
    debug: { type: "SYSTEM_USER", app_id: "77009", is_valid: true, expires_at: 0, scopes: [ADS] },
    me: { id: "561", name: "Some other sync user" },
    accounts: [],
    businesses: [],
  },
  [T_TOS_34]: {
    debug: { type: "SYSTEM_USER", app_id: "77001", is_valid: true, expires_at: 0, scopes: [ADS] },
    me: { id: "562", name: "Audience+ audience sync" },
    accounts: [acct(1, { tos_accepted: {} })],
  },
  [T_TOS_90]: {
    debug: { type: "SYSTEM_USER", app_id: "77001", is_valid: true, expires_at: 0, scopes: [ADS] },
    me: { id: "563", name: "Audience+ audience sync" },
    accounts: [acct(1, { tos_accepted: {} })],
  },
  [T_REVOKED]: { debugError: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190 } },
};

const calls: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input));
  const token = url.searchParams.get("access_token") ?? "";
  const route = url.pathname.replace(/^\/v\d+\.\d+\//, "");
  calls.push(`${route.split("?")[0]}::${token.slice(-4)}`);
  const s = SCRIPT[token];
  if (!s) return json({ error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } }, 400);

  if (route.startsWith("debug_token")) {
    if (s.debugError) return json({ error: s.debugError }, 400);
    return json({ data: s.debug });
  }
  if (route === "me") return json(s.me ?? { id: "0", name: "Unknown" });
  if (route === "me/adaccounts") {
    if (s.accountsError) return json({ error: s.accountsError }, 403);
    return json({ data: s.accounts ?? [] });
  }
  if (route === "me/businesses") return json({ data: s.businesses ?? [] });
  const ca = /^act_(\d+)\/customaudiences$/.exec(route);
  if (ca) {
    const key = `${token}:act_${ca[1]}`;
    if (accepted.has(key) || (s.accounts ?? []).some((a) => a.account_id === ca[1] && a.tos_accepted?.custom_audience_tos))
      return json({ data: [] });
    const subcode = token === T_TOS_90 ? 1870090 : 1870034;
    return json({ error: { message: "The ad account has not accepted the Custom Audience terms of service", type: "OAuthException", code: 100, error_subcode: subcode } }, 400);
  }
  return json({ error: { message: `unmocked path ${route}`, code: 2500 } }, 400);
}) as typeof fetch;

/* imported after fetch is replaced, so the module graph can't capture the real one */
const { inspectMetaToken, checkMetaCustomAudienceTerms } = await import("@/server/connect/meta/inspect");
const { expiryWords, whatsappReuse, META_ZERO_CAUSES, META_NO_APP_REVIEW, META_ROUTE_HONESTY, META_TOKEN_STEPS, metaTosUrl } = await import("@/server/connect/meta/steps");
const { buildHandoff } = await import("@/server/connect/handoff");
const { buildBoard } = await import("@/server/connect/readiness");
const { CONN_BY_KEY } = await import("@/server/connect/catalog");
const { CRED_BY_KIND } = await import("@/lib/credentials");
const { board } = await import("@/server/connect/state");

function assertNoSecrets(payload: unknown, label: string) {
  const s = JSON.stringify(payload);
  for (const t of SECRETS) if (s.includes(t)) fails.push(`${label}: echoed a token in full (…${t.slice(-4)})`);
  if (/EAA[A-Za-z0-9_-]{10,}/.test(s)) fails.push(`${label}: response contains something shaped like a Meta token`);
  pass++;
}

/* ─────────────────────────── 1. what kind of token is this? ─────────────────────────── */

section("token type, read from Meta rather than guessed");

const sys_ = await inspectMetaToken(T_SYS);
ok(sys_.ok, "system-user token: accepted", sys_.message);
ok(sys_.tokenType === "system_user", "system-user token: detected as system_user", sys_.tokenType);
ok(sys_.hasAdsManagement, "system-user token: ads_management seen");
ok(sys_.identity?.name === "Audience+ audience sync", "system-user token: says who it belongs to", sys_.identity);
ok(sys_.app?.name === "Voltra Marketing", "system-user token: names the app", sys_.app);
ok(sys_.businesses.some((b) => b.name === BIZ.name), "system-user token: names the business", sys_.businesses);
ok(sys_.masked === `••••${T_SYS.slice(-4)}`, "system-user token: only the last 4 come back", sys_.masked);
assertNoSecrets(sys_, "inspect(system user)");

const user_ = await inspectMetaToken(T_USER);
ok(user_.ok && user_.tokenType === "user", "personal login token: detected as user", user_.tokenType);
ok(/personal login token/i.test(user_.summary.join(" ")), "personal login token: said in words", user_.summary);
ok(!/this token doesn't expire/i.test([user_.message, user_.hint ?? "", ...user_.summary].join(" ")), "personal login token: never described as permanent", user_.hint);
ok(/system-user token[^.]{0,80}doesn't expire/i.test(user_.hint ?? ""), "personal login token: told what would not expire", user_.hint);
assertNoSecrets(user_, "inspect(user)");

const page_ = await inspectMetaToken(T_PAGE);
ok(!page_.ok && page_.tokenType === "page", "Page token: detected and refused", page_.tokenType);
ok(/system users/i.test(page_.hint ?? ""), "Page token: sent to the right screen", page_.hint);
assertNoSecrets(page_, "inspect(page)");

const revoked = await inspectMetaToken(T_REVOKED);
ok(!revoked.ok && /no longer valid/i.test(revoked.message), "revoked token: says so plainly", revoked.message);
ok(!!revoked.hint, "revoked token: still says what to do next");
assertNoSecrets(revoked, "inspect(revoked)");

ok(!(await inspectMetaToken("not-a-meta-token")).ok, "junk: refused before any call to Meta");
ok(/starts with EAA/i.test((await inspectMetaToken("not-a-meta-token")).hint ?? ""), "junk: says what a token looks like");
ok(/Nothing pasted/i.test((await inspectMetaToken("")).message), "empty paste: says so");

/* ─────────────────────────── 2. expiry wording ─────────────────────────── */

section("expiry — 'this token doesn't expire' only when that is true");

ok(sys_.neverExpires === true, "system-user token with no expiry: neverExpires");
ok(expiryWords(sys_) === "This token doesn't expire.", "system-user token with no expiry: says exactly that", expiryWords(sys_));
ok(sys_.expiryWarning === null, "system-user token with no expiry: no warning");

ok(user_.neverExpires === false && !!user_.expiresAt, "user token: expiry date carried", { e: user_.expiresAt, d: user_.expiresInDays });
ok(!/doesn't expire/i.test(expiryWords(user_)), "user token: never described as permanent", expiryWords(user_));
ok(/expires on/i.test(expiryWords(user_)), "user token: the date is stated", expiryWords(user_));
ok(user_.expiryWarning === null, "user token 45 days out: no warning yet");

const soon = await inspectMetaToken(T_SOON);
ok(soon.expiresInDays !== null && soon.expiresInDays <= 14, "token expiring in 7 days: counted", soon.expiresInDays);
ok(!!soon.expiryWarning && /7 days/.test(soon.expiryWarning), "token expiring in 7 days: warned", soon.expiryWarning);
ok(/system-user token/i.test(soon.expiryWarning ?? ""), "token expiring soon: names the fix", soon.expiryWarning);
assertNoSecrets(soon, "inspect(expiring)");

// A non-system token that Meta reports with no expiry must not be called permanent either.
ok(
  /not a system-user token/i.test(expiryWords({ tokenType: "user", neverExpires: true, expiresAt: null, expiresInDays: null })),
  "a user token Meta reports as never-expiring is still not called permanent",
  expiryWords({ tokenType: "user", neverExpires: true, expiresAt: null, expiresInDays: null }),
);

/* ─────────────────────────── 3. zero ad accounts: which of the three ─────────────────────────── */

section("no ad accounts — one cause, named, with its own click path");

const zero = [
  { token: T_NOSCOPE, cause: "missing_ads_management" as const, mustSay: /ads_management/ },
  { token: T_UNASSIGNED, cause: "not_assigned" as const, mustSay: /Add assets/i },
  { token: T_WRONGBIZ, cause: "wrong_business" as const, mustSay: /business picker|different business/i },
];
for (const z of zero) {
  const r = await inspectMetaToken(z.token);
  ok(!r.ok, `${z.cause}: not treated as connected`);
  ok(!r.adAccounts.length, `${z.cause}: no accounts invented`, r.adAccounts);
  ok(r.zeroCause === z.cause, `${z.cause}: identified`, r.zeroCause);
  ok(r.zeroSteps.length >= 3 && z.mustSay.test(r.zeroSteps.join(" ")), `${z.cause}: gives the click path for this one cause`, r.zeroSteps);
  ok(r.zeroSteps.join(" ") === META_ZERO_CAUSES[z.cause].steps.join(" "), `${z.cause}: exactly the steps for that cause and no others`);
  ok(!!r.hint, `${z.cause}: ends with what to do next`);
  assertNoSecrets(r, `inspect(${z.cause})`);
}
{
  const other = zero.filter((z) => z.cause !== "not_assigned").map((z) => META_ZERO_CAUSES[z.cause].steps.join(" "));
  const mine = META_ZERO_CAUSES.not_assigned.steps.join(" ");
  ok(!other.includes(mine), "the three causes do not share a click path");
}
{
  const wrong = await inspectMetaToken(T_WRONGBIZ);
  ok(wrong.rightsProblem?.handoff === true, "wrong business: offers the handoff", wrong.rightsProblem);
  ok(/admin/i.test(wrong.rightsProblem?.roleNeeded ?? ""), "wrong business: names the role needed in one line", wrong.rightsProblem?.roleNeeded);
  const unassigned = await inspectMetaToken(T_UNASSIGNED);
  ok(unassigned.rightsProblem === null, "not-assigned: no rights scare — the same admin can fix it themselves", unassigned.rightsProblem);
}
{
  // /me/businesses is only asked for when the account list came back empty.
  calls.length = 0;
  await inspectMetaToken(T_SYS);
  ok(!calls.some((c) => c.startsWith("me/businesses")), "a working token costs no extra call to /me/businesses", calls);
}

section("permission-missing wording — no App Review scare");
{
  const r = await inspectMetaToken(T_NOSCOPE);
  const all = [r.message, r.hint ?? "", ...r.zeroSteps, ...r.summary].join(" ");
  ok(!/(apply|submit|request|wait).{0,30}app review/i.test(all), "never tells anyone to apply for App Review", all.match(/[^.]*app review[^.]*/gi));
  ok(!/advanced access/i.test(all), "never sends anyone chasing Advanced Access", all);
  ok(/tick ads_management/i.test(all), "says the one thing to tick instead", r.zeroSteps);
  ok(/No App Review is needed/i.test(META_NO_APP_REVIEW), "and the card states it plainly, once", META_NO_APP_REVIEW);
}

/* ─────────────────────────── 4. the terms trap ─────────────────────────── */

section("Custom Audience terms — detected before the first sync, never accepted for you");

for (const [token, subcode] of [[T_TOS_34, 1870034], [T_TOS_90, 1870090]] as const) {
  const insp = await inspectMetaToken(token);
  ok(insp.ok, `subcode ${subcode}: the token itself is still fine`, insp.message);
  ok(insp.adAccounts[0]?.termsAccepted === false, `subcode ${subcode}: the picker already flags the account`, insp.adAccounts[0]);
  ok(/terms/i.test(insp.hint ?? ""), `subcode ${subcode}: the hint mentions the terms`, insp.hint);

  const t = await checkMetaCustomAudienceTerms(token, insp.adAccounts[0].id);
  ok(!t.accepted && t.reason === "terms", `subcode ${subcode}: detected as a terms problem`, t);
  ok(t.subcode === subcode, `subcode ${subcode}: Meta's own subcode carried through`, t.subcode);
  ok(t.tosUrl.includes(insp.adAccounts[0].accountId), `subcode ${subcode}: deep-links that account's own terms page`, t.tosUrl);
  ok(/Check again/i.test(t.hint) && /person/i.test(t.hint), `subcode ${subcode}: says a person must click it, and that we re-check`, t.hint);
  assertNoSecrets(t, `terms(${subcode})`);

  // …and now somebody accepts them in Ads Manager.
  accepted.add(`${token}:${insp.adAccounts[0].id}`);
  const after = await checkMetaCustomAudienceTerms(token, insp.adAccounts[0].id);
  ok(after.accepted && after.reason === "ok", `subcode ${subcode}: clears once accepted`, after);
  ok(!!after.hint, `subcode ${subcode}: still says what happens next`, after.hint);
  assertNoSecrets(after, `terms after acceptance(${subcode})`);
}
{
  const t = await checkMetaCustomAudienceTerms(T_SYS, "act_100000001");
  ok(t.accepted, "an account whose terms are accepted passes the live check", t);
  const none = await checkMetaCustomAudienceTerms(T_SYS, "");
  ok(!none.accepted && !!none.hint, "no account chosen: refuses politely with a next step", none);
  ok(metaTosUrl("act_100000001").endsWith("act=100000001"), "the terms URL is scoped to the ad account", metaTosUrl("act_100000001"));
}

/* ─────────────────────────── 5. the list you tick ─────────────────────────── */

section("the account picker — chosen from a list, never typed");
{
  const r = await inspectMetaToken(T_SYS);
  ok(r.adAccounts.length === 2, "every account the token can see is listed", r.adAccounts.length);
  const a = r.adAccounts[0];
  ok(a.id.startsWith("act_") && a.accountId === a.id.slice(4), "each row carries the id in the form the credential wants", a);
  ok(!!a.name && a.currency === "INR", "each row carries a name and a currency", a);
  ok(a.status === "active" && a.statusOk, "an active account is labelled active", a);
  const disabled = r.adAccounts[1];
  ok(disabled.status === "disabled" && !disabled.statusOk && !!disabled.statusNote, "a disabled account says so, and what it means", disabled);
  ok(a.termsAccepted === true && disabled.termsAccepted === false, "each row says whether the Custom Audience terms are accepted", r.adAccounts.map((x) => x.termsAccepted));
  ok(disabled.tosUrl !== a.tosUrl, "each row links its own terms page", [a.tosUrl, disabled.tosUrl]);
  ok(r.summary.some((l) => /tick the one/i.test(l)), "and the recap tells you to tick one", r.summary);
}

section("the save path — the existing credential API, nothing new");
{
  const src = fs.readFileSync(path.join(process.cwd(), "src/components/connect/meta-setup.tsx"), "utf8");
  ok(src.includes(`"/api/credentials/meta_ads"`), "the card saves through PUT /api/credentials/meta_ads");
  ok(src.includes(`"/api/ads/selection"`), "and points the brand's Meta source at it through /api/ads/selection");
  ok(src.includes(`"/api/connect/meta/inspect"`) && src.includes(`"/api/connect/meta/terms"`), "and uses the two Meta setup endpoints");
  ok(src.includes(`"/api/connect/handoff"`), "and the existing handoff generator");
  ok(/type="password"/.test(src), "the token box is a password field");
  ok(!/value=\{token\}[\s\S]{0,80}type="text"/.test(src), "the token is never rendered as readable text");
  ok(/access_token: token/.test(src) && /ad_account_id: account/.test(src), "it writes exactly the credential fields the sync reads", null);
  const def = CRED_BY_KIND.meta_ads;
  ok(def.fields.some((f) => f.key === "access_token") && def.fields.some((f) => f.key === "ad_account_id"), "and those field keys still exist in the catalogue", def.fields.map((f) => f.key));
  ok(/list/i.test(def.fields.find((f) => f.key === "ad_account_id")?.help ?? ""), "the ad account field says it is picked from a list", def.fields.find((f) => f.key === "ad_account_id")?.help);

  const routeRole = (p: string) => /min:\s*"(\w+)"/.exec(fs.readFileSync(path.join(process.cwd(), p), "utf8"))?.[1] ?? null;
  for (const p of ["src/app/api/connect/meta/inspect/route.ts", "src/app/api/connect/meta/terms/route.ts"])
    ok(routeRole(p) === "admin", `${p} is admin-only (it handles a live secret)`, routeRole(p));
  for (const p of ["src/server/connect/meta/inspect.ts", "src/server/connect/meta/graph.ts", "src/app/api/connect/meta/saved.ts"]) {
    const s = fs.readFileSync(path.join(process.cwd(), p), "utf8");
    ok(!/console\.(log|info|warn|error)\s*\(/.test(s), `${p} logs nothing`);
  }
}

/* ─────────────────────────── 6. the handoff, pre-filled ─────────────────────────── */

section("handoff — pre-filled, and never asks for a password");
{
  const h = buildHandoff({ conn: "meta_audiences", brandName: "Voltra Motors", requesterName: "Asha", adAccountId: "act_100000001" });
  ok(h.asks.some((a) => /ads_management/.test(a)), "asks for the token with ads_management", h.asks);
  ok(h.asks.some((a) => /act_100000001/.test(a)), "pre-fills the ad account we already know", h.asks);
  ok(/Manage campaigns/.test(h.body) && /system user/i.test(h.body), "carries the Business-settings click path", null);
  ok(/Custom Audience terms/i.test(h.body), "mentions the one-time terms");
  ok(/no app review/i.test(h.body), "says no app review is needed");
  ok(/don't send me any password/i.test(h.safetyLine) && h.body.includes(h.safetyLine), "carries the no-passwords line", h.safetyLine);
  ok(h.mailto.startsWith("mailto:?subject=") && h.whatsappUrl.startsWith("https://wa.me/?text="), "offers email and WhatsApp");
  assertNoSecrets(h, "handoff");
}

/* ─────────────────────────── 7. the card's own honesty ─────────────────────────── */

section("route honesty, terms wording and WhatsApp reuse");
{
  const meta = CONN_BY_KEY.meta_audiences;
  ok(/Windsor/i.test(meta.breaks) && /no custom-audience action/i.test(meta.breaks), "the Meta card says Windsor cannot do this at all", meta.breaks);
  ok(meta.routes.map((r) => r.key).sort().join(",") === "file,meta_token,oauth", "the Meta card offers no Windsor route to discover", meta.routes.map((r) => r.key));
  ok(/no custom-audience action/i.test(META_ROUTE_HONESTY), "and the setup card says it once, in the same words", META_ROUTE_HONESTY);
  const tokenRoute = meta.routes.find((r) => r.key === "meta_token")!;
  ok(/never click it for you|we never click/i.test(tokenRoute.limits), "the token route promises we never accept the terms for anyone", tokenRoute.limits);
  ok(META_TOKEN_STEPS.length >= 6 && META_TOKEN_STEPS.every((s) => !!s.title && !!s.body), "the walkthrough is complete", META_TOKEN_STEPS.length);
  ok(META_TOKEN_STEPS.some((s) => s.link?.includes("business.facebook.com/settings/system-users")), "and deep-links Business settings → System users", META_TOKEN_STEPS.map((s) => s.link));
  ok(META_TOKEN_STEPS.some((s) => s.copy === "ads_management"), "with a copy button for the value that has to be typed at Meta");
  ok(!META_TOKEN_STEPS.some((s) => /type the ad account|paste (both|the ad account id)/i.test(s.body)), "and never asks anyone to type an ad account ID", META_TOKEN_STEPS.map((s) => s.body));

  const wa = whatsappReuse({ metaConnected: true, businessName: BIZ.name, publicUrl: "http://localhost:4960" });
  ok(wa.reusable.some((r) => /system user/i.test(r)), "WhatsApp: says the system user is reusable", wa.reusable);
  ok(wa.different.some((d) => /whatsapp_business_messaging/.test(d)), "WhatsApp: names the different scope", wa.different);
  ok(wa.different.some((d) => /phone number ID/i.test(d)), "WhatsApp: names the phone number ID");
  ok(wa.different.some((d) => /24 hours/.test(d)), "WhatsApp: warns about the 24-hour dashboard token");
  ok(/localhost.*cannot|cannot reach/i.test(wa.localhost), "WhatsApp: admits the webhook can't work on localhost", wa.localhost);
  const waPublic = whatsappReuse({ metaConnected: true, publicUrl: "https://audience.voltramotors.in" });
  ok(/audience\.voltramotors\.in/.test(waPublic.localhost), "WhatsApp: names the real callback URL when there is one", waPublic.localhost);
  ok(CONN_BY_KEY.whatsapp.routes[0].limits.includes("public HTTPS"), "and the WhatsApp card says the same thing", CONN_BY_KEY.whatsapp.routes[0].limits);
}

section("the board — a Meta upload refused for the terms says what to do");
{
  const cred = (status: string, fields: string[], message: string | null = null) => ({ status, fields, lastTestedAt: new Date().toISOString(), lastTestMessage: message, updatedAt: new Date().toISOString() });
  const base = (over: Partial<ConnectInput> = {}): ConnectInput => ({ creds: {}, ads: {}, oauth: [], apps: { google: false, meta: false }, ...over });
  const metaCard = (i: ConnectInput) => buildBoard(i).cards.find((c) => c.key === "meta_audiences")!;

  const tos = metaCard(
    base({
      creds: { meta_ads: cred("ok", ["access_token", "ad_account_id"]) },
      ads: { meta: { source: "manual", adAccountId: "act_100000001" } },
      syncErrors: { meta: "Meta users upload failed: (code 100/1870034)" },
    }),
  );
  ok(tos.state === "attention", "a 1870034 sync failure puts the card in attention", tos.state);
  ok(/Check again/i.test(tos.fix ?? ""), "and points at the re-check, not at a retry that will fail the same way", tos.fix);

  const rejected = metaCard(base({ creds: { meta_ads: cred("failed", ["access_token", "ad_account_id"], "(#200) Requires ads_management") }, ads: { meta: { source: "manual" } } }));
  ok(/three real causes|different business/i.test(rejected.fix ?? ""), "a rejected token is sent back to the check that names the cause", rejected.fix);
  ok(!/app review/i.test(rejected.fix ?? ""), "and never mentions App Review", rejected.fix);

  const working = metaCard(base({ creds: { meta_ads: cred("ok", ["access_token", "ad_account_id"]) }, ads: { meta: { source: "manual", adAccountId: "act_1" } } }));
  ok(working.state === "connected" && !working.fix, "a working Meta connection needs no next step", working);
}

/* ─────────────────────────── 8. against the seeded database ─────────────────────────── */

section("the real board, on the seeded demo brand");
{
  const tenantId = (await sys<{ id: string }>("select id from tenants"))[0].id;
  const agencyId = (await sys<{ agency_id: string }>("select agency_id from tenants where id = $1", [tenantId]))[0].agency_id;
  const b = await board(tenantId, agencyId);
  const meta = b.cards.find((c) => c.key === "meta_audiences")!;
  ok(!!meta, "the Meta card is on the board");
  ok(meta.state === "connected" || !!meta.fix, "and it always says what to do next", meta);
  ok(/Windsor/i.test(meta.breaks), "route honesty survives the round trip through the board", meta.breaks);
  assertNoSecrets(b, "board");
  console.log(`   brand: ${b.brand.name} · Meta: ${meta.stateLabel} · ${meta.detail}`);
}

console.log(`\n${fails.length ? "FAILED" : "PASSED"} — ${pass} checks passed, ${fails.length} failed`);
for (const f of fails) console.log(`  ✗ ${f}`);
process.exit(fails.length ? 1 : 0);
