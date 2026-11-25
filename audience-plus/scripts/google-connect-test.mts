/**
 * The Google connector, from a first-time user's point of view.
 *
 *   AUDIENCE_DATA_DIR=<a copy of apdata-template> node --conditions=react-server --import tsx scripts/google-connect-test.mts
 *
 * Covers: reading IDs out of whatever somebody pastes (URLs, dashed ids, bare ids, an act_ Meta
 * mistake, a token in the wrong box, a multi-value block), the route recommendation for every
 * combination of what a brand already has, creating the Customer Match list (happy path, the
 * not-enrolled policy refusal, and the no-Windsor fallback), the four-step checklist derived
 * from each real failure signature, the eligibility copy, and that nothing anywhere leaks a
 * secret.
 */

import crypto from "node:crypto";
import { sys, tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { parseGoogleIds, formatCustomerId } from "@/server/connect/google/ids";
import { rankGoogleRoutes, recommendGoogleRoutes, type GoogleSignals } from "@/server/connect/google/routes";
import {
  classifyGoogleFailure,
  eligibilityNote,
  googleChecklist,
  cloudLibraryUrl,
  adsAccessUrl,
  GOOGLE_LIST_MIN_MEMBERS,
  GOOGLE_TARGETING_SPEND_USD,
  type GoogleFailureCode,
  type GoogleStepKey,
} from "@/server/connect/google/checklist";
import { createCustomerMatchList, planCustomerMatchList, pickUserListId, listNameFor, LIFESPAN_NO_EXPIRY } from "@/server/connect/google/list";
import { buildBoard, googleSignalsOf, type ConnectInput } from "@/server/connect/readiness";
import { CONN_BY_KEY } from "@/server/connect/catalog";
import { dmStatus, saveDmConfig, saveDmKey } from "@/server/adsync/google-dm";
import { redactUrl } from "@/server/adsync/http";

let pass = 0;
const fails: string[] = [];
function ok(cond: unknown, what: string, extra?: unknown) {
  if (cond) pass++;
  else fails.push(`${what}${extra === undefined ? "" : ` — got ${JSON.stringify(extra)}`}`);
}
const section = (s: string) => console.log(`\n── ${s} ──`);

/* ───────────────────── fixtures (nothing real) ───────────────────── */

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA_EMAIL = "audience-plus-sync@voltra-ads-471203.iam.gserviceaccount.com";
const KEY_JSON = JSON.stringify({
  type: "service_account",
  project_id: "voltra-ads-471203",
  private_key_id: "kid-777",
  private_key: PRIVATE_PEM,
  client_email: SA_EMAIL,
  token_uri: "https://oauth2.googleapis.com/token",
});
const META_TOKEN = "EAAG7ZBq1x2yZBAKfakefakefakeTOKEN0123456789abcdefGHIJKLmnop9911";
const WINDSOR_KEY = "wndsr9fakekeyvalue0123456789abcd";
const SECRETS = [PRIVATE_PEM, "BEGIN PRIVATE KEY", META_TOKEN, WINDSOR_KEY];

function assertNoSecrets(value: unknown, where: string) {
  const blob = JSON.stringify(value ?? "");
  for (const s of SECRETS) ok(!blob.includes(s.slice(0, 24)), `${where} leaks no secret`, where);
}

/* ───────────────────── 1. reading IDs out of anything ───────────────────── */

section("1. Paste anything: 14 shapes, none of them retyped by hand");

type Case = {
  label: string;
  text: string;
  customer?: string | null;
  audience?: string | null;
  login?: string | null;
  problem?: string;
  echo?: RegExp;
};

const CASES: Case[] = [
  {
    label: "the whole Audience manager URL Google shows today",
    text: "https://ads.google.com/aw/audiences/management?ocid=7788991122&__c=1234567890&campaignId=2233445566",
    customer: "1234567890",
    audience: null,
    echo: /Customer ID 123-456-7890/,
  },
  {
    label: "…the same URL with the userListId on it",
    text: "https://ads.google.com/aw/audiences/management/customerlist?ocid=7788991122&__c=1234567890&userListId=987654321",
    customer: "1234567890",
    audience: "987654321",
    echo: /Customer ID 123-456-7890, audience 987654321 — is that the list you meant\?/,
  },
  { label: "a URL using customer_id=", text: "https://ads.google.com/aw/overview?customer_id=1234567890", customer: "1234567890" },
  { label: "a URL carrying a manager as __e", text: "https://ads.google.com/aw/audiences?__c=1234567890&__e=9876543210", customer: "1234567890", login: "9876543210" },
  { label: "a bare 10-digit id", text: "1234567890", customer: "1234567890" },
  { label: "a dashed id", text: "123-456-7890", customer: "1234567890" },
  { label: "a resource name", text: "customers/1234567890/userLists/987654321", customer: "1234567890", audience: "987654321" },
  {
    label: "a multi-value paste from an email",
    text: "Hi — the account is 123-456-7890, we reach it through MCC 987-654-3210, and the customer list you want is audience id 5566778899. Thanks!",
    customer: "1234567890",
    login: "9876543210",
    audience: "5566778899",
  },
  { label: "an act_ Meta account in the Google box", text: "act_1234567890", problem: "meta_account" },
  { label: "a Meta access token in the Google box", text: `token: ${META_TOKEN}`, problem: "secret_pasted" },
  { label: "a service-account key file in the ID box", text: KEY_JSON, problem: "service_account_json" },
  { label: "a link with only an ocid", text: "https://ads.google.com/aw/audiences/management?ocid=7788991122", customer: "7788991122", problem: "ambiguous" },
  { label: "an Indian mobile number", text: "call me on +91 98765 43210", customer: null, problem: "nothing_found" },
  { label: "nothing usable at all", text: "the thing you asked for", customer: null, problem: "nothing_found" },
];

for (const c of CASES) {
  const p = parseGoogleIds(c.text);
  if (c.customer !== undefined) ok(p.customerId === c.customer, `${c.label}: customer id`, { got: p.customerId, want: c.customer });
  if (c.audience !== undefined) ok(p.audienceId === c.audience, `${c.label}: audience id`, { got: p.audienceId, want: c.audience });
  if (c.login !== undefined) ok(p.loginCustomerId === c.login, `${c.label}: manager id`, { got: p.loginCustomerId, want: c.login });
  if (c.problem) ok(p.problems.some((x) => x.code === c.problem), `${c.label}: flags ${c.problem}`, p.problems.map((x) => x.code));
  if (c.echo) ok(c.echo.test(p.echo), `${c.label}: echoes what it understood in words`, p.echo);
  ok(p.problems.every((x) => x.next.length > 12), `${c.label}: every problem ends with what to do next`);
  assertNoSecrets(p, `parse of ${c.label}`);
}
ok(CASES.length >= 12, `${CASES.length} paste shapes covered`, CASES.length);

// The campaign id in a URL must never be mistaken for an account or an audience.
{
  const p = parseGoogleIds("https://ads.google.com/aw/audiences/management?ocid=7788991122&__c=1234567890&campaignId=2233445566");
  ok(p.campaignId === "2233445566" && p.audienceId === null, "a campaignId is recognised and never used as the audience", { c: p.campaignId, a: p.audienceId });
}
// The Meta mistake is named as Meta's, not just refused.
{
  const p = parseGoogleIds("act_1234567890");
  const m = p.problems.find((x) => x.code === "meta_account")!;
  ok(/Meta ad account/.test(m.message) && /Google Ads account numbers are 10 digits/.test(m.next), "the act_ mistake is explained as Meta's, with the Google shape to look for", m);
}
// A pasted token is refused without ever echoing it back.
{
  const p = parseGoogleIds(`here you go: ${META_TOKEN}`);
  ok(!JSON.stringify(p).includes(META_TOKEN.slice(0, 20)), "a pasted token is never echoed back");
}
ok(formatCustomerId("1234567890") === "123-456-7890" && formatCustomerId("123-456-7890") === "123-456-7890", "ids are shown back in Google's own dashed spelling");

// The ocid is never quietly promoted to a customer id without saying so.
{
  const p = parseGoogleIds("https://ads.google.com/aw/audiences/management?ocid=7788991122");
  const amb = p.problems.find((x) => x.code === "ambiguous")!;
  ok(/ocid/.test(amb.message) && /usually not the customer ID/.test(amb.message), "an ocid-only link is offered, but called what it is", amb.message);
  ok(p.hits.some((h) => h.confidence === "unsure"), "…and marked unsure rather than certain");
}

/* ───────────────────── 2. the route recommendation ───────────────────── */

section("2. Route recommendation for every combination of what a brand already has");

const COMBOS: { s: GoogleSignals; lead: string; label: string }[] = [];
for (const windsorKey of [false, true])
  for (const dmKey of [false, true])
    for (const manualGoogle of [null, "ok" as const])
      COMBOS.push({
        s: { windsorKey, dmKey, manualGoogle, windsorAccount: windsorKey ? "1234567890" : null },
        lead: dmKey ? "datamanager" : windsorKey ? "windsor" : "datamanager",
        label: `windsor=${windsorKey} dm=${dmKey} manual=${manualGoogle ?? "none"}`,
      });

for (const c of COMBOS) {
  const r = recommendGoogleRoutes(CONN_BY_KEY.google_audiences.routes, c.s);
  ok(r.lead === c.lead, `${c.label}: leads with ${c.lead}`, r.lead);
  ok(r.routes[0].best === true && r.routes.filter((x) => x.best).length === 1, `${c.label}: exactly one recommended route, and it is first`);
  ok(r.routes.length === CONN_BY_KEY.google_audiences.routes.length, `${c.label}: every route is still offered, just reordered`, r.routes.length);
  ok(r.routes.some((x) => x.key === "file"), `${c.label}: the zero-setup file route is always there`);
  ok(r.routes.every((x) => x.effort.length > 20), `${c.label}: every route carries one honest line on why you'd choose it`);
  ok(r.headline.length > 20 && r.next.length > 20, `${c.label}: the lead route says what it is and what to do`);
  ok(r.minutes > 0 && r.minutes <= 15, `${c.label}: an honest minutes estimate`, r.minutes);
}
{
  const withWindsor = recommendGoogleRoutes(CONN_BY_KEY.google_audiences.routes, { windsorKey: true, dmKey: false });
  ok(/two minutes/.test(withWindsor.routes[0].effort) && /no developer console/.test(withWindsor.routes[0].effort), "with a Windsor key: about two minutes, no developer console", withWindsor.routes[0].effort);
  ok(/reconnect google inside windsor/i.test(withWindsor.next), "…and the next action is the reconnect inside Windsor", withWindsor.next);
  const oauth = withWindsor.routes.find((x) => x.key === "oauth")!;
  ok(/cannot sync|will not|won't/i.test(oauth.effort), "sign-in-with-Google stays available but says plainly it cannot sync", oauth.effort);
}
{
  const bare = recommendGoogleRoutes(CONN_BY_KEY.google_audiences.routes, { windsorKey: false, dmKey: false });
  ok(bare.routes[0].key === "datamanager", "with nothing saved: Data Manager leads");
  ok(rankGoogleRoutes({ windsorKey: true, dmKey: true })[0] === "datamanager", "a saved service-account key beats a Windsor key — you're already most of the way there");
}

/* ───────────────────── 3. the four-step checklist ───────────────────── */

section("3. Four steps, each derived from a real failure signature");

const SIGNATURES: { label: string; text: string; status?: number; code: GoogleFailureCode; step: GoogleStepKey; ineligible?: boolean }[] = [
  { label: "API not enabled", text: 'Data Manager API has not been used in project 471203 before or it is disabled. SERVICE_DISABLED', status: 403, code: "api_disabled", step: "api" },
  { label: "service account not a user on the account", text: "The caller does not have permission", status: 403, code: "no_access", step: "access" },
  { label: "bad audience id", text: "productDestinationId 987654321 not found", status: 404, code: "audience_missing", step: "audience" },
  { label: "terms not accepted", text: "Customer Match terms of service have not been accepted", status: 400, code: "terms", step: "access" },
  { label: "account not enrolled in Customer Match", text: "This account is not eligible for Customer Match under Google's policy", status: 403, code: "not_enrolled", step: "access", ineligible: true },
  { label: "dead key", text: "invalid_grant", status: 401, code: "auth", step: "key" },
  { label: "wrong clock", text: "Invalid JWT: Token must be a short-lived token, iat is too far in the past (clock)", status: 400, code: "clock", step: "key" },
  { label: "rate limited", text: "RESOURCE_EXHAUSTED: quota exceeded", status: 429, code: "rate_limit", step: "api" },
  { label: "Google down", text: "INTERNAL error, try again later", status: 503, code: "google_down", step: "api" },
  { label: "no network", text: "Couldn't reach datamanager.googleapis.com (timed out after 60s)", code: "network", step: "api" },
  { label: "unreadable key", text: "That isn't valid JSON", code: "key_invalid", step: "key" },
];

for (const s of SIGNATURES) {
  const f = classifyGoogleFailure(s.text, s.status);
  ok(f.code === s.code, `${s.label}: classified as ${s.code}`, f.code);
  ok(f.step === s.step, `${s.label}: blames step "${s.step}"`, f.step);
  ok(f.headline.length > 15 && f.next.length > 15, `${s.label}: a translated headline and one next action`, f);
  ok(!/^[A-Z_]+$/.test(f.headline) && !/\b(4\d\d|5\d\d)\b/.test(f.headline), `${s.label}: no raw Google code surfaced untranslated`, f.headline);
  if (s.ineligible) ok(f.ineligible === true, `${s.label}: recognised as an account-eligibility problem`);

  // The checklist ticks everything BEFORE the failing step, and claims nothing after it.
  const list = googleChecklist({
    keySaved: true,
    projectId: "voltra-ads-471203",
    clientEmail: SA_EMAIL,
    operatingAccountId: "1234567890",
    audienceId: "987654321",
    lastTest: { ok: false, message: `${f.headline} ${f.next}` },
  });
  const order: GoogleStepKey[] = ["key", "api", "access", "audience"];
  const idx = order.indexOf(s.step);
  ok(list.filter((x) => order.indexOf(x.key) < idx).every((x) => x.state === "done"), `${s.label}: the steps before it are ticked, because Google got past them`, list.map((x) => `${x.key}:${x.state}`));
  ok(list.find((x) => x.key === s.step)!.state === "blocked", `${s.label}: the failing step is the one flagged`);
  ok(list.filter((x) => order.indexOf(x.key) > idx).every((x) => x.state === "unknown"), `${s.label}: nothing after it is claimed either way`);
  ok(list.filter((x) => !x.done).every((x) => x.action !== null), `${s.label}: every unfinished step offers exactly one action`);
}

{
  // Fresh brand: nothing saved.
  const list = googleChecklist({ keySaved: false, projectId: null, clientEmail: null, operatingAccountId: null, audienceId: null, lastTest: null });
  ok(list.length === 4 && list.every((x) => !x.done), "a brand with nothing saved has four open steps");
  ok(list[0].action?.inApp === "key", "the only thing to do first is the key");
  ok(list[3].action?.inApp === "create", "…and step 4 offers to create the list rather than asking for an ID");
}
{
  // Everything passed.
  const list = googleChecklist({
    keySaved: true,
    projectId: "voltra-ads-471203",
    clientEmail: SA_EMAIL,
    operatingAccountId: "1234567890",
    audienceId: "987654321",
    lastTest: { ok: true, message: "Connected." },
  });
  ok(list.every((x) => x.done && x.action === null), "one passing probe ticks all four steps at once", list.map((x) => `${x.key}:${x.state}`));
}
{
  // Deep links carry the ids Google's URLs support.
  ok(cloudLibraryUrl("voltra-ads-471203") === "https://console.cloud.google.com/apis/library/datamanager.googleapis.com?project=voltra-ads-471203", "the Cloud link opens the right project");
  ok(adsAccessUrl("123-456-7890").endsWith("?__c=1234567890"), "the Google Ads link opens the right account", adsAccessUrl("123-456-7890"));
  const list = googleChecklist({ keySaved: true, projectId: "voltra-ads-471203", clientEmail: SA_EMAIL, operatingAccountId: "1234567890", audienceId: null, lastTest: { ok: false, message: "The caller does not have permission" } });
  ok(list.find((x) => x.key === "access")!.action?.copy?.value === SA_EMAIL, "the access step hands over the exact value to paste into Google");
}

/* ───────────────────── 4. the eligibility truth ───────────────────── */

section("4. What you can actually do with the list, said once");

{
  const e = eligibilityNote({ uploaded: 4200 });
  ok(e.can.some((x) => /Observation/.test(x)) && e.can.some((x) => /Exclusion/.test(x)), "Observation and Exclusions are stated as available to every compliant advertiser", e.can);
  ok(e.conditional.some((x) => x.includes(`$${GOOGLE_TARGETING_SPEND_USD.toLocaleString("en-US")}`) && /90 days/.test(x)), "Targeting names both thresholds: 90 days of history and USD $50,000 lifetime spend", e.conditional);
  ok(/1,000/.test(e.size), "the size note names the ~1,000 where matching settles down", e.size);
  ok(e.blocked === null, "nothing is claimed blocked when Google never said so");
  const small = eligibilityNote({ uploaded: 40 });
  ok(small.size.includes(String(GOOGLE_LIST_MIN_MEMBERS)) && /unusable/.test(small.size), "a list under 100 members is called unusable, not 'almost there'", small.size);
  const blocked = eligibilityNote({ uploaded: 900, lastTestMessage: "This account is not eligible for Customer Match under Google's policy" });
  ok(!!blocked.blocked && /isn't allowed to use Customer Match/.test(blocked.blocked), "a real Google ineligibility is repeated plainly rather than guessed at", blocked.blocked);
}

/* ───────────────────── 5. creating the Customer Match list ───────────────────── */

section("5. Creating the list: happy path, policy refusal, and the no-Windsor fallback");

const t = (await sys<{ id: string }>(`select id from tenants limit 1`))[0].id;
const agencyId = (await sys<{ agency_id: string }>(`select agency_id from tenants where id = $1`, [t]))[0].agency_id;

const setWindsorAccount = (account: string | null) =>
  tx([t], (q) =>
    q.q(
      `update tenants set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{ads}',
         coalesce(settings->'ads','{}'::jsonb) || jsonb_build_object('google', coalesce(settings->'ads'->'google','{}'::jsonb) || $2::jsonb,
           'windsor', coalesce(settings->'ads'->'windsor','{}'::jsonb) || $3::jsonb))
        where id = $1`,
      [t, JSON.stringify({ windsorAccount: account }), JSON.stringify({ google_ads: account ? [account] : [] })],
    ),
  );

await tx([t], (q) => putCredential(q, t, "windsor", { api_key: WINDSOR_KEY }, { fields: ["api_key"] }));
await setWindsorAccount("1234567890");

type Plan = { status?: number; json?: unknown };
let windsorPlan: Plan = { json: { result: { user_list_id: "5544332211", resource_name: "customers/1234567890/userLists/5544332211" } } };
const wireLog: { url: string; body: string }[] = [];
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = String(input);
  const body = typeof init.body === "string" ? init.body : "";
  wireLog.push({ url, body });
  if (url.startsWith("https://connectors.windsor.ai/google_ads/actions")) return new Response(JSON.stringify(windsorPlan.json ?? {}), { status: windsorPlan.status ?? 200, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ error: { message: `unmocked ${url}` } }), { status: 404, headers: { "content-type": "application/json" } });
}) as typeof fetch;

