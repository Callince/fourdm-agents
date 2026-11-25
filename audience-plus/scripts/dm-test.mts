/**
 * Google Data Manager route — everything against a mocked fetch. No network, no real key.
 *
 *   AUDIENCE_DATA_DIR=<a copy of the template db> node --conditions=react-server --import tsx scripts/dm-test.mts
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sys, tx } from "@/server/db";
import { runSync } from "@/server/adsync/run";
import { listDestinations } from "@/server/adsync/destinations";
import { buildAudience, sha256 } from "@/server/adsync/identifiers";
import {
  DM_BATCH,
  DM_INGEST,
  DM_MIN_TARGETABLE,
  DM_REMOVE,
  dmMember,
  dmStatus,
  eligibleIdentities,
  ingestBody,
  removeBody,
  saveDmConfig,
  saveDmKey,
  syntheticMembers,
  testDataManager,
  warningLines,
} from "@/server/adsync/google-dm";
import { buildAssertion, clearTokenCache, maskServiceEmail, parseServiceAccountKey, serviceAccountToken } from "@/server/adsync/gauth";
import { RequestLog } from "@/server/adsync/http";

let pass = 0;
const ok = (m: string) => {
  pass++;
  console.log("  ✓", m);
};
const section = (n: string) => console.log(`\n${n}`);

// ── a throwaway RSA key, generated here; nothing real is ever used ──
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const KEY_JSON = JSON.stringify({
  type: "service_account",
  project_id: "voltra-audience-sync",
  private_key_id: "kid-123",
  private_key: PRIVATE_PEM,
  client_email: "audience-plus-sync@voltra-audience-sync.iam.gserviceaccount.com",
  client_id: "1122334455",
  token_uri: "https://oauth2.googleapis.com/token",
});
const SA_EMAIL = "audience-plus-sync@voltra-audience-sync.iam.gserviceaccount.com";

const t = (await sys<{ id: string }>(`select id from tenants limit 1`))[0].id;

// ── segment of everyone who converted (so there are identities to hash) ──
const seg = await tx([t], async (q) => {
  const s = await q.one<{ id: string }>(`insert into segments (tenant_id, name, kind, definition) values ($1,'DM test: identified','rule','{}') returning id`, [t]);
  await q.q(`insert into segment_members (tenant_id, segment_id, anon_id) select $1, $2, anon_id from leads where tenant_id = $1 and anon_id is not null on conflict do nothing`, [t, s!.id]);
  return s!.id;
});
const destId = (await tx([t], (q) => q.one<{ id: string }>(`insert into sync_destinations (tenant_id, segment_id, platform) values ($1,$2,'google_ads') returning id`, [t, seg])))!.id;
const rawPii = await tx([t], (q) => q.q<{ email: string | null; phone: string | null }>(`select email, phone from identities where tenant_id = $1`, [t]));

// ───────────────────────── fetch mock ─────────────────────────

type Call = { url: string; method: string; body: string; headers: Record<string, string> };
const calls: Call[] = [];
const responses: Record<string, unknown>[] = []; // everything the server code ever received
type Plan = { status?: number; json?: unknown };
let tokenPlan: Plan = { json: { access_token: "ya29.mock-token-1", expires_in: 3600 } };
let ingestPlan: Plan = { json: { requestId: "req-ingest-1" } };
const removePlan: Plan = { json: { requestId: "req-remove-1" } };
let tokenMints = 0;

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = String(input);
  const body = typeof init.body === "string" ? init.body : init.body ? String(init.body) : "";
  calls.push({ url, method: init.method ?? "GET", body, headers: (init.headers ?? {}) as Record<string, string> });
  const pick = (): Plan => {
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      tokenMints++;
      return tokenPlan;
    }
    if (url === DM_INGEST) return ingestPlan;
    if (url === DM_REMOVE) return removePlan;
    return { status: 404, json: { error: { code: 404, status: "NOT_FOUND", message: `unmocked ${url}` } } };
  };
  const p = pick();
  const json = p.json ?? {};
  responses.push(json as Record<string, unknown>);
  return new Response(JSON.stringify(json), { status: p.status ?? 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const lastTo = (u: string) => [...calls].reverse().find((c) => c.url === u)!;
const allTo = (u: string) => calls.filter((c) => c.url === u);
/** Everything that ever crossed the wire, plus everything we ever returned to a caller. */
const wire = () => calls.map((c) => `${c.url} ${c.body} ${JSON.stringify(c.headers)}`).join("\n");

// ───────────────────────── 1. key parsing + masking ─────────────────────────

