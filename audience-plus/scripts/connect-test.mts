/**
 * Connection Manager tests.
 *   AUDIENCE_DATA_DIR=<a copy of apdata-template> node --conditions=react-server --import tsx scripts/connect-test.mts
 *
 * Covers: smart-paste identification for every supported shape (including a whole email with
 * two secrets in it, a wrong-platform token and junk), masking (no full secret may appear in
 * any response), handoff text, readiness for every combination of sources, and the role rules.
 */

import fs from "node:fs";
import path from "node:path";
import { sys } from "@/server/db";
import { identify, mask, maskEmail } from "@/server/connect/identify";
import { buildHandoff } from "@/server/connect/handoff";
import { buildBoard, type ConnectInput, type CardState } from "@/server/connect/readiness";
import { CONNECTIONS, WINDSOR_SCOPE_FIX } from "@/server/connect/catalog";
import { canReadConnections, canSaveConnections } from "@/server/connect/roles";
import { board, savedFields } from "@/server/connect/state";

let pass = 0;
const fails: string[] = [];
function ok(cond: unknown, what: string, extra?: unknown) {
  if (cond) pass++;
  else fails.push(`${what}${extra === undefined ? "" : ` — got ${JSON.stringify(extra)}`}`);
}
const section = (s: string) => console.log(`\n── ${s} ──`);

/* ─────────────────────────────── fixtures (all fake) ─────────────────────────────── */

const META = "EAAG7ZBq1x2yZBAKfakefakefakeTOKEN0123456789abcdefGHIJKLmnop9911";
const GOOGLE_REFRESH = "1//0gFakeRefreshTokenValue-abcdefghijklmnopQRSTUV4422";
const GOOGLE_ACCESS = "ya29.a0AfB_fakeaccesstoken.ABCDEFghijklmnop1234567890xyZ";
const DEV_TOKEN = "AbC_deFgh12IjkLmnOpQr";
const OPENROUTER = "sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef7788";
const ANTHROPIC = "sk-ant-api03-FakeKeyValue_-0123456789abcdefghijklmnop5566";
const APIFY = "apify_api_FakeTokenValue0123456789abcdefghij3344";
const WINDSOR_KEY = "wndsr9fakekeyvalue0123456789abcd";
const CALENDARIFIC = "0123456789abcdef0123456789abcdef01234567";
const DFS_LOGIN = "ops@voltramotors.in";
const DFS_PASSWORD = "Fak3ApiPassw0rd";
const DFS_B64 = Buffer.from(`${DFS_LOGIN}:${DFS_PASSWORD}`).toString("base64");
const OPENAI = "sk-proj-FakeOpenAIKey0123456789abcdefghijklmnopqrstuv1122";
const SA_PRIVATE = "-----BEGIN PRIVATE KEY-----\\nFAKEPRIVATEKEYBODY1234567890\\n-----END PRIVATE KEY-----\\n";
const SA_EMAIL = "audienceplus-sync@voltra-ads-471203.iam.gserviceaccount.com";
const SA_JSON = `{"type":"service_account","project_id":"voltra-ads-471203","private_key_id":"9f1fakekeyid0123456789","private_key":"${SA_PRIVATE}","client_email":"${SA_EMAIL}","client_id":"104512345678901234567","token_uri":"https://oauth2.googleapis.com/token"}`;

/** Every secret that must never come back from the server in full. */
const SECRETS = [META, GOOGLE_REFRESH, GOOGLE_ACCESS, DEV_TOKEN, OPENROUTER, ANTHROPIC, APIFY, WINDSOR_KEY, CALENDARIFIC, DFS_PASSWORD, DFS_B64, OPENAI, "FAKEPRIVATEKEYBODY1234567890"];

function assertNoSecrets(payload: unknown, label: string) {
  const json = JSON.stringify(payload);
  for (const s of SECRETS) if (json.includes(s)) fails.push(`${label}: response echoed a secret in full (${s.slice(0, 8)}…)`);
  if (json.includes("PRIVATE KEY")) fails.push(`${label}: response contained a PEM marker`);
  pass++;
}

