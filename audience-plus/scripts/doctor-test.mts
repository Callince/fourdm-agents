/**
 * OAuth doctor tests — no Next, no network. Every platform call goes through a mocked fetch,
 * so each Google and Meta failure mode is exercised against the real check runner.
 *
 *   AUDIENCE_DATA_DIR=<a copy of apdata-template> node --conditions=react-server --import tsx scripts/doctor-test.mts
 */
import { sys, sysOne, tx } from "@/server/db";
import { sealForTenant } from "@/server/vault";
import { deleteApp, saveApp } from "@/server/oauth";
import { diagnose, ROUTES } from "@/server/connect/diagnose";
import { diffRedirectUri, charDiff } from "@/server/connect/diagnose/redirect";
import { ERROR_DICTIONARY, dictionaryEntries, googleError, metaError } from "@/server/connect/diagnose/dictionary";
import { GOOGLE_STEPS } from "@/server/connect/diagnose/google";
import { META_STEPS } from "@/server/connect/diagnose/meta";
import type { Check, Diagnosis } from "@/server/connect/diagnose/types";

// ───────────────────────── tiny harness ─────────────────────────
let passed = 0;
const failures: string[] = [];
function ok(cond: unknown, what: string) {
  if (cond) passed++;
  else failures.push(what);
}
function eq<T>(actual: T, expected: T, what: string) {
  ok(actual === expected, `${what} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function has(text: string | undefined, needle: string, what: string) {
  ok((text ?? "").toLowerCase().includes(needle.toLowerCase()), `${what} — "${needle}" missing from: ${(text ?? "").slice(0, 160)}`);
}
function lacks(text: string, needle: string, what: string) {
  ok(!text.toLowerCase().includes(needle.toLowerCase()), `${what} — "${needle}" LEAKED`);
}
const find = (d: Diagnosis, id: string): Check => d.checks.find((c) => c.id === id) ?? ({ id, title: "MISSING", state: "skip", detail: "", fix: [], canRetry: false } as Check);
function section(name: string) {
  console.log(`\n── ${name}`);
}

// ───────────────────────── mocked fetch ─────────────────────────
type Reply = { status: number; body: unknown };
let route: (url: string, init?: RequestInit) => Reply = () => ({ status: 500, body: { error: "no route installed" } });
const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
  calls.push(url);
  const r = route(url, init);
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
}) as typeof realFetch;

// ───────────────────────── fixtures ─────────────────────────
const CLIENT_ID = "123456789012-abcdefghijklmnopqrstuvwx.apps.googleusercontent.com";
const CLIENT_SECRET = "GOCSPX-SuperSecretClientValue1234";
const DEV_TOKEN = "DevTokenAbcdefghijklmnop";
const REFRESH = "1//RefreshSecret0987654321abcdefgh";
const ACCESS = "ya29.AccessTokenSecretValue1234567890";
const META_APP_ID = "1234567890123456";
const META_SECRET = "metaappsecret0123456789abcdef01";
const META_TOKEN = "EAAmetatoken0123456789ABCDEFGHIJKLMNOP";
const ALL_SECRETS = [CLIENT_SECRET, DEV_TOKEN, REFRESH, ACCESS, META_SECRET, META_TOKEN];
const ORIGIN = "https://audience.example.com";
const CID = "1112223334";
const MCC = "9998887776";

const tenant = await sysOne<{ id: string; agency_id: string }>(`select id, agency_id from tenants order by created_at limit 1`);
if (!tenant) throw new Error("no tenant in the test database");
const { id: tenantId, agency_id: agencyId } = tenant;
console.log(`tenant ${tenantId.slice(0, 8)} · agency ${agencyId.slice(0, 8)}`);

const run = (platform: "google" | "meta") => diagnose(platform, { tenantId, agencyId, origin: ORIGIN });

async function setAds(ads: unknown) {
  await sys(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{ads}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify(ads ?? {})]);
}
async function clearConnections() {
  await sys(`delete from oauth_connections where tenant_id = $1`, [tenantId]);
}
async function addConnection(provider: "google" | "meta", token: Record<string, string>, scopes: string, expiresAt: string | null = null) {
  return tx([tenantId], async (q) => {
    const sealed = await sealForTenant(q, tenantId, token);
    const row = await q.one<{ id: string }>(
      `insert into oauth_connections (tenant_id, provider, subject, label, ciphertext, key_version, scopes, expires_at, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'ok')
       on conflict (tenant_id, provider, subject) do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version, scopes = excluded.scopes, expires_at = excluded.expires_at
       returning id`,
      [tenantId, provider, `subject-${provider}`, provider === "google" ? "ops@brand.example" : "Brand Ops", sealed.ciphertext, sealed.keyVersion, scopes, expiresAt],
    );
    return row!.id;
  });
}
let priorDest: string | null = null;
let priorSeg: string | null = null;
async function addPriorCustomerMatch() {
  const made = await tx([tenantId], async (q) => {
    const s = await q.one<{ id: string }>(`insert into segments (tenant_id, name, kind) values ($1, 'doctor-test segment', 'rule') returning id`, [tenantId]);
    const d = await q.one<{ id: string }>(`insert into sync_destinations (tenant_id, segment_id, platform, status) values ($1,$2,'google_ads','ok') returning id`, [tenantId, s!.id]);
    await q.q(`insert into sync_runs (tenant_id, destination_id, status, uploaded, finished_at) values ($1,$2,'ok',4200, now())`, [tenantId, d!.id]);
    return { seg: s!.id, dest: d!.id };
  });
  priorSeg = made.seg;
  priorDest = made.dest;
}
async function clearPriorCustomerMatch() {
  if (priorDest) await sys(`delete from sync_runs where destination_id = $1`, [priorDest]);
  if (priorDest) await sys(`delete from sync_destinations where id = $1`, [priorDest]);
  if (priorSeg) await sys(`delete from segments where id = $1`, [priorSeg]);
  priorDest = null;
  priorSeg = null;
}
async function clearMetaCredential() {
  await sys(`delete from credentials where tenant_id = $1 and kind = 'meta_ads'`, [tenantId]);
}

/** No check may ever carry a credential, and nothing may look like a stack trace. */
function assertClean(d: Diagnosis, label: string) {
  const blob = JSON.stringify(d);
  for (const s of ALL_SECRETS) lacks(blob, s, `${label}: secret not in the response`);
  lacks(blob, "SuperSecretClientValue", `${label}: client secret fragment`);
  lacks(blob, "RefreshSecret", `${label}: refresh token fragment`);
  lacks(blob, "metaappsecret", `${label}: meta app secret fragment`);
  lacks(blob, "    at ", `${label}: no stack frames`);
  ok(!/\bError:\s/.test(blob), `${label}: no raw "Error:" text`);
  for (const c of d.checks) {
    ok((c.evidence ?? "").length <= 80, `${label}: evidence for ${c.id} stays short`);
    ok(c.state === "pass" || c.fix.length > 0, `${label}: ${c.id} (${c.state}) offers at least one step`);
  }
}

// ───────────────────────── 1. nothing configured ─────────────────────────
section("nothing configured at all");
await deleteApp(agencyId, "google");
await deleteApp(agencyId, "meta");
await clearConnections();
await clearMetaCredential();
await setAds({});
calls.length = 0;
route = () => ({ status: 500, body: { error: "should not be called" } });

let d = await run("google");
eq(d.checks.length, GOOGLE_STEPS.length, "google: full checklist rendered with nothing configured");
eq(find(d, "google.app").state, "fail", "google: missing agency app fails");
has(find(d, "google.app").fix[0], "console.cloud.google.com", "google: first step names the console");
eq(find(d, "google.app").copy?.value, `${ORIGIN}/api/oauth/google/callback`, "google: redirect URI offered for copy-paste");
eq(find(d, "google.login").state, "skip", "google: later checks report not-set-up-yet");
has(find(d, "google.login").detail, "not set up yet", "google: skip wording is plain");
eq(find(d, "google.customer_match_api_eligibility").state, "fail", "google: closed-route check fails for a new setup");
has(find(d, "google.customer_match_api_eligibility").detail, "1 April 2026", "google: closure cites the date");
has(find(d, "google.customer_match_api_eligibility").detail, "not a fault in your setup", "google: closure is not blamed on the user");
eq(d.verdict.readyToSync, false, "google: not ready with nothing configured");
eq(d.verdict.blockedBy, "google.customer_match_api_eligibility", "google: verdict blocked by the closed route");
eq(d.verdict.easierRoute?.href, ROUTES.dataManager.href, "google: verdict points at the Data Manager API");
has(d.verdict.headline, "1 April 2026", "google: verdict headline names the closure date");
eq(calls.length, 0, "google: no platform calls when nothing is configured");
assertClean(d, "google/empty");

d = await run("meta");
eq(d.checks.length, META_STEPS.length, "meta: full checklist rendered with nothing configured");
eq(find(d, "meta.app").state, "fail", "meta: missing agency app fails");
has(find(d, "meta.app").fix[0], "developers.facebook.com", "meta: first step names the console");
eq(find(d, "meta.token").state, "skip", "meta: later checks skip");
eq(d.verdict.blockedBy, "meta.app", "meta: verdict blocked by the missing app");
eq(d.verdict.readyToSync, false, "meta: not ready with nothing configured");
eq(calls.length, 0, "meta: no platform calls when nothing is configured");
assertClean(d, "meta/empty");

// ───────────────────────── 2. google app saved, nobody signed in ─────────────────────────
section("google app saved, no sign-in yet");
await saveApp(agencyId, "google", { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, developer_token: DEV_TOKEN, api_version: "v21" });
calls.length = 0;
d = await run("google");
eq(find(d, "google.app").state, "pass", "google: saved app passes");
eq(find(d, "google.client_id").state, "pass", "google: client id shape accepted");
eq(find(d, "google.client_secret").state, "pass", "google: client secret present");
eq(find(d, "google.redirect_uri").state, "warn", "google: redirect URI unconfirmed before the first sign-in");
has(find(d, "google.redirect_uri").detail, "character for character", "google: redirect warning explains exact matching");
eq(find(d, "google.developer_token").state, "pass", "google: developer token saved");
has(find(d, "google.developer_token").detail, "9 September 2026", "google: developer-token sunset explained");
eq(find(d, "google.login").state, "fail", "google: no sign-in yet fails");
eq(find(d, "google.project_access").state, "skip", "google: project access can only be judged after a sign-in");
has(find(d, "google.project_access").detail, "completed google sign-in", "google: says the token check needs one sign-in first");
eq(calls.length, 0, "google: still no platform calls before a sign-in");
assertClean(d, "google/no-login");

// bad client id shape
await saveApp(agencyId, "google", { client_id: DEV_TOKEN, client_secret: CLIENT_SECRET, developer_token: DEV_TOKEN, api_version: "v21" });
d = await run("google");
eq(find(d, "google.client_id").state, "fail", "google: implausible client id is caught");
has(find(d, "google.client_id").detail, "apps.googleusercontent.com", "google: client id fix shows the expected shape");
assertClean(d, "google/bad-client-id");
await saveApp(agencyId, "google", { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, developer_token: DEV_TOKEN, api_version: "v21" });

// ───────────────────────── 3. refresh-token failure modes ─────────────────────────
section("google refresh-token failure modes");
await addConnection("google", { refresh_token: REFRESH }, "openid email https://www.googleapis.com/auth/adwords");

const tokenRoute = (reply: Reply) => (url: string) => (url.includes("oauth2.googleapis.com/token") ? reply : { status: 500, body: { error: "unexpected" } });

route = tokenRoute({ status: 400, body: { error: "invalid_grant", error_description: `Token has been expired or revoked (${REFRESH})` } });
d = await run("google");
eq(find(d, "google.refresh_token").state, "fail", "invalid_grant fails the refresh check");
has(find(d, "google.refresh_token").detail, "7 days", "invalid_grant explains the 7-day Testing-mode expiry");
has(find(d, "google.refresh_token").fix.join(" "), "Publish app", "invalid_grant tells them to publish the consent screen");
eq(find(d, "google.refresh_token").evidence, "HTTP 400 · invalid_grant", "invalid_grant evidence is status + code only");
eq(find(d, "google.login").state, "pass", "a sign-in exists even though the token is dead");
eq(find(d, "google.redirect_uri").state, "pass", "a completed sign-in proves the redirect URI matched");
assertClean(d, "google/invalid_grant");

route = tokenRoute({ status: 401, body: { error: "invalid_client", error_description: `The OAuth client was not found: secret ${CLIENT_SECRET}` } });
d = await run("google");
eq(find(d, "google.refresh_token").state, "fail", "invalid_client fails the refresh check");
has(find(d, "google.refresh_token").detail, "client secret", "invalid_client blames the client secret");
assertClean(d, "google/invalid_client");

route = tokenRoute({ status: 400, body: { error: "unauthorized_client" } });
d = await run("google");
has(find(d, "google.refresh_token").detail, "wrong kind", "unauthorized_client explains the wrong client type");
has(find(d, "google.refresh_token").fix.join(" "), "Web application", "unauthorized_client fix names Web application");
assertClean(d, "google/unauthorized_client");

// scope missing
await clearConnections();
await addConnection("google", { refresh_token: REFRESH }, "openid email");
route = (url) => {
  if (url.includes("oauth2.googleapis.com/token")) return { status: 200, body: { access_token: ACCESS, scope: "openid email" } };
  if (url.includes("listAccessibleCustomers")) return { status: 200, body: { resourceNames: [`customers/${CID}`] } };
  return { status: 200, body: {} };
};
d = await run("google");
eq(find(d, "google.scope").state, "fail", "missing adwords scope fails");
has(find(d, "google.scope").fix.join(" "), "myaccount.google.com/permissions", "scope fix tells them to revoke and retry");
assertClean(d, "google/no-scope");
await clearConnections();
await addConnection("google", { refresh_token: REFRESH }, "openid email https://www.googleapis.com/auth/adwords");

// ───────────────────────── 4. cloud project access level ─────────────────────────
section("google Cloud project access level");
const gOk = { status: 200, body: { access_token: ACCESS, scope: "openid email https://www.googleapis.com/auth/adwords" } };

route = (url) => {
  if (url.includes("oauth2.googleapis.com/token")) return gOk;
  if (url.includes("listAccessibleCustomers"))
    return { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "The developer token is not approved", details: [{ errors: [{ message: "Developer token is not approved", errorCode: { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" } }] }] } } };
  return { status: 200, body: {} };
};
await addPriorCustomerMatch(); // take the April-2026 closure out of the way
d = await run("google");
eq(find(d, "google.customer_match_api_eligibility").state, "pass", "a prior successful upload clears the closed-route check");
eq(find(d, "google.project_access").state, "fail", "DEVELOPER_TOKEN_NOT_APPROVED fails the project-access check");
has(find(d, "google.project_access").title, "Cloud project", "the check is framed as the Cloud project's access level");
has(find(d, "google.project_access").detail, "cloud project", "detail explains access now belongs to the project");
has(find(d, "google.project_access").fix.join(" "), "brand verification", "fix mentions brand verification");
has(find(d, "google.project_access").fix.join(" "), "Basic access", "fix mentions applying for Basic access");
lacks(find(d, "google.project_access").fix.join(" "), "Apply for Basic Access and fill in the form", "fix no longer tells them to apply for a token");
eq(d.verdict.blocked, true, "unapproved project blocks the verdict");
eq(d.verdict.easierRoute?.href, ROUTES.windsor.href, "unapproved project offers Windsor as the easier route");
has(d.verdict.nextAction, "somebody else", "verdict says the wait is on someone else");
assertClean(d, "google/project-not-approved");

route = (url) => {
  if (url.includes("oauth2.googleapis.com/token")) return gOk;
  if (url.includes("listAccessibleCustomers")) return { status: 403, body: { error: { message: "Your developer token can only be used with test accounts" } } };
  return { status: 200, body: {} };
};
d = await run("google");
eq(find(d, "google.project_access").state, "fail", "test-account-only fails the project-access check");
has(find(d, "google.project_access").detail, "test access", "test-account-only names the Test access level");
assertClean(d, "google/test-only");

// ───────────────────────── 5. account selection ─────────────────────────
section("google account selection");
const searchBody = (url: string, init: RequestInit | undefined) => String(init?.body ?? "");
const gBase = (extra: (url: string, init?: RequestInit) => Reply | null) => (url: string, init?: RequestInit) => {
  if (url.includes("oauth2.googleapis.com/token")) return gOk;
  if (url.includes("listAccessibleCustomers")) return { status: 200, body: { resourceNames: [`customers/${CID}`] } };
  return extra(url, init) ?? { status: 200, body: {} };
};

await setAds({});
route = gBase(() => null);
d = await run("google");
eq(find(d, "google.account").state, "fail", "no chosen account fails");
has(find(d, "google.account").fix.join(" "), "account picker", "account fix points at the picker");
eq(find(d, "google.customer_match").state, "skip", "customer match is skipped until an account is chosen");
assertClean(d, "google/no-account");

// manager account chosen
await setAds({ google: { source: "oauth", customerId: CID, accountName: "Voltra MCC" } });
route = gBase((url, init) =>
  url.includes("googleAds:search") && searchBody(url, init).includes("FROM customer")
    ? { status: 200, body: { results: [{ customer: { id: CID, descriptiveName: "Voltra MCC", manager: true, status: "ENABLED" } }] } }
    : null,
);
d = await run("google");
eq(find(d, "google.account").state, "fail", "a manager account is rejected");
has(find(d, "google.account").detail, "manager", "manager rejection is explained");
has(find(d, "google.account").fix.join(" "), "client account", "manager fix says to pick a client account");
assertClean(d, "google/manager");

// unreachable customer → USER_PERMISSION_DENIED, no MCC set
await setAds({ google: { source: "oauth", customerId: "5556667778" } });
route = gBase((url) =>
  url.includes("googleAds:search")
    ? { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", details: [{ errors: [{ message: "User doesn't have permission to access customer", errorCode: { authorizationError: "USER_PERMISSION_DENIED" } }] }] } } }
    : null,
);
d = await run("google");
eq(find(d, "google.account").state, "fail", "an unreachable customer fails");
has(find(d, "google.account").fix.join(" "), "Manager (MCC) ID", "unreachable customer suggests the manager id");
assertClean(d, "google/unreachable");

// reachable + customer match not allowlisted
await setAds({ google: { source: "oauth", customerId: CID, loginCustomerId: MCC, accountName: "Voltra Retail" } });
route = gBase((url, init) => {
  if (!url.includes("googleAds:search")) return null;
  const q = searchBody(url, init);
  if (q.includes("FROM customer")) return { status: 200, body: { results: [{ customer: { id: CID, descriptiveName: "Voltra Retail", manager: false, status: "ENABLED" } }] } };
  return { status: 403, body: { error: { details: [{ errors: [{ message: "Customer is not allowlisted for Customer Match", errorCode: { userListError: "CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH" } }] }] } } };
});
d = await run("google");
eq(find(d, "google.account").state, "pass", "reachable account through a manager passes");
has(find(d, "google.account").detail, "manager", "account detail mentions the manager path");
eq(find(d, "google.customer_match").state, "fail", "not-allowlisted fails the Customer Match check");
has(find(d, "google.customer_match").fix.join(" "), "Audience manager", "customer match fix points at Audience manager");
assertClean(d, "google/not-allowlisted");

// everything fine
route = gBase((url, init) => {
  if (!url.includes("googleAds:search")) return null;
  const q = searchBody(url, init);
  if (q.includes("FROM customer")) return { status: 200, body: { results: [{ customer: { id: CID, descriptiveName: "Voltra Retail", manager: false, status: "ENABLED" } }] } };
  return { status: 200, body: { results: [] } };
});
d = await run("google");
eq(d.verdict.readyToSync, true, "a complete, previously-uploading Google setup is ready");
has(d.verdict.headline, "ready to sync", "ready verdict says so");
eq(d.verdict.easierRoute, null, "a ready setup isn't pushed to another route");
eq(find(d, "google.api_version").state, "pass", "pinned API version that answers passes");
assertClean(d, "google/ready");

// API version drift
await saveApp(agencyId, "google", { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, developer_token: DEV_TOKEN, api_version: "v19" });
route = (url, init) => {
  if (url.includes("oauth2.googleapis.com/token")) return gOk;
  if (url.includes("/v19/")) return { status: 404, body: { error: { message: "Requested entity was not found." } } };
  if (url.includes("listAccessibleCustomers")) return { status: 200, body: { resourceNames: [`customers/${CID}`] } };
  const q = searchBody(url, init);
  if (q.includes("FROM customer")) return { status: 200, body: { results: [{ customer: { id: CID, descriptiveName: "Voltra Retail", manager: false, status: "ENABLED" } }] } };
  return { status: 200, body: { results: [] } };
};
d = await run("google");
eq(find(d, "google.api_version").state, "warn", "a sunset API version warns");
has(find(d, "google.api_version").detail, "v19", "version warning names the dead version");
has(find(d, "google.api_version").fix.join(" "), "Nothing to do", "version warning says it self-heals");
assertClean(d, "google/version-drift");
await saveApp(agencyId, "google", { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, developer_token: DEV_TOKEN, api_version: "v21" });

// closure dominates even when every OAuth check passes
section("google closure dominates a perfect OAuth setup");
await clearPriorCustomerMatch();
route = gBase((url, init) => {
  if (!url.includes("googleAds:search")) return null;
  return searchBody(url, init).includes("FROM customer")
    ? { status: 200, body: { results: [{ customer: { id: CID, descriptiveName: "Voltra Retail", manager: false, status: "ENABLED" } }] } }
    : { status: 200, body: { results: [] } };
});
d = await run("google");
eq(d.verdict.readyToSync, false, "a perfect OAuth setup is still not ready for the closed Ads API route");
eq(d.verdict.blockedBy, "google.customer_match_api_eligibility", "the closure is what blocks it");
has(d.verdict.nextAction, "Data Manager API", "verdict names the Data Manager API");
has(d.verdict.nextAction, "file export", "verdict names the file export");
has(d.verdict.nextAction, "nothing here is your mistake", "verdict reassures when OAuth itself is clean");
eq(find(d, "google.refresh_token").state, "pass", "the OAuth chain still reports as working");
assertClean(d, "google/closed-but-clean");

// ───────────────────────── 6. meta ─────────────────────────
section("meta");
await saveApp(agencyId, "meta", { app_id: META_APP_ID, app_secret: META_SECRET, graph_version: "v23.0" });
await addConnection("meta", { access_token: META_TOKEN }, "ads_management,ads_read", null);
await setAds({ meta: { source: "oauth", adAccountId: "act_5550001112", accountName: "Voltra Meta" } });

type MetaOpts = { perms?: Reply; debug?: Reply; account?: Reply; audiences?: Reply; me?: Reply };
const metaRoute = (o: MetaOpts) => (url: string) => {
  if (url.includes("/me/permissions")) return o.perms ?? { status: 200, body: { data: [{ permission: "ads_management", status: "granted" }, { permission: "ads_read", status: "granted" }] } };
  if (url.includes("/debug_token")) return o.debug ?? { status: 200, body: { data: { app_id: META_APP_ID, type: "SYSTEM_USER", is_valid: true, expires_at: 0, data_access_expires_at: 0, scopes: ["ads_management"] } } };
  if (url.includes("/customaudiences")) return o.audiences ?? { status: 200, body: { data: [] } };
  if (/\/act_\d+\?/.test(url)) return o.account ?? { status: 200, body: { id: "act_5550001112", name: "Voltra Meta", account_status: 1, currency: "INR" } };
  if (url.includes("/me?fields=id")) return o.me ?? { status: 200, body: { id: "17841400000" } };
  return { status: 200, body: {} };
};

route = metaRoute({});
d = await run("meta");
eq(d.verdict.readyToSync, true, "a complete Meta setup is ready");
eq(find(d, "meta.permissions").state, "pass", "granted ads_management passes outright");
lacks(find(d, "meta.permissions").detail + find(d, "meta.permissions").fix.join(" "), "App Review", "a granted permission never mentions App Review");
lacks(find(d, "meta.permissions").detail, "Advanced Access", "a granted permission never mentions Advanced Access");
eq(find(d, "meta.token_expiry").state, "pass", "a system-user token passes the expiry check");
has(find(d, "meta.token_expiry").detail, "doesn't expire", "a system-user token is reported as non-expiring");
eq(find(d, "meta.redirect_uri").state, "pass", "a completed Facebook login proves the redirect URI");
eq(find(d, "meta.custom_audience_tos").state, "pass", "readable custom audiences pass the terms check");
eq(find(d, "meta.graph_version").state, "pass", "pinned graph version that answers passes");
assertClean(d, "meta/ready");

// ads_management declined
route = metaRoute({
  perms: { status: 200, body: { data: [{ permission: "ads_read", status: "granted" }, { permission: "ads_management", status: "declined" }] } },
  debug: { status: 200, body: { data: { app_id: META_APP_ID, type: "USER", is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 45 * 86400, data_access_expires_at: Math.floor(Date.now() / 1000) + 80 * 86400, scopes: ["ads_read"] } } },
});
d = await run("meta");
eq(find(d, "meta.permissions").state, "fail", "a declined ads_management fails");
has(find(d, "meta.permissions").detail, "no role on the ad account's business", "missing permission blames the missing business role first");
has(find(d, "meta.permissions").fix[0], "business.facebook.com", "missing permission fix starts in Business settings");
has(find(d, "meta.permissions").fix.join(" "), "rate limits", "App Review is explained as a rate-limit matter only");
// Meta's file-export link must open the Meta card, not Google's (they hash phone numbers differently).
eq(d.verdict.easierRoute?.href, ROUTES.fileExportMeta.href, "a missing ads_management offers the Meta file export");
eq(d.verdict.readyToSync, false, "a missing ads_management is not ready");
assertClean(d, "meta/declined");

// token expiring soon
route = metaRoute({
  debug: { status: 200, body: { data: { app_id: META_APP_ID, type: "USER", is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 5 * 86400, data_access_expires_at: Math.floor(Date.now() / 1000) + 40 * 86400, scopes: ["ads_management"] } } },
});
d = await run("meta");
eq(find(d, "meta.token_expiry").state, "warn", "a token expiring in 5 days warns");
has(find(d, "meta.token_expiry").detail, "expires on", "expiry is given as a date");
has(find(d, "meta.token_expiry").detail, "user token", "the token type is named");
has(find(d, "meta.token_expiry").fix.join(" "), "system user", "expiry fix offers a system-user token");
assertClean(d, "meta/expiring");

// token reported invalid
route = metaRoute({ debug: { status: 200, body: { data: { app_id: META_APP_ID, type: "USER", is_valid: false, expires_at: 1, error: { code: 190, subcode: 463, message: "Session has expired" } } } } });
d = await run("meta");
eq(find(d, "meta.token_expiry").state, "fail", "an invalid token fails the expiry check");
assertClean(d, "meta/invalid-token");

// dead token at /me
route = metaRoute({ me: { status: 400, body: { error: { message: `Error validating access token: ${META_TOKEN}`, code: 190, error_subcode: 460 } } } });
d = await run("meta");
eq(find(d, "meta.permissions").state, "fail", "a rejected token fails at the permission stage");
has(find(d, "meta.permissions").detail, "password", "subcode 460 is explained as a password change");
assertClean(d, "meta/dead-token");

// ad account disabled
route = metaRoute({ account: { status: 200, body: { id: "act_5550001112", name: "Voltra Meta", account_status: 2, currency: "INR" } } });
d = await run("meta");
eq(find(d, "meta.ad_account").state, "fail", "a disabled ad account fails");
has(find(d, "meta.ad_account").detail, "disabled", "the account status is named in words");
assertClean(d, "meta/account-disabled");

// ad account unreachable → code 200
route = metaRoute({ account: { status: 403, body: { error: { message: "Ad account owner has NOT grant ads_management permission", code: 200, error_subcode: 0 } } } });
d = await run("meta");
eq(find(d, "meta.ad_account").state, "fail", "an ad account the token can't see fails");
has(find(d, "meta.ad_account").fix.join(" "), "Manage campaigns", "code 200 fix names the Manage campaigns task");
assertClean(d, "meta/account-403");

// custom audience terms
for (const sub of [1870034, 1870090]) {
  route = metaRoute({ audiences: { status: 400, body: { error: { message: "Custom Audience Terms of Service has not been accepted", code: 2650, error_subcode: sub } } } });
  d = await run("meta");
  eq(find(d, "meta.custom_audience_tos").state, "fail", `subcode ${sub} fails the terms check`);
  has(find(d, "meta.custom_audience_tos").fix[0], "business.facebook.com/ads/manage/customaudiences/tos", `subcode ${sub} fix links the terms page`);
  has(find(d, "meta.custom_audience_tos").detail, "one click", `subcode ${sub} says it's a one-click fix`);
  eq(find(d, "meta.custom_audience_tos").docsUrl, "https://business.facebook.com/ads/manage/customaudiences/tos", `subcode ${sub} carries the ToS link`);
  assertClean(d, `meta/tos-${sub}`);
}

// rate limit
route = metaRoute({ audiences: { status: 400, body: { error: { message: "User request limit reached", code: 17 } } } });
d = await run("meta");
has(find(d, "meta.custom_audience_tos").detail, "rate-limit", "code 17 is explained as a rate limit");
assertClean(d, "meta/rate-limit");

// manual system-user token only, no OAuth login
section("meta with only a manual system-user token");
await clearConnections();
await setAds({});
await tx([tenantId], async (q) => {
  const sealed = await sealForTenant(q, tenantId, { access_token: META_TOKEN, ad_account_id: "act_5550001112", api_version: "v23.0" });
  await q.q(
    `insert into credentials (tenant_id, kind, ciphertext, key_version, meta, hint, status)
     values ($1,'meta_ads',$2,$3,'{}'::jsonb,'••••1234','untested')`,
    [tenantId, sealed.ciphertext, sealed.keyVersion],
  );
});
route = metaRoute({});
d = await run("meta");
eq(find(d, "meta.token").state, "pass", "a manual system-user token satisfies the token check");
has(find(d, "meta.token").detail, "system-user token in Settings", "the token check says which source is in use");
eq(find(d, "meta.redirect_uri").state, "warn", "with no completed login the redirect URI stays unconfirmed");
eq(find(d, "meta.ad_account").state, "pass", "the ad account from the manual credential is used");
assertClean(d, "meta/manual");
await clearMetaCredential();

// ───────────────────────── 7. redirect URI differ ─────────────────────────
section("redirect URI differ");
const EXPECTED = `${ORIGIN}/api/oauth/google/callback`;
let r = diffRedirectUri("google", EXPECTED, EXPECTED);
eq(r.match, "exact", "identical values are exact");
has(r.note, "not your problem", "exact match says so plainly");

r = diffRedirectUri("google", EXPECTED, `${EXPECTED}/`);
eq(r.match, "different", "a trailing slash is a real difference");
eq(r.issues[0].code, "trailing_slash", "trailing slash is named");
has(r.issues[0].detail, "number one cause", "trailing slash explains how common it is");
ok(r.diff.some((o) => o.op === "add" && o.text === "/"), "the diff marks the extra slash as added");
eq(r.corrected, EXPECTED, "the corrected value is what Audience+ sends");

r = diffRedirectUri("google", EXPECTED, EXPECTED.replace("https://", "http://"));
eq(r.match, "different", "http vs https is a real difference");
eq(r.issues.some((i) => i.code === "scheme"), true, "scheme difference is named");

r = diffRedirectUri("google", "http://localhost:4960/api/oauth/google/callback", "http://localhost:3000/api/oauth/google/callback");
eq(r.issues.some((i) => i.code === "port"), true, "a wrong port is caught");
has(r.issues.find((i) => i.code === "port")!.detail, "4960", "the port issue names the right port");

r = diffRedirectUri("google", EXPECTED, `${ORIGIN}/api/oauth/google/Callback`);
eq(r.issues.some((i) => i.code === "path"), true, "a path difference (case included) is caught");

r = diffRedirectUri("google", EXPECTED, `https://AUDIENCE.EXAMPLE.COM/api/oauth/google/callback`);
eq(r.match, "equivalent", "an uppercase host is the same registration");
eq(r.issues.some((i) => i.code === "host_case" && i.equivalent), true, "uppercase host is flagged as accepted");

r = diffRedirectUri("google", EXPECTED, `https://audience.example.com:443/api/oauth/google/callback`);
eq(r.match, "equivalent", "an explicit default port is the same registration");
eq(r.issues.some((i) => i.code === "default_port"), true, "the explicit default port is named");

r = diffRedirectUri("meta", EXPECTED, `${EXPECTED}?state=1`);
eq(r.issues.some((i) => i.code === "query"), true, "a query string is rejected");
r = diffRedirectUri("meta", EXPECTED, `${EXPECTED}#x`);
eq(r.issues.some((i) => i.code === "fragment"), true, "a fragment is rejected");

r = diffRedirectUri("meta", EXPECTED, `  ${EXPECTED}  `);
eq(r.match, "exact", "surrounding whitespace still matches");
eq(r.issues.some((i) => i.code === "whitespace" && i.equivalent), true, "whitespace is flagged but accepted");

r = diffRedirectUri("meta", EXPECTED, "");
eq(r.match, "different", "an empty registered value is a difference");
eq(r.issues[0].code, "empty", "empty input is named");
r = diffRedirectUri("meta", EXPECTED, "audience.example.com/api/oauth/meta/callback");
eq(r.issues.some((i) => i.code === "unparseable"), true, "a value without a scheme is unparseable");

r = diffRedirectUri("meta", EXPECTED, `https://www.audience.example.com/api/oauth/google/callback`);
eq(r.issues.some((i) => i.code === "host"), true, "a www host is a different host");
has(r.where, "Valid OAuth Redirect URIs", "meta's where-to-paste names the Facebook Login field");
ok(charDiff("abc", "abd").filter((o) => o.op !== "same").length === 2, "charDiff reports one deletion and one addition");

// ───────────────────────── 8. dictionary ─────────────────────────
section("error dictionary");
for (const key of [
  "invalid_grant",
  "invalid_client",
  "redirect_uri_mismatch",
  "access_denied",
  "admin_policy_enforced",
  "DEVELOPER_TOKEN_NOT_APPROVED",
  "CUSTOMER_NOT_ENABLED",
  "USER_PERMISSION_DENIED",
  "CUSTOMER_NOT_ALLOWLISTED_FOR_CUSTOMER_MATCH",
  "CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE",
  "DATA_MANAGER_API_NOT_ENABLED",
  "190",
  "190/458",
  "190/460",
  "190/463",
  "190/467",
  "200",
  "10",
  "17",
  "80004",
  "1870034",
  "1870090",
  "uri_blocked",
]) {
  const e = ERROR_DICTIONARY[key];
  ok(!!e, `dictionary has ${key}`);
  if (!e) continue;
  ok(e.means.length > 40 && e.means.trim().endsWith("."), `${key}: means is one full sentence`);
  ok(e.fix.length >= 3, `${key}: fix has a real click-path`);
  ok("easierRoute" in e, `${key}: says whether an easier route avoids it`);
}
eq(dictionaryEntries().length, Object.keys(ERROR_DICTIONARY).length, "dictionaryEntries covers the whole map");
eq(googleError("… errorCode: DEVELOPER_TOKEN_NOT_APPROVED …")?.id, "DEVELOPER_TOKEN_NOT_APPROVED", "googleError finds an Ads API code");
eq(googleError('{"error":"invalid_grant"}')?.id, "invalid_grant", "googleError finds an OAuth code");
eq(googleError("Customer Match requests now fail unless the project previously sent them")?.id, "CUSTOMER_MATCH_PROJECT_NOT_ELIGIBLE", "googleError recognises the April 2026 closure");
eq(googleError("Data Manager API has not been used in project 123 before or it is not enabled")?.id, "DATA_MANAGER_API_NOT_ENABLED", "googleError recognises a disabled Data Manager API");
eq(googleError("something entirely unrelated"), null, "googleError doesn't guess");
eq(metaError({ code: 190, error_subcode: 463 })?.id, "190/463", "metaError prefers the subcode entry");
eq(metaError({ code: 2650, error_subcode: 1870034 })?.id, "1870034", "metaError maps the terms subcode");
eq(metaError({ code: 190 })?.id, "190", "metaError falls back to the code");
eq(metaError({ message: "URL blocked: This redirect failed" })?.id, "uri_blocked", "metaError recognises URL blocked");
eq(metaError(null), null, "metaError handles nothing");

// ───────────────────────── 9. the runner never throws ─────────────────────────
section("resilience");
await addConnection("google", { refresh_token: REFRESH }, "openid email https://www.googleapis.com/auth/adwords");
await addConnection("meta", { access_token: META_TOKEN }, "ads_management");
route = () => {
  throw new Error(`network exploded with ${ACCESS}`);
};
d = await run("google");
ok(d.checks.length === GOOGLE_STEPS.length, "a thrown transport error still returns the full checklist");
eq(find(d, "google.refresh_token").state, "fail", "an unreachable Google is reported, not thrown");
has(find(d, "google.refresh_token").detail, "couldn't be reached", "unreachable is explained in plain words");
assertClean(d, "google/transport");
d = await run("meta");
ok(d.checks.length === META_STEPS.length, "meta also survives a transport failure");
assertClean(d, "meta/transport");

d = await diagnose("google", { tenantId, agencyId: null, origin: ORIGIN });
eq(d.checks.length, GOOGLE_STEPS.length, "a brand with no agency still renders a checklist");
eq(find(d, "google.app").state, "skip", "no-agency renders as not-set-up-yet");

// ───────────────────────── cleanup ─────────────────────────
await clearPriorCustomerMatch();
await clearConnections();
await clearMetaCredential();
await deleteApp(agencyId, "google");
await deleteApp(agencyId, "meta");
await setAds({});
globalThis.fetch = realFetch;

console.log(`\n${passed} assertions passed, ${failures.length} failed`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);