section("1. Service-account key validation");
const key = parseServiceAccountKey(KEY_JSON);
assert.equal(key.client_email, SA_EMAIL);
assert.equal(key.project_id, "voltra-audience-sync");
ok("a well-formed key parses");

for (const [label, bad, expect] of [
  ["not JSON", "hello", /isn't valid JSON/],
  ["a user credential", JSON.stringify({ type: "authorized_user", refresh_token: "1//x" }), /not a service account/],
  ["missing private_key", JSON.stringify({ type: "service_account", project_id: "p", client_email: SA_EMAIL }), /missing: private_key/],
  ["a non-service-account address", JSON.stringify({ type: "service_account", project_id: "p", client_email: "me@gmail.com", private_key: PRIVATE_PEM }), /doesn't look like a service account/],
  ["a mangled PEM", JSON.stringify({ type: "service_account", project_id: "p", client_email: SA_EMAIL, private_key: "not a pem" }), /isn't a PEM private key/],
  ["empty", "   ", /No service-account key was pasted/],
] as const) {
  assert.throws(() => parseServiceAccountKey(bad), expect, label);
  let hint = "";
  try {
    parseServiceAccountKey(bad);
  } catch (e) {
    hint = (e as { hint?: string }).hint ?? "";
  }
  assert.ok(hint.length > 20, `${label} rejection carries a what-to-do-next hint`);
}
ok("six malformed keys are each refused with a next step");

assert.equal(maskServiceEmail(SA_EMAIL), "a••••nc@voltra-audience-sync.iam.gserviceaccount.com");
assert.ok(!maskServiceEmail(SA_EMAIL)!.includes("audience-plus-sync"), "local part masked");
ok(`client_email masks to ${maskServiceEmail(SA_EMAIL)}`);

// escaped newlines in a pasted key are repaired
const escaped = JSON.parse(KEY_JSON) as Record<string, string>;
escaped.private_key = PRIVATE_PEM.replace(/\n/g, "\\n");
assert.equal(parseServiceAccountKey(JSON.stringify(escaped)).private_key, PRIVATE_PEM);
ok("a key whose newlines became \\n is repaired, not rejected");

// ───────────────────────── 2. the JWT assertion ─────────────────────────

section("2. RS256 JWT assertion");
const NOW = 1_800_000_000;
const jwt = buildAssertion(key, "https://www.googleapis.com/auth/datamanager", NOW);
const [h64, c64, s64] = jwt.split(".");
const header = JSON.parse(Buffer.from(h64, "base64url").toString("utf8"));
const claims = JSON.parse(Buffer.from(c64, "base64url").toString("utf8"));
assert.deepEqual(header, { alg: "RS256", typ: "JWT", kid: "kid-123" });
assert.equal(claims.iss, SA_EMAIL);
assert.equal(claims.scope, "https://www.googleapis.com/auth/datamanager");
assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
assert.equal(claims.iat, NOW);
assert.equal(claims.exp, NOW + 3600);
ok("header is RS256+kid; claims carry the right iss / scope / aud / iat / exp (1 hour)");

assert.ok(
  crypto.createVerify("RSA-SHA256").update(`${h64}.${c64}`).verify(publicKey, Buffer.from(s64, "base64url")),
  "signature verifies against the test key's public half",
);
ok("the signature verifies with the matching public key");
assert.ok(!crypto.createVerify("RSA-SHA256").update(`${h64}.${c64}x`).verify(publicKey, Buffer.from(s64, "base64url")), "tampered input fails");
ok("a tampered signing input fails verification");

// ───────────────────────── 3. token caching + refresh ─────────────────────────

section("3. Access-token cache and refresh");
clearTokenCache();
tokenMints = 0;
const log = new RequestLog();
const a1 = await serviceAccountToken(log, key);
const a2 = await serviceAccountToken(log, key);
assert.equal(a1, "ya29.mock-token-1");
assert.equal(a2, a1);
assert.equal(tokenMints, 1, "second call reused the cache");
ok("two calls, one token request");

// Google says it expires in 4 minutes → inside the 5-minute skew, so we must re-mint.
clearTokenCache();
tokenPlan = { json: { access_token: "ya29.short", expires_in: 240 } };
tokenMints = 0;
await serviceAccountToken(log, key);
tokenPlan = { json: { access_token: "ya29.fresh", expires_in: 3600 } };
const a3 = await serviceAccountToken(log, key);
assert.equal(a3, "ya29.fresh");
assert.equal(tokenMints, 2, "a token inside the 5-minute skew is refreshed");
ok("a token expiring in 4 minutes is refreshed, not reused");

// the assertion travels in the form body and never reaches the request log
assert.ok(log.entries.every((e) => !e.url.includes("assertion") && !(e.error ?? "").includes("BEGIN")), "no assertion in the log");
ok("the signed assertion never appears in the request log");

// a rejected key is explained, not dumped
tokenPlan = { status: 400, json: { error: "invalid_grant", error_description: "Invalid JWT: iat is too far in the past" } };
clearTokenCache();
await assert.rejects(() => serviceAccountToken(new RequestLog(), key), /out of time/);
tokenPlan = { status: 400, json: { error: "invalid_grant", error_description: "Account has been deleted" } };
clearTokenCache();
await assert.rejects(() => serviceAccountToken(new RequestLog(), key), /rejected the service-account key/);
tokenPlan = { json: { access_token: "ya29.mock-token-1", expires_in: 3600 } };
clearTokenCache();
ok("clock skew and a deleted key get different, plain-language explanations");

// ───────────────────────── 4. request shapes ─────────────────────────

section("4. REST request shapes");
const cfg = { operatingAccountId: "1234567890", loginAccountId: "9876543210", audienceId: "556677" };
const sample = ingestBody(cfg, syntheticMembers("composite"), { validateOnly: true, termsAccepted: true });
assert.deepEqual(sample.destinations, [
  { operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, loginAccount: { accountType: "GOOGLE_ADS", accountId: "9876543210" }, productDestinationId: "556677" },
]);
assert.equal(sample.encoding, "HEX");
assert.deepEqual(sample.consent, { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" });
assert.deepEqual(sample.termsOfService, { customerMatchTermsOfServiceStatus: "ACCEPTED" });
assert.equal(sample.validateOnly, true);
assert.equal(sample.audienceMembers.length, 2);
type WireMember = { compositeData?: { userData: { userIdentifiers: { emailAddress?: string; phoneNumber?: string }[] } }; userData?: { userIdentifiers: { emailAddress?: string; phoneNumber?: string }[] }; consent?: Record<string, string> };
const idsOf = (m: WireMember) => (m.compositeData?.userData ?? m.userData!).userIdentifiers.map((u) => u.emailAddress ?? u.phoneNumber!);
assert.ok(idsOf(sample.audienceMembers[0] as WireMember).every((v) => /^[a-f0-9]{64}$/.test(v)));
ok("ingest body matches the documented shape (destinations / HEX / consent / ToS / validateOnly)");

// no manager account → no loginAccount key at all
assert.ok(!("loginAccount" in ingestBody({ ...cfg, loginAccountId: null }, [], { termsAccepted: true }).destinations[0]));
ok("loginAccount is omitted entirely when there is no manager account");

// ToS gate: the field is only present once acknowledged
assert.ok(!("termsOfService" in ingestBody(cfg, [], { termsAccepted: false })));
ok("termsOfService is absent until the acknowledgement is ticked");

// remove takes neither consent nor termsOfService
const rem = removeBody(cfg, [dmMember({ email: sha256("a@b.co") }, null)]);
assert.ok(!("consent" in rem) && !("termsOfService" in rem), "remove carries no consent/ToS");
assert.ok(!("consent" in rem.audienceMembers[0]), "removed members carry no consent either");
ok("audienceMembers:remove omits consent and termsOfService, per the reference");

// consent mapping, both ways
assert.deepEqual(dmMember({ email: sha256("x@y.co") }, { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" }).consent, {
  adUserData: "CONSENT_GRANTED",
  adPersonalization: "CONSENT_GRANTED",
});
assert.deepEqual(dmMember({ email: sha256("x@y.co") }, { adUserData: "CONSENT_DENIED", adPersonalization: "CONSENT_DENIED" }).consent, {
  adUserData: "CONSENT_DENIED",
  adPersonalization: "CONSENT_DENIED",
});
ok("a granted member maps to CONSENT_GRANTED and a denied one to CONSENT_DENIED");

// plain userData shape for lists that refuse composite data
const plain = dmMember({ email: sha256("x@y.co") }, null, "userData");
assert.ok("userData" in plain && !("compositeData" in plain));
ok("the userData fallback shape is built correctly");

// fieldWarnings flattening survives an unknown shape
assert.deepEqual(warningLines([{ fieldPath: "audienceMembers[2].userData", warnings: { invalidFormat: 1 } }]), ["audienceMembers[2].userData — invalidFormat: 1"]);
assert.equal(warningLines([{ mystery: true }]).length, 1);
assert.deepEqual(warningLines(undefined), []);
ok("fieldWarnings flatten to readable lines, even in an unexpected shape");

// ───────────────────────── 5. blocked before setup ─────────────────────────

section("5. Nothing leaves before the setup is finished");
// Whatever route this DB copy already had, captured BEFORE we touch anything, so the
// "nothing else changed" assertions hold however the copy was left by another suite.
type Plat = { platform: string; via: string; connected: boolean; identifiers: string };
const base = ((await listDestinations(t)).platforms as Plat[]).reduce<Record<string, Plat>>((a, p) => ({ ...a, [p.platform]: p }), {});
const baseRun = await runSync(t, destId);
console.log(`  baseline: google via=${base.google_ads.via}, meta via=${base.meta.via}, a google sync is "${baseRun.status}"`);
let st = await dmStatus(t);
assert.equal(st.keySaved, false);
assert.equal(st.active, false);
assert.ok(st.blocker && st.blockerHint, "a blocker and a next step are reported");
ok(`no key yet → "${st.blocker}"`);

await saveDmConfig(t, { active: true }, "bharath@fourdm.com"); // forced on without a key, as a background job might find it
const callsBefore = calls.length;
const blocked = await runSync(t, destId);
assert.equal(blocked.status, "blocked");
assert.equal(calls.length, callsBefore, "zero network calls while blocked");
assert.ok(/service-account key/i.test(blocked.error!), blocked.error!);
assert.ok(blocked.hint!.length > 20);
ok(`sync is blocked with "${blocked.error}" and no network calls`);

// key, but no audience id yet
await saveDmKey(t, KEY_JSON);
st = await dmStatus(t);
assert.equal(st.keySaved, true);
assert.equal(st.clientEmail, SA_EMAIL, "the full address is returned — the marketer must paste it into Google Ads");
assert.ok(/Google Ads account id/i.test(st.blocker!), st.blocker!);
await saveDmConfig(t, { operatingAccountId: "123-456-7890" }, "bharath@fourdm.com");
st = await dmStatus(t);
assert.equal(st.operatingAccountId, "1234567890", "dashes stripped");
assert.ok(/audience id/i.test(st.blocker!), st.blocker!);
await saveDmConfig(t, { audienceId: "556677" }, "bharath@fourdm.com");
st = await dmStatus(t);
assert.ok(/terms/i.test(st.blocker!), st.blocker!);
ok("each missing step is named in order: key → account id → audience id → terms");

// ToS gate blocks the upload itself, not just the card
const gated = await runSync(t, destId);
assert.equal(gated.status, "blocked");
assert.ok(/terms/i.test(gated.error!));
assert.equal(allTo(DM_INGEST).length, 0, "nothing ingested while the terms are unacknowledged");
ok("the ToS gate blocks the upload until the acknowledgement is ticked");

await saveDmConfig(t, { termsAccepted: true }, "bharath@fourdm.com");
st = await dmStatus(t);
assert.equal(st.ready, true);
assert.equal(st.termsAckBy, "bharath@fourdm.com");
assert.ok(st.termsAckAt);
ok("with the terms ticked the route is ready, and who ticked it is recorded");

// ───────────────────────── 6. the validateOnly connection test ─────────────────────────

section("6. Test connection (validateOnly)");
ingestPlan = { json: { requestId: "req-test-1", fieldWarnings: [{ fieldPath: "audienceMembers[1]", warnings: { missingPhoneNumber: 1 } }] } };
const test1 = await testDataManager(t);
assert.equal(test1.ok, true);
const tb = JSON.parse(lastTo(DM_INGEST).body);
assert.equal(tb.validateOnly, true, "the test never executes");
assert.equal(tb.audienceMembers.length, 2, "at most two synthetic members");
assert.deepEqual(tb.termsOfService, { customerMatchTermsOfServiceStatus: "ACCEPTED" });
assert.equal(lastTo(DM_INGEST).headers.authorization, "Bearer ya29.mock-token-1");
assert.ok(test1.message.includes("556677") && test1.message.includes("req-test-1"), test1.message);
assert.ok(/missingPhoneNumber/.test(test1.message), "Google's field warnings are surfaced verbatim");
assert.ok(test1.message.includes(String(DM_MIN_TARGETABLE)), "the 100-member eligibility note is shown");
assert.ok(test1.message.includes(maskServiceEmail(SA_EMAIL)!) && !test1.message.includes(SA_EMAIL), "the test message masks the address");
ok(`validateOnly test passes, surfaces fieldWarnings and the ${DM_MIN_TARGETABLE}-member note`);

st = await dmStatus(t);
assert.equal(st.lastTest!.ok, true);
ok("the test result is recorded on the card");

// ───────────────────────── 7. every error class → a plain-language fix ─────────────────────────

section("7. Error classification");
const CLASSES: [string, Plan, RegExp][] = [
  [
    "Data Manager API not enabled",
    { status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "Data Manager API has not been used in project 1122334455 before or it is disabled." } } },
    /console\.cloud\.google\.com\/apis\/library\/datamanager|press Enable/i,
  ],
  [
    "service account has no Ads access",
    { status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission on customer 1234567890" } } },
    /Access and security[\s\S]*Standard access/i,
  ],
  [
    "unauthenticated",
    { status: 401, json: { error: { code: 401, status: "UNAUTHENTICATED", message: "Request had invalid authentication credentials." } } },
    /fresh service-account JSON key|clock/i,
  ],
  [
    "audience id wrong or deleted",
    { status: 404, json: { error: { code: 404, status: "NOT_FOUND", message: "The productDestinationId 556677 was not found" } } },
    /Audience manager[\s\S]*audience ID/i,
  ],
  [
    "Customer Match terms not accepted at Google",
    { status: 400, json: { error: { code: 400, status: "FAILED_PRECONDITION", message: "Customer match terms of service have not been accepted." } } },
    /Audience manager[\s\S]*accept the Customer Match terms/i,
  ],
  [
    "rate limited",
    { status: 429, json: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for project" } } },
    /next scheduled run will retry|wait a few minutes/i,
  ],
  [
    "Google is down",
    { status: 503, json: { error: { code: 503, status: "UNAVAILABLE", message: "The service is currently unavailable." } } },
    /Nothing was lost/i,
  ],
];
for (const [label, plan, expect] of CLASSES) {
  ingestPlan = plan;
  const r = await testDataManager(t);
  assert.equal(r.ok, false, label);
  assert.match(r.message, expect, `${label}: ${r.message}`);
  assert.ok(/ — |\. [A-Z]/.test(r.message), `${label} message ends in what to do next`);
  console.log(`  ✓ ${label}\n      → ${r.message.slice(0, 160)}`);
  pass++;
}

// the composite → userData retry
ingestPlan = { status: 400, json: { error: { code: 400, status: "INVALID_ARGUMENT", message: "compositeData requires CONTACT_ID in the audience upload key types" } } };
let retried = 0;
const savedFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  if (String(input) === DM_INGEST) {
    retried++;
    if (retried === 2) ingestPlan = { json: { requestId: "req-plain-1" } };
  }
  return savedFetch(input as never, init);
}) as typeof fetch;
const shaped = await testDataManager(t);
globalThis.fetch = savedFetch;
assert.equal(shaped.ok, true, shaped.message);
assert.equal(retried, 2, "one retry, not a loop");
assert.ok("userData" in JSON.parse(lastTo(DM_INGEST).body).audienceMembers[0], "the retry used the plain userData shape");
ok("a list that refuses compositeData is retried once with the plain userData shape");
ingestPlan = { json: { requestId: "req-ingest-1" } };

// ───────────────────────── 8. a real sync: hashed-only, batched, diffed ─────────────────────────

section("8. Upload through runSync");
const { counts } = await tx([t], (q) => buildAudience(q, t, seg, "google_ads", "91"));
const elig = await tx([t], (q) => eligibleIdentities(q, t, seg, "91"));
console.log(`  segment: ${counts.members} members → ${counts.eligible} eligible, ${counts.excluded_no_consent} no consent, ${counts.excluded_no_identifier} no identifier, ${counts.uploadable} hashed rows`);
assert.ok(counts.uploadable > 0, "the seeded segment has consented, identified members");

const r1 = await runSync(t, destId);
assert.equal(r1.status, "ok", r1.error ?? "");
assert.equal(r1.uploaded, counts.uploadable);
assert.deepEqual(r1.counts, counts, "counts identical to the shared buildAudience");
const ing = lastTo(DM_INGEST);
const ib = JSON.parse(ing.body);
assert.ok(!("validateOnly" in ib), "a real upload is not validateOnly");
assert.equal(ib.audienceMembers.length, counts.uploadable);
assert.equal(ib.encoding, "HEX");
assert.deepEqual(ib.termsOfService, { customerMatchTermsOfServiceStatus: "ACCEPTED" });
ok(`uploaded ${r1.uploaded} hashed members to audience 556677`);

// every identifier is a sha-256 hex digest and every member carries granted consent
for (const m of ib.audienceMembers as WireMember[]) {
  assert.deepEqual(m.consent, { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" });
  for (const v of idsOf(m)) assert.match(v, /^[a-f0-9]{64}$/, "identifier is a SHA-256 hex digest");
}
ok("every uploaded identifier is a 64-char hex digest and every member carries its own granted consent");

// no raw PII anywhere on the wire, ever
const w = wire();
let checked = 0;
for (const p of rawPii) {
  if (p.email) {
    assert.ok(!w.includes(p.email), "a raw email crossed the wire");
    assert.ok(!w.includes(p.email.split("@")[0]) || p.email.split("@")[0].length < 5, "an email local part crossed the wire");
    checked++;
  }
  if (p.phone) {
    assert.ok(!w.includes(p.phone) && !w.includes(p.phone.replace(/\D/g, "")), "a raw phone crossed the wire");
    checked++;
  }
}
ok(`${checked} raw identifiers from ${rawPii.length} identities: none on the wire`);

// the private key and the full client_email never appear anywhere
assert.ok(!w.includes("BEGIN PRIVATE KEY") && !w.includes(PRIVATE_PEM.split("\n")[1]), "private key on the wire");
for (const blob of [JSON.stringify(r1), JSON.stringify(await dmStatus(t)), JSON.stringify(await listDestinations(t)), JSON.stringify(r1.log), JSON.stringify(responses)]) {
  assert.ok(!blob.includes("BEGIN PRIVATE KEY"), "private key in a response body");
  assert.ok(!blob.includes(PRIVATE_PEM.split("\n")[1]), "private key material in a response body");
}
const leaky = [JSON.stringify(r1), JSON.stringify(r1.log), JSON.stringify(await listDestinations(t))].filter((b) => b.includes(SA_EMAIL));
assert.equal(leaky.length, 0, "the full client_email appears only on the setup card, never in a run, log or destination list");
ok("no private key in any response, log or error; the full client_email only where the marketer needs it");

// the destination list now says google_data_manager
const dl = await listDestinations(t);
const gp = (dl.platforms as { platform: string; via: string; connected: boolean; identifiers: string }[]).find((p) => p.platform === "google_ads")!;
assert.equal(gp.via, "google_data_manager");
assert.equal(gp.connected, true);
assert.match(gp.identifiers, /Data Manager/);
const metaP = (dl.platforms as { platform: string; via: string }[]).find((p) => p.platform === "meta")!;
assert.equal(metaP.via, base.meta.via, "the Meta branch is untouched");
ok("destinations report via=google_data_manager for Google and leave Meta/LinkedIn exactly as they were");

// ── the markers the OAuth doctor needs to tell this route apart from the dead legacy one ──
const marks = await tx([t], (q) =>
  q.q<{ d_via: string | null; r_via: string | null; status: string; uploaded: number }>(
    `select d.via d_via, r.via r_via, r.status, r.uploaded from sync_runs r join sync_destinations d on d.id = r.destination_id
      where r.tenant_id = $1 and r.destination_id = $2 order by r.started_at desc limit 1`,
    [t, destId],
  ),
);
assert.equal(marks[0].d_via, "google_data_manager", "sync_destinations.via marks the route");
assert.equal(marks[0].r_via, "google_data_manager", "sync_runs.via marks THIS run's route");
assert.equal(marks[0].status, "ok");
assert.ok(marks[0].uploaded > 0);
// The doctor's legacy-route query (coalesce(d.via,'') <> 'windsor' + status ok + uploaded > 0)
// would otherwise count this run as proof the dead Ads-API route works.
const legacyLooksAlive = await tx([t], (q) =>
  q.one<{ n: number }>(
    `select count(*)::int n from sync_runs r join sync_destinations d on d.id = r.destination_id
      where r.tenant_id = $1 and d.platform = 'google_ads' and coalesce(d.via,'') <> 'windsor'
        and coalesce(r.via,'') not in ('windsor','google_data_manager') and r.status = 'ok' and r.uploaded > 0`,
    [t],
  ),
);
console.log(`    with r.via excluded, legacy-looking successful google_ads runs: ${legacyLooksAlive!.n}`);
ok("every Data Manager run is identifiable by sync_destinations.via AND sync_runs.via = 'google_data_manager'");

// the credential kind the Connection Manager board looks for, with the test result on it
const credRow = await tx([t], (q) =>
  q.one<{ kind: string; status: string; last_test_message: string | null }>(`select kind, status, last_test_message from credentials where tenant_id = $1 and kind like 'google_data%'`, [t]),
);
assert.equal(credRow!.kind, "google_data_manager", "saved under the kind the Connection Manager reads");
assert.equal(credRow!.status, "ok", "the validate-only test marked the credential ok for the board");
assert.ok(!credRow!.last_test_message!.includes("BEGIN PRIVATE KEY"));
ok(`credential kind "${credRow!.kind}" carries status=${credRow!.status} for the Connection Manager board`);

// and the shared testCredential dispatcher reaches it
const { testCredential } = await import("@/server/checks");
const viaChecks = await testCredential(t, "google_data_manager");
assert.equal(viaChecks.ok, true, viaChecks.message);
assert.match(viaChecks.message, /validate-only/i);
ok('testCredential(tenant, "google_data_manager") runs the validate-only ingest — so "Re-test everything" works');

// sync_members recorded
const members1 = await tx([t], (q) => q.q<{ n: string }>(`select count(*)::int n from sync_members where tenant_id = $1 and destination_id = $2`, [t, destId]));
assert.equal(Number(members1[0].n), elig.byId.size);
ok(`sync_members holds all ${elig.byId.size} eligible identities for the diff`);

// ───────────────────────── 9. re-sync diff → remove ─────────────────────────

section("9. Re-sync removes members who dropped out");
const dropped = await tx([t], async (q) => {
  const gone = await q.q<{ anon_id: string }>(`select anon_id from segment_members where tenant_id = $1 and segment_id = $2 limit 3`, [t, seg]);
  await q.q(`delete from segment_members where tenant_id = $1 and segment_id = $2 and anon_id = any($3::text[])`, [t, seg, gone.map((g) => g.anon_id)]);
  return gone.length;
});
const removesBefore = allTo(DM_REMOVE).length;
const r2 = await runSync(t, destId);
assert.equal(r2.status, "ok", r2.error ?? "");
assert.ok(allTo(DM_REMOVE).length > removesBefore, "a remove call was made");
const rb = JSON.parse(lastTo(DM_REMOVE).body);
assert.ok(!("consent" in rb) && !("termsOfService" in rb));
assert.ok(rb.audienceMembers.length > 0 && rb.audienceMembers.length <= dropped);
for (const m of rb.audienceMembers as WireMember[]) for (const v of idsOf(m)) assert.match(v, /^[a-f0-9]{64}$/);
assert.ok(r2.log.some((l) => /Removed \d+ member\(s\) no longer eligible/.test(l.note ?? "")), "the removal is in the run log");
ok(`${dropped} members left the segment → ${rb.audienceMembers.length} hashed removal(s), same sync_members diff as the Windsor path`);

// ───────────────────────── 10. batching at the 10,000 boundary ─────────────────────────

section("10. Batching at the documented 10,000-member limit");
assert.equal(DM_BATCH, 10_000);
const { chunk } = await import("@/server/adsync/identifiers");
for (const [n, want] of [[9_999, 1], [10_000, 1], [10_001, 2], [20_000, 2], [20_001, 3]] as const) {
  const parts = chunk(Array.from({ length: n }, (_, i) => i), DM_BATCH);
  assert.equal(parts.length, want, `${n} members → ${want} batch(es)`);
  assert.ok(parts.every((p) => p.length <= DM_BATCH));
  assert.equal(parts.reduce((a, p) => a + p.length, 0), n, "no member lost at the boundary");
}
ok("9 999 / 10 000 / 10 001 / 20 000 / 20 001 members → 1 / 1 / 2 / 2 / 3 batches, nothing dropped");

// and the real loop: the same consented rows sent with a small batch size hits the multi-batch
// path end to end (one minted token, one request per batch, nothing lost).
const { uploadGoogleViaDataManager } = await import("@/server/adsync/google-dm");
const real = (await tx([t], (q) => buildAudience(q, t, seg, "google_ads", "91"))).rows.slice(0, 7);
const wantBatches = Math.ceil(real.length / 2);
clearTokenCache();
tokenMints = 0;
const ingestsBefore = allTo(DM_INGEST).length;
const bulk = await uploadGoogleViaDataManager({
  log: new RequestLog(),
  key,
  cfg: { operatingAccountId: "1234567890", loginAccountId: null, audienceId: "556677" },
  termsAccepted: true,
  tenantId: t,
  destinationId: destId,
  segmentId: seg,
  rows: real,
  defaultCc: "91",
  batchSize: 2,
});
assert.equal(allTo(DM_INGEST).length - ingestsBefore, wantBatches, `${real.length} members at 2 per request → ${wantBatches} ingest calls`);
assert.equal(tokenMints, 1, "one JWT signed for every batch in the run");
assert.equal(bulk.uploaded, real.length, "no member lost across batches");
const sizes = allTo(DM_INGEST).slice(-wantBatches).map((c) => JSON.parse(c.body).audienceMembers.length as number);
assert.ok(sizes.every((n) => n <= 2) && sizes.reduce((a, b) => a + b, 0) === real.length, `batch sizes ${sizes.join("+")}`);
ok(`the real loop batches ${real.length} members into ${sizes.join("+")} with a single minted token`);

// ───────────────────────── 11. consent: a denied member is never sent ─────────────────────────

section("11. A member whose consent is withdrawn is never uploaded");
const withdrawn = await tx([t], async (q) => {
  const m = await q.one<{ anon_id: string; email: string | null }>(
    `select sm.anon_id, i.email from segment_members sm
       join identity_links il on il.tenant_id = sm.tenant_id and il.anon_id = sm.anon_id
       join identities i on i.id = il.identity_id
      where sm.tenant_id = $1 and sm.segment_id = $2 and i.email is not null limit 1`,
    [t, seg],
  );
  await q.q(`update visitor_features set has_marketing_consent = false where tenant_id = $1 and anon_id = $2`, [t, m!.anon_id]);
  await q.q(`insert into consent_records (tenant_id, anon_id, category, granted, notice_version, granted_at, withdrawn_at) values ($1,$2,'marketing',true,1,now(),now())`, [t, m!.anon_id]);
  return m!;
});
const hashOfWithdrawn = sha256(withdrawn.email!.trim().toLowerCase());
const before = await tx([t], (q) => buildAudience(q, t, seg, "google_ads", "91"));
const r3 = await runSync(t, destId);
assert.equal(r3.status, "ok", r3.error ?? "");
assert.equal(r3.counts.excluded_no_consent, before.counts.excluded_no_consent, "the withdrawal is counted, not silently dropped");
assert.ok(r3.counts.excluded_no_consent > 0);
const sentSet = new Set((JSON.parse(lastTo(DM_INGEST).body).audienceMembers as WireMember[]).flatMap(idsOf));
assert.ok(!sentSet.has(hashOfWithdrawn), "the withdrawn member's hash was uploaded");
ok(`the withdrawn member is counted in excluded_no_consent (${r3.counts.excluded_no_consent}) and its hash never reaches the payload`);

// ───────────────────────── 12. a failed upload is loud ─────────────────────────

section("12. A failed upload alerts, and a good one clears the alert");
ingestPlan = { status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission on customer 1234567890" } } };
const r4 = await runSync(t, destId);
assert.equal(r4.status, "error");
assert.match(r4.hint!, /Access and security/);
const alert = await tx([t], (q) => q.one<{ kind: string; severity: string }>(`select kind, severity from alerts where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [t, `sync:${destId}`]));
assert.deepEqual(alert, { kind: "sync_failed", severity: "critical" });
assert.ok(r4.log.some((l) => l.status === 403 && l.error), "the 403 is in the request log");
assert.ok(r4.log.every((l) => !(l.error ?? "").includes("BEGIN PRIVATE KEY")));
ok(`a 403 fails the run with "${r4.hint!.slice(0, 70)}…" and raises a critical alert`);

ingestPlan = { json: { requestId: "req-ingest-9" } };
const r5 = await runSync(t, destId);
assert.equal(r5.status, "ok");
assert.equal(await tx([t], (q) => q.one(`select 1 from alerts where tenant_id = $1 and dedupe_key = $2 and resolved_at is null`, [t, `sync:${destId}`])), null);
ok("the next good run resolves the alert");

// ───────────────────────── 13. switching the route off restores the old behaviour ─────────────────────────

section("13. Switching off leaves every existing branch untouched");
await saveDmConfig(t, { active: false }, "bharath@fourdm.com");
const dl2 = await listDestinations(t);
const gp2 = (dl2.platforms as Plat[]).find((p) => p.platform === "google_ads")!;
assert.equal(gp2.via, base.google_ads.via, "back to exactly the route this brand had before");
assert.equal(gp2.connected, base.google_ads.connected);
assert.equal(gp2.identifiers, base.google_ads.identifiers);
const off = await runSync(t, destId);
assert.equal(off.status, baseRun.status, "the same outcome as before the Data Manager route existed");
// The message may differ only in the way the OLD path itself differs run-to-run (e.g. Windsor
// creates the list on the first run and uploads on the next); what must not happen is Data
// Manager wording, or a different failure class, leaking into it.
assert.ok(!/Data Manager|service.account|datamanager/i.test(`${off.error} ${off.hint}`), `Data Manager wording leaked: ${off.error}`);
ok(`with the route off, Google is back to via=${base.google_ads.via} with the identical "${off.status}" outcome and no Data Manager wording`);

console.log(`\n${pass} DATA MANAGER ASSERTION GROUPS PASSED`);
process.exit(0);