/* ─────────────────────────────── 1. smart paste ─────────────────────────────── */

section("smart paste — one shape at a time");

type Case = { name: string; text: string; expect: { label?: string; kind?: string | null; field?: string | null; conn?: string | null } };
const cases: Case[] = [
  { name: "Meta system-user token", text: `token: ${META}`, expect: { kind: "meta_ads", field: "access_token", conn: "meta_audiences" } },
  { name: "Google refresh token", text: `refresh ${GOOGLE_REFRESH}`, expect: { kind: "google_ads", field: "refresh_token" } },
  { name: "Google short-lived access token", text: `here you go ${GOOGLE_ACCESS}`, expect: { kind: null, field: null, conn: "google_audiences" } },
  { name: "Google Ads developer token", text: `developer token: ${DEV_TOKEN}`, expect: { kind: "google_ads", field: "developer_token" } },
  { name: "Meta ad account id", text: `ad account act_1234567890`, expect: { kind: "meta_ads", field: "ad_account_id" } },
  { name: "Google customer id (dashed)", text: `customer 123-456-7890`, expect: { kind: "google_ads", field: "customer_id" } },
  { name: "Google customer id (bare 10 digits)", text: `the account is 1234567890`, expect: { kind: "google_ads", field: "customer_id" } },
  { name: "OpenRouter key", text: OPENROUTER, expect: { kind: "openrouter", field: "api_key", conn: "ai_models" } },
  { name: "Anthropic key", text: ANTHROPIC, expect: { kind: "anthropic", field: "api_key", conn: "ai_models" } },
  { name: "DataForSEO base64 login:password", text: `dataforseo creds ${DFS_B64}`, expect: { kind: "dataforseo", field: "password", conn: "market_data" } },
  { name: "Windsor.ai key", text: `windsor api_key = ${WINDSOR_KEY}`, expect: { kind: "windsor", field: "api_key", conn: "windsor" } },
  { name: "Apify token", text: `apify: ${APIFY}`, expect: { kind: "apify", field: "api_token", conn: "apify" } },
  { name: "Calendarific key", text: `calendarific key: ${CALENDARIFIC}`, expect: { kind: "calendarific", field: "api_key" } },
  { name: "Customer Match audience id", text: `audience id: 987654321`, expect: { kind: "google_data_manager", field: "audience_id", conn: "google_datamanager" } },
  { name: "GA4 property", text: `properties/123456789`, expect: { kind: "google_oauth", field: "ga4_property_id" } },
  { name: "Search Console site", text: `sc-domain:voltramotors.in`, expect: { kind: "google_oauth", field: "gsc_site" } },
  { name: "WhatsApp phone number id", text: `phone_number_id: 109876543210987`, expect: { kind: "whatsapp_bsp", field: "phone_number_id" } },
];

for (const c of cases) {
  const r = identify(c.text);
  const hit = r.findings.find((f) => (c.expect.kind === null ? f.kind === null : f.kind === c.expect.kind) && (c.expect.field === undefined || f.field === (c.expect.field ?? null)));
  ok(hit, `${c.name}: recognised`, r.findings.map((f) => `${f.label}/${f.kind}:${f.field}`));
  if (hit && c.expect.conn) ok(hit.conn === c.expect.conn, `${c.name}: filed under ${c.expect.conn}`, hit.conn);
  assertNoSecrets(r, c.name);
}