ok(pickUserListId({ user_list_id: 5544332211 }) === "5544332211", "the new list's id is read out of Windsor's answer");
ok(pickUserListId("created userLists/987654321 ok") === "987654321", "…including when it comes back as a resource name");
ok(listNameFor("Voltra Motors", "High-intent enquirers").startsWith("Audience+ · Voltra Motors · "), "the list is named after the brand and the segment");

{
  const plan = await planCustomerMatchList(t, { name: listNameFor("Voltra Motors", "High-intent enquirers"), membershipLifeSpanDays: 540 });
  ok(plan.via === "windsor", "with a Windsor key and an account, we can create it", plan.via);
  ok(/will (?:be )?create|A new, empty Customer Match list/.test(plan.willCreate) && plan.willCreate.includes("123-456-7890"), "the plan says plainly what will be created and in which account", plan.willCreate);
  ok(/Nothing is uploaded/.test(plan.willCreate), "…and that creating it uploads nothing");
  const created = await createCustomerMatchList(t, plan);
  ok(created.userListId === "5544332211", "happy path: the list is created and its id returned", created.userListId);
  ok(created.note.includes("5544332211") && created.note.includes("123-456-7890"), "the confirmation names the list and the account", created.note);
  const sent = JSON.parse(wireLog.at(-1)!.body) as { action: string; account: string; params: Record<string, unknown> };
  ok(sent.action === "create_customer_match_list" && sent.account === "1234567890", "it calls Windsor's create_customer_match_list on that account", sent.action);
  ok(sent.params.membership_life_span_days === 540, "the membership duration is sent as Google's documented 1–540", sent.params.membership_life_span_days);
  assertNoSecrets(created, "created list");
}
{
  const plan = await planCustomerMatchList(t, { name: "Audience+ · never expires", membershipLifeSpanDays: LIFESPAN_NO_EXPIRY });
  ok(plan.membershipLifeSpanDays === LIFESPAN_NO_EXPIRY && /never expire/.test(plan.willCreate), "the 10000 sentinel is passed through as 'no expiry', not clamped to 540", plan.willCreate);
  const tooLong = await planCustomerMatchList(t, { name: "x", membershipLifeSpanDays: 9000 });
  ok(tooLong.membershipLifeSpanDays === 540, "an out-of-range duration is clamped to Google's maximum rather than rejected", tooLong.membershipLifeSpanDays);
}
{
  windsorPlan = { status: 403, json: { error: "Customer Match is not enabled for this account (policy: account not eligible)" } };
  const plan = await planCustomerMatchList(t, { name: "Audience+ · policy test" });
  let msg = "";
  let hint = "";
  try {
    await createCustomerMatchList(t, plan);
  } catch (e) {
    msg = (e as Error).message;
    hint = (e as { hint?: string }).hint ?? "";
  }
  ok(/isn't allowed to use Customer Match/.test(msg), "a not-enrolled account is explained as a policy decision about the account", msg);
  ok(/Audience manager|file download/.test(hint), "…with something to do about it", hint);
  ok(!/403/.test(msg), "the HTTP status is not surfaced raw", msg);
}
{
  windsorPlan = { json: { result: {} } };
  const plan = await planCustomerMatchList(t, { name: "Audience+ · no id back" });
  let hint = "";
  try {
    await createCustomerMatchList(t, plan);
  } catch (e) {
    hint = (e as { hint?: string }).hint ?? "";
  }
  ok(/Audience manager/.test(hint), "if Windsor returns no id, we say where to look rather than pretending it worked", hint);
}
{
  // No account chosen inside Windsor → the two-click fallback, with the exact settings.
  await setWindsorAccount(null);
  const plan = await planCustomerMatchList(t, { name: "Audience+ · manual" });
  ok(plan.via === "manual", "with no Google account chosen in Windsor, we fall back rather than guess an account", plan.via);
  ok((plan.manual?.steps.length ?? 0) === 2, "the fallback is two clicks", plan.manual?.steps.length);
  ok(plan.manual?.settings.some((s) => s.value === "Customer list") && plan.manual.settings.some((s) => /540 days|Unlimited/.test(s.value)), "…with the exact settings to choose", plan.manual?.settings);
  ok(!!plan.manual?.href.startsWith("https://ads.google.com/aw/audiences/management"), "…and a deep link straight to Audience manager", plan.manual?.href);
  ok(!!plan.why, "…and says why the automatic route isn't available", plan.why);
  let hint = "";
  try {
    await createCustomerMatchList(t, plan);
  } catch (e) {
    hint = (e as { hint?: string }).hint ?? "";
  }
  ok(/two steps/.test(hint), "trying to create it anyway refuses with the manual path, never a half-made list", hint);
  await setWindsorAccount("1234567890");
}

/* ───────────────────── 6. the card's own state, end to end ───────────────────── */

section("6. The card's state for a real brand");

await saveDmKey(t, KEY_JSON);
await saveDmConfig(t, { operatingAccountId: "123-456-7890", audienceId: "987654321", termsAccepted: true }, "bharath@fourdm.com");
{
  const st = await dmStatus(t);
  ok(st.checklist.length === 4, "the card carries the four-step checklist", st.checklist.length);
  ok(st.checklist[0].state === "done", "the saved key ticks step 1 with no probe at all");
  ok(st.checklist[1].state === "unknown" && st.checklist[1].action?.inApp === "test", "step 2 is honest that it isn't known yet, and offers the probe");
  ok(st.route.lead === "datamanager", "with a key saved, the card leads with finishing the Data Manager route", st.route.lead);
  ok(st.operatingAccountDisplay === "123-456-7890", "the account is shown back in Google's spelling", st.operatingAccountDisplay);
  ok(st.links.cloudLibrary.includes("project=voltra-ads-471203"), "the Cloud deep link carries the project id from the uploaded key", st.links.cloudLibrary);
  ok(st.eligibility === null, "the eligibility note is withheld until a test actually passes");
  ok(st.nextStep === "api", "the card names exactly one next step", st.nextStep);
  assertNoSecrets(st, "dmStatus");
  ok(!JSON.stringify(st).includes("private_key"), "dmStatus never carries the private key");
}
{
  // A recorded failure classifies back to the same step it was recorded as.
  await tx([t], (q) =>
    q.q(`update datamanager_config set last_test_at = now(), last_test_ok = false, last_test_message = $2 where tenant_id = $1`, [
      t,
      "Step 3 of 4 is what's stopping it. The service-account address is not a user on that Google Ads account yet. In Google Ads → Admin → Access and security, invite the service-account address shown here with Standard access, then press Test again.",
    ]),
  );
  const st = await dmStatus(t);
  ok(st.failure?.step === "access", "a stored failure classifies back to the same step", st.failure?.step);
  ok(st.checklist[1].state === "done", "…and the steps Google already got past stay ticked");
  ok(st.checklist[2].state === "blocked" && st.checklist[2].action?.copy?.value === SA_EMAIL, "…with the one thing to paste into Google right there");
  ok(st.nextStep === "access", "the next step is the blocked one", st.nextStep);
}

/* ───────────────────── 7. the board, with the Google routes reordered ───────────────────── */

section("7. The connections board leads with the cheapest Google route");

function boardFor(creds: ConnectInput["creds"], ads: ConnectInput["ads"] = {}) {
  return buildBoard({ creds, ads, oauth: [], apps: { google: false, meta: false }, syncErrors: {} });
}
const cred = (status = "ok") => ({ status, fields: ["api_key"], lastTestedAt: new Date().toISOString(), lastTestMessage: "fine", updatedAt: new Date().toISOString() });
{
  const bare = boardFor({}).cards.find((c) => c.key === "google_audiences")!;
  ok(bare.routes[0].key === "datamanager", "nothing saved → Data Manager first", bare.routes[0].key);
  ok(!!bare.fix && /15 minutes|Data Manager|service-account/i.test(bare.fix), "…and the card's next step names it", bare.fix);
  ok(/file download/i.test(bare.fix ?? ""), "…while still naming the zero-setup file route", bare.fix);

  const withWindsor = boardFor({ windsor: cred() }, { windsor: { google_ads: ["1234567890"] } }).cards.find((c) => c.key === "google_audiences")!;
  ok(withWindsor.routes[0].key === "windsor", "a saved Windsor key → Windsor first", withWindsor.routes[0].key);
  ok(/two minutes/.test(withWindsor.routes[0].effort), "…with the two-minute reason on it", withWindsor.routes[0].effort);
  ok(withWindsor.routes.length === bare.routes.length, "…and no route disappears, it is only demoted");

  const withDm = boardFor({ windsor: cred(), google_data_manager: cred("untested") }, { windsor: { google_ads: ["1234567890"] } }).cards.find((c) => c.key === "google_audiences")!;
  ok(withDm.routes[0].key === "datamanager", "a saved service-account key wins over Windsor", withDm.routes[0].key);
  ok(/half done|Already working/i.test(withDm.routes[0].effort), "…because you're already part-way through it", withDm.routes[0].effort);

  const s = googleSignalsOf({ creds: { windsor: cred() }, ads: { google: { windsorAccount: "1234567890" } }, oauth: [], apps: { google: false, meta: false } });
  ok(s.windsorKey && s.windsorAccount === "1234567890" && !s.dmKey, "the board's signals are derived from the snapshot, not stored", s);

  // Nothing about Meta's card may move because of this.
  const meta = boardFor({}).cards.find((c) => c.key === "meta_audiences")!;
  ok(meta.routes.map((r) => r.key).join() === CONN_BY_KEY.meta_audiences.routes.map((r) => r.key).join(), "Meta's routes are untouched", meta.routes.map((r) => r.key));
}

/* ───────────────────── 8. nothing leaks ───────────────────── */

section("8. Secrets");

{
  const st = await dmStatus(t);
  const board = boardFor({ windsor: cred(), google_data_manager: cred() });
  for (const [what, v] of [
    ["dmStatus", st],
    ["board", board],
    ["the plan", await planCustomerMatchList(t, { name: "x" })],
  ] as const)
    assertNoSecrets(v, what);
  // Windsor's API takes the key as a query parameter, so it does travel — what must never happen
  // is that URL reaching a log or the UI unredacted.
  ok(wireLog.every((w) => !w.body.includes(WINDSOR_KEY)), "the Windsor key is never in a request body");
  ok(wireLog.every((w) => !redactUrl(w.url).includes(WINDSOR_KEY)), "…and any URL that reaches a log is redacted first", wireLog.map((w) => redactUrl(w.url)));
  ok(wireLog.some((w) => w.url.includes("connectors.windsor.ai")), "…and the key really was sent to Windsor, so that assertion means something");
  ok(st.clientEmailMasked !== null && st.clientEmailMasked.includes("••"), "the service-account address is masked wherever it isn't the value you must paste", st.clientEmailMasked);
}

console.log(`\n${fails.length ? "FAILED" : "PASSED"} — ${pass} checks passed, ${fails.length} failed`);
for (const f of fails) console.log(`  ✗ ${f}`);
console.log(`   brand ${t} · agency ${agencyId}`);
process.exit(fails.length ? 1 : 0);