// The service-account key file: recognised, and nothing inside it leaks.
{
  const r = identify(`Key file attached:\n${SA_JSON}\nAudience id 987654321`);
  const sa = r.findings.find((f) => f.field === "service_account_json");
  const em = r.findings.find((f) => f.field === "client_email");
  ok(sa, "service-account key: recognised");
  ok(sa?.masked === "service-account key detected", "service-account key: reported without any fragment of the key", sa?.masked);
  ok(sa?.conn === "google_datamanager", "service-account key: routed to the Data Manager connection", sa?.conn);
  ok(em && em.masked !== SA_EMAIL && em.masked.includes("@voltra-ads-471203.iam.gserviceaccount.com"), "service-account email: masked local part, readable domain", em?.masked);
  ok(!r.findings.some((f) => f.label === "Private key file"), "service-account key: the PEM inside it is not reported separately");
  ok(r.findings.some((f) => f.field === "audience_id"), "service-account paste: the audience id beside it is still found");
  assertNoSecrets(r, "service-account key file");
  ok(!JSON.stringify(r).includes(SA_EMAIL), "service-account email: never returned in full");
}

section("smart paste — a whole email with two secrets in it");
{
  const email = `From: ravi@dealerops.example
Subject: RE: Voltra access

Hi,

Sorry for the delay. Here's what you asked for:

- the ad account is act_9988776655
- system user token: ${META}
- and the Windsor api_key is ${WINDSOR_KEY} (same one we use for reporting)

My Google login password is Hunter2025! in case you need it.

Thanks,
Ravi`;
  const r = identify(email);
  ok(r.findings.some((f) => f.kind === "meta_ads" && f.field === "access_token"), "email: found the Meta token");
  ok(r.findings.some((f) => f.kind === "windsor" && f.field === "api_key"), "email: found the Windsor key");
  ok(r.findings.some((f) => f.field === "ad_account_id" && f.masked === "act_9988776655"), "email: found the ad account id (not a secret, shown in full)");
  const metaGroup = r.groups.find((g) => g.kind === "meta_ads");
  ok(metaGroup?.ready, "email: Meta can be saved straight away (token + account id)", metaGroup);
  ok(r.notes.some((n) => /password/i.test(n)), "email: warns about the account password that was pasted");
  ok(!JSON.stringify(r).includes("Hunter2025"), "email: the pasted account password is never echoed");
  ok(r.groups.every((g) => g.saveUrl === null || g.saveUrl.startsWith("/api/credentials/")), "email: saves route to the existing credential API", r.groups.map((g) => g.saveUrl));
  assertNoSecrets(r, "email with two secrets");
}

section("smart paste — wrong platform, and junk");
{
  const r = identify(`Here's the key: ${OPENAI}`);
  const f = r.findings[0];
  ok(f?.label === "OpenAI API key" && f.foreign === true, "OpenAI key: recognised but flagged as not ours", f);
  ok(/OpenRouter|Anthropic/.test(f?.note ?? ""), "OpenAI key: says what to use instead", f?.note);
  ok(!r.groups.length, "OpenAI key: offers nothing to save", r.groups);
  assertNoSecrets(r, "OpenAI key");
}
{
  // A Meta token pasted while setting up Google audiences.
  const r = identify(`token ${META}`, { focus: "google_audiences" });
  const f = r.findings.find((x) => x.kind === "meta_ads");
  ok(f?.elsewhere === true, "Meta token inside the Google flow: flagged as belonging elsewhere", f?.elsewhere);
  ok(r.notes.some((n) => /Meta audiences/.test(n)), "Meta token inside the Google flow: says where it was filed", r.notes);
  assertNoSecrets(r, "wrong-platform token");
}
{
  const r = identify("thanks so much, talk tomorrow!");
  ok(!r.findings.length, "junk: nothing invented", r.findings);
  ok(/Nothing recognisable/i.test(r.summary), "junk: says so plainly, and asks for the whole message", r.summary);
}
{
  const r = identify("here it is: Zk39sdlkfjwoeijr9384hsdkjfhAAA0011");
  ok(!r.findings.length, "unknown token: not guessed at", r.findings);
  ok(r.unrecognised >= 1 && /looked like a key/i.test(r.summary), "unknown token: counted and explained", { u: r.unrecognised, s: r.summary });
}
{
  const r = identify("call me on 9845012345 about the Rs 12,50,000 quote");
  ok(!r.findings.some((f) => f.field === "customer_id"), "a phone number after the word 'call' isn't read as a customer id", r.findings);
}

section("masking");
ok(mask("abcdefghij") === "••••ghij", "mask keeps only the last 4", mask("abcdefghij"));
ok(mask("abc") === "••••", "mask hides a short value completely", mask("abc"));
ok(maskEmail(SA_EMAIL).endsWith("@voltra-ads-471203.iam.gserviceaccount.com") && !maskEmail(SA_EMAIL).startsWith("audienceplus"), "maskEmail hides the local part only", maskEmail(SA_EMAIL));

section("smart paste — what's still missing");
{
  const r = identify(`developer token: ${DEV_TOKEN}`, { savedFields: {} });
  const g = r.groups.find((x) => x.kind === "google_ads")!;
  ok(!g.ready, "one Google field alone isn't saveable");
  ok(g.missing.length >= 3, "it names every field still missing", g.missing.map((m) => m.field));
  ok(/1 April 2026|Data Manager/.test(g.whatToDoNext), "and points at the route that actually works", g.whatToDoNext);
  const r2 = identify(`token ${META}`, { savedFields: { meta_ads: ["ad_account_id"] } });
  const g2 = r2.groups.find((x) => x.kind === "meta_ads")!;
  ok(g2.ready, "a token is enough when the ad account is already saved");
  ok(g2.alreadySaved.some((f) => f.field === "ad_account_id"), "and it says the saved field is kept", g2.alreadySaved);
}

/* ─────────────────────────────── 2. handoff ─────────────────────────────── */

section("handoff — the request someone else can act on");
{
  const h = buildHandoff({ conn: "meta_audiences", brandName: "Voltra Motors", requesterName: "Asha", adAccountId: "act_9988776655" });
  ok(h.subject.includes("Voltra Motors"), "meta handoff: names the brand", h.subject);
  ok(h.asks.some((a) => /ads_management/.test(a)) && h.asks.some((a) => /act_9988776655/.test(a)), "meta handoff: asks for the token with ads_management and the ad account", h.asks);
  ok(/system user/i.test(h.body) && /Manage campaigns/.test(h.body), "meta handoff: includes the Business-settings click path", null);
  ok(/Custom Audience terms/i.test(h.body), "meta handoff: mentions the one-time Custom Audience terms");
  ok(/no app review/i.test(h.body), "meta handoff: says no app review is needed");
  ok(/don't send me any password/i.test(h.safetyLine) && h.body.includes(h.safetyLine), "meta handoff: carries the no-passwords line", h.safetyLine);
  ok(h.mailto.startsWith("mailto:?subject=") && h.whatsappUrl.startsWith("https://wa.me/?text="), "meta handoff: mailto and WhatsApp links", { m: h.mailto.slice(0, 24), w: h.whatsappUrl.slice(0, 24) });
  ok(h.body.endsWith("Asha"), "meta handoff: signed by the person asking");
}
{
  const h = buildHandoff({ conn: "google_audiences", brandName: "Voltra Motors" });
  ok(/service-account key/i.test(h.body) && /Data Manager/i.test(h.body), "google handoff: asks for a service-account key, not a developer token", h.asks);
  ok(h.asks.every((a) => !/developer token/i.test(a)), "google handoff: never asks for a developer token", h.asks);
  ok(/audience ID/i.test(h.body), "google handoff: asks for the Customer Match audience id");
  ok(/Access and security/i.test(h.body), "google handoff: says where to grant the service account access");
  ok(h.body.includes(h.safetyLine), "google handoff: carries the no-passwords line");
}
{
  const h = buildHandoff({ conn: "windsor", brandName: "Voltra Motors" });
  ok(/disconnect and reconnect/i.test(h.body), "windsor handoff: asks for the reconnect that adds the Data Manager permission");
}
for (const c of CONNECTIONS) {
  const h = buildHandoff({ conn: c.key, brandName: "Voltra Motors" });
  ok(h.asks.length > 0 && h.body.includes(h.safetyLine) && h.whatsapp.includes(h.safetyLine), `handoff for ${c.key}: complete, with the safety line in both formats`);
}

/* ─────────────────────────────── 3. readiness ─────────────────────────────── */

section("readiness — every combination of sources");

const cred = (status: string, fields: string[], message: string | null = null) => ({ status, fields, lastTestedAt: new Date().toISOString(), lastTestMessage: message, updatedAt: new Date().toISOString() });
const GOOGLE_FIELDS = ["developer_token", "client_id", "client_secret", "refresh_token", "customer_id"];
const base = (over: Partial<ConnectInput> = {}): ConnectInput => ({ creds: {}, ads: {}, oauth: [], apps: { google: false, meta: false }, ...over });
const card = (i: ConnectInput, key: string) => buildBoard(i).cards.find((c) => c.key === key)!;

const combos: { name: string; input: ConnectInput; key: string; state: CardState; check?: (c: ReturnType<typeof card>) => boolean }[] = [
  { name: "google: nothing at all", input: base(), key: "google_audiences", state: "none", check: (c) => /file download|Data Manager|Windsor/i.test(c.fix ?? "") },
  { name: "google: Data Manager working", input: base({ creds: { google_data_manager: cred("ok", ["service_account_json"]) } }), key: "google_audiences", state: "connected", check: (c) => c.via === "Google Data Manager API" && /hashes/.test(c.detail) },
  { name: "google: Data Manager sync failed", input: base({ creds: { google_data_manager: cred("ok", ["service_account_json"]) }, syncErrors: { google_ads: "Data Manager refused: the service account has no access to this customer" } }), key: "google_audiences", state: "attention", check: (c) => /service-account email/i.test(c.fix ?? "") },
  { name: "google: pasted credentials, tested ok", input: base({ creds: { google_ads: cred("ok", GOOGLE_FIELDS) }, ads: { google: { source: "manual" } } }), key: "google_audiences", state: "connected", check: (c) => /1 April 2026/.test(c.detail) },
  { name: "google: pasted credentials, half filled in", input: base({ creds: { google_ads: cred("untested", ["developer_token"]) }, ads: { google: { source: "manual" } } }), key: "google_audiences", state: "attention", check: (c) => c.missing.length >= 3 },
  { name: "google: pasted credentials rejected", input: base({ creds: { google_ads: cred("failed", GOOGLE_FIELDS, "DEVELOPER_TOKEN_NOT_APPROVED") }, ads: { google: { source: "manual" } } }), key: "google_audiences", state: "attention", check: (c) => /DEVELOPER_TOKEN_NOT_APPROVED/.test(c.fix ?? "") && /Data Manager/.test(c.fix ?? "") },
  { name: "google: signed in and healthy (but can't upload)", input: base({ ads: { google: { source: "oauth", connectionId: "c1", customerId: "1234567890" } }, oauth: [{ id: "c1", provider: "google", label: "ops@voltra.in", status: "ok", expiresAt: null, lastError: null }] }), key: "google_audiences", state: "attention", check: (c) => /1 April 2026/.test(c.detail) && /Data Manager/.test(c.fix ?? "") },
  { name: "google: signed-in login broken", input: base({ ads: { google: { source: "oauth", connectionId: "c1", customerId: "1234567890" } }, oauth: [{ id: "c1", provider: "google", label: "ops@voltra.in", status: "error", expiresAt: null, lastError: "Google access was revoked" }] }), key: "google_audiences", state: "attention", check: (c) => /revoked/.test(c.fix ?? "") },
  { name: "google: signed-in login vanished", input: base({ ads: { google: { source: "oauth", connectionId: "gone" } }, oauth: [] }), key: "google_audiences", state: "attention" },
  { name: "google: windsor complete", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { google: { source: "windsor", windsorAccount: "5551234", windsorAck: { by: "a@b.c", at: new Date().toISOString() } } } }), key: "google_audiences", state: "connected", check: (c) => /up to a day/.test(c.detail) },
  { name: "google: windsor without the disclosure", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { google: { source: "windsor", windsorAccount: "5551234" } } }), key: "google_audiences", state: "attention", check: (c) => /disclosure/i.test(c.fix ?? "") },
  { name: "google: windsor without an account", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { google: { source: "windsor", windsorAck: { by: "a@b.c", at: "x" } } } }), key: "google_audiences", state: "attention", check: (c) => /Choose the brand/i.test(c.fix ?? "") },
  { name: "google: windsor without a key", input: base({ ads: { google: { source: "windsor", windsorAccount: "5551234", windsorAck: { by: "a@b.c", at: "x" } } } }), key: "google_audiences", state: "attention", check: (c) => /API key/i.test(c.fix ?? "") },
  {
    name: "google: windsor upload refused for the missing Data Manager scope",
    input: base({
      creds: { windsor: cred("ok", ["api_key"]) },
      ads: { google: { source: "windsor", windsorAccount: "5551234", windsorAck: { by: "a@b.c", at: "x" } } },
      syncErrors: { google_ads: "missing datamanager scope for this google_ads connection" },
    }),
    key: "google_audiences",
    state: "attention",
    check: (c) => c.fix === WINDSOR_SCOPE_FIX,
  },
  { name: "meta: nothing at all", input: base(), key: "meta_audiences", state: "none", check: (c) => /system-user token|file download/i.test(c.fix ?? "") },
  { name: "meta: system-user token working", input: base({ creds: { meta_ads: cred("ok", ["access_token", "ad_account_id"]) }, ads: { meta: { source: "manual", adAccountId: "act_1" } } }), key: "meta_audiences", state: "connected", check: (c) => /doesn't expire/.test(c.detail) },
  { name: "meta: token rejected", input: base({ creds: { meta_ads: cred("failed", ["access_token", "ad_account_id"], "(#200) Requires ads_management") }, ads: { meta: { source: "manual" } } }), key: "meta_audiences", state: "attention", check: (c) => /Manage campaigns|different business|user token/i.test(c.fix ?? "") },
  { name: "meta: upload refused until the terms are accepted", input: base({ creds: { meta_ads: cred("ok", ["access_token", "ad_account_id"]) }, ads: { meta: { source: "manual", adAccountId: "act_1" } }, syncErrors: { meta: "The ad account has not accepted the Custom Audience terms of service" } }), key: "meta_audiences", state: "attention", check: (c) => /Ads Manager/.test(c.fix ?? "") },
  { name: "meta: signed in and working", input: base({ ads: { meta: { source: "oauth", connectionId: "m1", adAccountId: "act_7" } }, oauth: [{ id: "m1", provider: "meta", label: "Asha", status: "ok", expiresAt: null, lastError: null }] }), key: "meta_audiences", state: "connected" },
  { name: "meta: signed in, account not chosen", input: base({ ads: { meta: { source: "oauth", connectionId: "m1" } }, oauth: [{ id: "m1", provider: "meta", label: "Asha", status: "ok", expiresAt: null, lastError: null }] }), key: "meta_audiences", state: "attention" },
  { name: "windsor spend: key but no accounts ticked", input: base({ creds: { windsor: cred("ok", ["api_key"]) } }), key: "windsor", state: "attention", check: (c) => /tick/i.test(c.fix ?? "") },
  { name: "windsor spend: accounts ticked", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { windsor: { google_ads: ["5551234"] } } }), key: "windsor", state: "connected" },
  { name: "windsor spend: last pull failed", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { windsor: { google_ads: ["5551234"], lastPull: { at: "x", rows: 0, ok: false, message: "Google Ads: no_accounts_configured" } } } }), key: "windsor", state: "attention", check: (c) => /no_accounts_configured/.test(c.fix ?? "") },
  { name: "ai: openrouter only", input: base({ creds: { openrouter: cred("ok", ["api_key"]) } }), key: "ai_models", state: "connected", check: (c) => /Anthropic/.test(c.detail) },
  { name: "ai: both", input: base({ creds: { openrouter: cred("ok", ["api_key"]), anthropic: cred("ok", ["api_key"]) } }), key: "ai_models", state: "connected", check: (c) => !/rule-based/.test(c.detail) },
  { name: "ai: one failed", input: base({ creds: { openrouter: cred("ok", ["api_key"]), anthropic: cred("failed", ["api_key"], "401 from Anthropic") } }), key: "ai_models", state: "attention", check: (c) => /401 from Anthropic/.test(c.fix ?? "") },
  // DataForSEO's second field is labelled "API key" (it is what DataForSEO itself calls it in the UI),
  // not "API password" — renamed on the user's instruction. The stored credential key is still `password`.
  { name: "market data: dataforseo half filled in", input: base({ creds: { dataforseo: cred("untested", ["login"]) } }), key: "market_data", state: "attention", check: (c) => c.missing.some((m) => /api key/i.test(m)) },
  { name: "data manager card: optional once Google works another way", input: base({ creds: { windsor: cred("ok", ["api_key"]) }, ads: { google: { source: "windsor", windsorAccount: "5551234", windsorAck: { by: "a", at: "b" } } } }), key: "google_datamanager", state: "none", check: (c) => c.bannerSkip === true && /another way/.test(c.detail) },
];

for (const t of combos) {
  const c = card(t.input, t.key);
  ok(c.state === t.state, `${t.name}: state is ${t.state}`, c.state);
  if (t.check) ok(t.check(c), `${t.name}: the card says what to do`, { detail: c.detail, fix: c.fix, via: c.via });
  if (c.state !== "connected") ok(!!c.fix, `${t.name}: never leaves the user without a next step`);
}

section("readiness — the banner names one thing");
{
  const empty = buildBoard(base()).readiness;
  ok(/Google Ads audiences/.test(empty.headline) && /file export|Data Manager/.test(empty.headline), "nothing connected: points at Google audiences and its routes", empty.headline);
  ok(empty.done === 0 && empty.total === CONNECTIONS.length, "counts every connection", empty);

  const metaOnly = buildBoard(base({ creds: { meta_ads: cred("ok", ["access_token", "ad_account_id"]) }, ads: { meta: { source: "manual", adAccountId: "act_1" } } })).readiness;
  ok(/Meta audiences (is|are) working/.test(metaOnly.headline), "meta connected: says so before asking for more", metaOnly.headline);
  ok(/Google Ads audiences still needs one of/.test(metaOnly.headline), "meta connected: names Google's remaining routes", metaOnly.headline);

  const broken = buildBoard(base({ creds: { meta_ads: cred("failed", ["access_token", "ad_account_id"], "(#200) Requires ads_management"), google_data_manager: cred("ok", ["service_account_json"]) } })).readiness;
  ok(/needs attention/.test(broken.headline), "something broken outranks something missing", broken.headline);

  const all: ConnectInput = base({
    creds: Object.fromEntries(
      [...new Set(CONNECTIONS.flatMap((c) => c.kinds))].map((k) => [k, cred("ok", k === "google_ads" ? GOOGLE_FIELDS : k === "dataforseo" ? ["login", "password"] : k === "whatsapp_bsp" ? ["access_token", "phone_number_id"] : k === "google_oauth" ? ["client_id", "client_secret", "refresh_token"] : k === "meta_ads" ? ["access_token", "ad_account_id"] : ["api_key", "api_token", "service_account_json"])]),
    ),
    ads: { windsor: { google_ads: ["5551234"] } },
  });
  const done = buildBoard(all).readiness;
  ok(/All \d+ connections are working/.test(done.headline), "everything connected: says so and stops nagging", done.headline);
}

/* ─────────────────────────────── 4. roles ─────────────────────────────── */

section("roles — viewer can read, admin required to save");
ok(canReadConnections({ tenantRole: "viewer" }), "a viewer may read the board");
ok(canReadConnections({ tenantRole: "dealer_ops" }) && canReadConnections({ tenantRole: "analyst" }), "so may dealer_ops and analyst");
ok(!canReadConnections({ tenantRole: null }), "someone with no role on the brand may not");
ok(!canSaveConnections({ tenantRole: "viewer" }) && !canSaveConnections({ tenantRole: "analyst" }) && !canSaveConnections({ tenantRole: "dealer_ops" }), "none of them may save");
ok(canSaveConnections({ tenantRole: "admin" }), "a brand admin may save");
ok(canSaveConnections({ tenantRole: "viewer", role: "agency_admin" }), "an agency admin may save on any of its brands");

// The wrappers are the real enforcement — assert each route declares the role it should.
const routeRole = (p: string) => {
  const src = fs.readFileSync(path.join(process.cwd(), p), "utf8");
  return /min:\s*"(\w+)"/.exec(src)?.[1] ?? null;
};
const ROUTE_ROLES: [string, string | null][] = [
  ["src/app/api/connect/status/route.ts", null], // any role on the brand
  ["src/app/api/connect/identify/route.ts", null], // identifies shapes, stores nothing
  ["src/app/api/connect/handoff/route.ts", null], // writes a request to send, stores nothing
  ["src/app/api/connect/retest/route.ts", "admin"],
  ["src/app/api/connect/meta/inspect/route.ts", "admin"], // handles a live secret
  // the existing save paths this screen reuses — if these ever loosen, the claim above breaks
  ["src/app/api/credentials/[kind]/route.ts", "admin"],
  ["src/app/api/ads/selection/route.ts", "admin"],
  ["src/app/api/ads/windsor/selection/route.ts", "admin"],
];
for (const [p, role] of ROUTE_ROLES) ok(routeRole(p) === role, `${p} requires ${role ?? "any role on the brand"}`, routeRole(p));

/* ─────────────────────────────── 5. against the seeded database ─────────────────────────────── */

section("the real board, on the seeded demo brand");
{
  const tenantId = (await sys<{ id: string }>("select id from tenants"))[0].id;
  const agencyId = (await sys<{ agency_id: string }>("select agency_id from tenants where id = $1", [tenantId]))[0].agency_id;
  const b = await board(tenantId, agencyId);
  ok(b.cards.length === CONNECTIONS.length, "one card per connection", b.cards.length);
  ok(b.cards.every((c) => c.stateLabel && c.detail && c.unlocks && c.breaks), "every card has a state, a detail, what it unlocks and what breaks");
  ok(b.cards.every((c) => c.state === "connected" || !!c.fix), "every card that isn't working says what to do next", b.cards.filter((c) => c.state !== "connected" && !c.fix).map((c) => c.key));
  ok(!!b.readiness.headline, "the board names a next step", b.readiness.headline);
  assertNoSecrets(b, "board");
  const sf = await savedFields(tenantId);
  ok(typeof sf === "object", "savedFields reads the vault's field lists without decrypting anything", Object.keys(sf));
  const r = identify(`token ${META}`, { savedFields: sf });
  ok(r.groups.length === 1, "smart paste works against the real saved-field list", r.groups.map((g) => g.kind));
  console.log(`   brand: ${b.brand.name} · ${b.readiness.done}/${b.readiness.total} working · next: ${b.readiness.headline}`);
}

/* ─────────────────────────────── result ─────────────────────────────── */

console.log(`\n${fails.length ? "FAILED" : "PASSED"} — ${pass} checks passed, ${fails.length} failed`);
for (const f of fails) console.log(`  ✗ ${f}`);
process.exit(fails.length ? 1 : 0);
