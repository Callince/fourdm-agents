import assert from "node:assert/strict";
import { sys, tx } from "../src/server/db";
import { saveApp, oauthSecret } from "../src/server/oauth";
import { sealForTenant } from "../src/server/vault";
import { patchAds, adPerformance } from "../src/server/ads";
import { putCredential } from "../src/server/vault";
import { runSync } from "../src/server/adsync/run";
import { listDestinations } from "../src/server/adsync/destinations";
import { pullAdPerformance } from "../src/server/windsor";
import { checkPendingWindsorUploads } from "../src/server/adsync/windsor-google";
import { channelQuality } from "../src/server/assessments/catalog/leads";
import { rulesNarrative } from "../src/server/research/narrate";
import { verifyNarrative } from "../src/server/research/verify";

const T = (await sys<{ id: string; agency_id: string }>(`select id, agency_id from tenants limit 1`))[0];
const t = T.id;
let pass = 0;
const ok = (m: string) => { pass++; console.log("  ✓", m); };

// A segment of everyone who submitted a lead (identified), for sync tests.
const seg = await tx([t], async (q) => {
  const s = await q.one<{ id: string }>(`insert into segments (tenant_id, name, kind, definition) values ($1,'Test: identified','rule','{}') returning id`, [t]);
  await q.q(`insert into segment_members (tenant_id, segment_id, anon_id) select $1, $2, anon_id from leads where tenant_id = $1 and anon_id is not null on conflict do nothing`, [t, s!.id]);
  return s!.id;
});
const dest = async (platform: string) => (await tx([t], (q) => q.one<{ id: string }>(`insert into sync_destinations (tenant_id, segment_id, platform) values ($1,$2,$3) returning id`, [t, seg, platform])))!.id;

// ── fetch mock ──
type Call = { url: string; method: string; body: string };
const calls: Call[] = [];
let handler: (u: URL, init: RequestInit) => unknown = () => ({});
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const u = new URL(String(input));
  const body = typeof init.body === "string" ? init.body : init.body ? String(init.body) : "";
  calls.push({ url: u.toString(), method: init.method ?? "GET", body });
  const out = handler(u, init) as { status?: number; json?: unknown } | unknown;
  const o = out as { status?: number; json?: unknown };
  const status = o && typeof o === "object" && "status" in o ? o.status! : 200;
  const json = o && typeof o === "object" && "json" in o ? o.json : out;
  return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

console.log("1. Default (no source chosen, no credential) behaves as before");
const d0 = await dest("meta");
const r0 = await runSync(t, d0);
assert.equal(r0.status, "blocked");
assert.equal(calls.length, 0);
ok(`blocked with "${r0.error}" and zero network calls`);

console.log("2. OAuth path builds the SAME credential shape and uploads hashed-only");
await saveApp(T.agency_id, "meta", { app_id: "1234567", app_secret: "s3cret", graph_version: "v26.0" });
await saveApp(T.agency_id, "google", { client_id: "cid.apps.googleusercontent.com", client_secret: "gsec", developer_token: "devtok", api_version: "v22" });
const connId = await tx([t], async (q) => {
  const s = await sealForTenant(q, t, { access_token: "EAAtesttoken1234567890" });
  return (await q.one<{ id: string }>(`insert into oauth_connections (tenant_id, provider, subject, label, ciphertext, key_version) values ($1,'meta','999','Client FB',$2,$3) returning id`, [t, s.ciphertext, s.keyVersion]))!.id;
});
await patchAds(t, { meta: { source: "oauth", connectionId: connId, adAccountId: "act_111222333", accountName: "Client Ads" } });
const sec = await oauthSecret(t, "meta");
assert.deepEqual(Object.keys(sec!.secret).sort(), ["access_token", "ad_account_id", "api_version"]);
assert.equal(sec!.secret.ad_account_id, "act_111222333");
ok("Meta OAuth secret = { access_token, ad_account_id, api_version } — identical to the manual credential fields");
const gconn = await tx([t], async (q) => {
  const s = await sealForTenant(q, t, { refresh_token: "1//refresh" });
  return (await q.one<{ id: string }>(`insert into oauth_connections (tenant_id, provider, subject, label, ciphertext, key_version) values ($1,'google','a@b.com','a@b.com',$2,$3) returning id`, [t, s.ciphertext, s.keyVersion]))!.id;
});
await patchAds(t, { google: { source: "oauth", connectionId: gconn, customerId: "1234567890", loginCustomerId: "", accountName: "Client G" } });
const gs = await oauthSecret(t, "google_ads");
for (const k of ["developer_token", "client_id", "client_secret", "refresh_token", "customer_id"]) assert.ok(gs!.secret[k], k);
ok("Google OAuth secret carries every field googleConfig() requires");

handler = (u) => {
  if (u.pathname.endsWith("/customaudiences")) return { id: "7777" };
  if (u.pathname.endsWith("/users") || u.pathname.endsWith("/usersreplace")) return { num_received: 100, num_invalid_entries: 0, session_id: 1 };
  if (u.pathname.startsWith("/v26.0/7777")) return { id: "7777", approximate_count_lower_bound: 1000 };
  return {};
};
calls.length = 0;
const r1 = await runSync(t, d0);
assert.ok(["ok", "warning"].includes(r1.status), r1.error ?? "");
const uploads = calls.filter((c) => /\/users(replace)?$/.test(new URL(c.url).pathname));
assert.ok(uploads.length > 0);
for (const c of uploads) {
  let payload: unknown;
  try { payload = JSON.parse(c.body).payload; } catch { payload = new URLSearchParams(c.body).get("payload"); }
  const data = (typeof payload === "string" ? JSON.parse(payload) : payload as { data: string[][] }).data as string[][];
  for (const row of data) for (const v of row) assert.ok(v === "" || /^[a-f0-9]{64}$/.test(v), `non-hash value ${v}`);
}
assert.ok(calls.every((c) => new URL(c.url).host === "graph.facebook.com"));
ok(`Meta sync via OAuth: ${r1.status}, ${r1.uploaded} uploaded, every payload value a SHA-256 digest, only graph.facebook.com contacted`);
assert.ok(r1.log.some((l) => l.note?.includes("Credential source: Client FB")));
ok("run log records the credential source");

{
  const L = await listDestinations(t);
  const meta = L.platforms.find((x) => x.platform === "meta")!, goog = L.platforms.find((x) => x.platform === "google_ads")!;
  assert.equal(meta.connected, true); assert.equal(meta.via, "oauth");
  assert.equal(goog.connected, true); assert.equal(goog.via, "oauth");
  ok("Campaigns shows OAuth-connected platforms as connected (Connect button enabled)");
}
console.log("3. Windsor Customer Match fallback — opt-in, consented only, Windsor only");
await patchAds(t, { google: { source: "windsor", windsorAccount: "5556667777" } });
const dg = await dest("google_ads");
calls.length = 0;
const blocked = await runSync(t, dg);
assert.equal(blocked.status, "blocked");
assert.match(blocked.error!, /acknowledged/);
ok("without the acknowledgement the fallback is blocked (nothing sent)");
await patchAds(t, { google: { windsorAck: { by: "test", at: new Date().toISOString() } } });
await tx([t], (q) => putCredential(q, t, "windsor", { api_key: "wk_test" }));
assert.equal((await listDestinations(t)).platforms.find((x) => x.platform === "google_ads")!.via, "windsor");
assert.equal((await listDestinations(t)).platforms.find((x) => x.platform === "google_ads")!.connected, true);
ok("Campaigns shows the Windsor fallback as connected once acknowledged + keyed");
let reqN = 0;
const sentMembers: Record<string, string>[] = [];
handler = (u, init) => {
  if (u.host === "connectors.windsor.ai" && u.pathname === "/google_ads/actions") {
    const b = JSON.parse(String(init.body));
    if (b.action === "create_customer_match_list") return { result: { user_list_id: "90001", message: "created" } };
    if (b.action === "upload_customer_match_list") { if (b.params.operation_type === "add") sentMembers.push(...b.params.members); return { result: { request_id: `req_${++reqN}`, status: "PROCESSING" } }; }
    if (b.action === "get_customer_match_upload_status") return { result: { status: "SUCCESS", match_rate_range: "MATCH_RANGE_20_30" } };
  }
  return { status: 404, json: { error: "unexpected" } };
};
const r2 = await runSync(t, dg);
assert.equal(r2.status, "ok", `${r2.error} ${r2.hint}`);
assert.ok(calls.every((c) => new URL(c.url).host === "connectors.windsor.ai"), "only Windsor contacted");
const consented = await tx([t], (q) => q.one<{ n: number }>(
  `select count(distinct i.id)::int n from segment_members sm join visitor_features vf on vf.tenant_id=sm.tenant_id and vf.anon_id=sm.anon_id and vf.has_marketing_consent
     join identity_links il on il.tenant_id=sm.tenant_id and il.anon_id=sm.anon_id join identities i on i.id=il.identity_id where sm.segment_id=$1`, [seg]));
assert.equal(sentMembers.length, r2.uploaded);
assert.ok(r2.uploaded <= consented!.n);
assert.ok(r2.counts.excluded_no_consent > 0);
assert.ok(sentMembers.every((m) => (!m.email || m.email === m.email.toLowerCase()) && (!m.phone_number || /^\+\d{8,15}$/.test(m.phone_number))));
ok(`${r2.uploaded} consented members sent (≤ ${consented!.n} consented identities), ${r2.counts.excluded_no_consent} excluded for no consent, normalised values`);
// re-sync after removing a member → a remove operation
const removedAnon = (await tx([t], (q) => q.one<{ anon_id: string }>(`select sm.anon_id from segment_members sm join visitor_features vf on vf.tenant_id=sm.tenant_id and vf.anon_id=sm.anon_id and vf.has_marketing_consent where sm.segment_id=$1 limit 1`, [seg])))!.anon_id;
await tx([t], (q) => q.q(`delete from segment_members where segment_id = $1 and anon_id = $2`, [seg, removedAnon]));
calls.length = 0;
const r3 = await runSync(t, dg);
const removes = calls.filter((c) => c.body.includes('"operation_type":"remove"'));
assert.equal(r3.status, "ok");
assert.ok(removes.length >= 1);
assert.ok(!calls.some((c) => c.body.includes("create_customer_match_list")), "list reused");
ok("re-sync reuses the list and removes the member who left");
await checkPendingWindsorUploads(t, "wk_test", "5556667777");
const dd = await tx([t], (q) => q.one<{ match_rate: number; match_rate_range: string; pending_requests: unknown[] }>(`select match_rate, match_rate_range, pending_requests from sync_destinations where id = $1`, [dg]));
assert.equal(dd!.match_rate_range, "MATCH_RANGE_20_30");
assert.equal(dd!.match_rate, 0.25);
assert.equal(dd!.pending_requests.length, 0);
ok("status poll records Google's match-rate range (20–30% → 0.25) and clears pending requests");

console.log("4. Windsor ad-performance pull — brand-scoped — feeds Campaigns + Channel Quality");
await patchAds(t, { windsor: { google_ads: ["111"], facebook: ["act_9"] } });
const since = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10);
handler = (u) => {
  if (u.host !== "connectors.windsor.ai") return { status: 404, json: {} };
  const acc = u.searchParams.get("select_accounts");
  if (u.pathname === "/google_ads") return [
    { account_id: "111", account_name: "Voltra G", campaign: "brand_search", date: since, spend: 5000, impressions: 9000, clicks: 400, conversions: 30 },
    { account_id: "222", account_name: "OTHER CLIENT", campaign: "brand_search", date: since, spend: 99999, clicks: 1, conversions: 1 }, // must be ignored
  ].filter((r) => acc?.split(",").includes(r.account_id) || true);
  if (u.pathname === "/facebook") return [{ account_id: "act_9", account_name: "Voltra FB", campaign: "s1pro_launch", date: since, spend: 8000, clicks: 600, actions_offsite_conversion_fb_pixel_custom: 40 }];
  return [];
};
calls.length = 0;
const p = await pullAdPerformance(t);
assert.ok(p.ok, p.messages.join());
assert.ok(calls.every((c) => new URL(c.url).searchParams.get("select_accounts")), "select_accounts always set");
const perf = await adPerformance(t, 30);
assert.ok(!perf.rows.some((r) => r.accounts.includes("OTHER CLIENT")), "other client's account ignored");
const bs = perf.rows.find((r) => r.campaign === "brand_search")!;
assert.equal(bs.spend, 5000);
assert.ok(bs.matched && bs.leads > 0, "matched to on-site leads by utm_campaign");
const fb = perf.rows.find((r) => r.campaign === "s1pro_launch")!;
assert.equal(fb.platformConversions, 40);
ok(`pull stored ${p.rows} rows for selected accounts only; brand_search: ₹5,000 → ${bs.leads} real leads, cost/lead ₹${Math.round(bs.costPerLead!)}; Meta custom-pixel leads counted`);
const to = new Date().toISOString(), from = new Date(Date.now() - 60 * 864e5).toISOString();
const cq = await tx([t], (q) => channelQuality.compute(q, t, { from, to }));
assert.ok(cq.facts.some((f) => f.source === "ad_performance"));
const narrative = rulesNarrative({ title: "Channel & Campaign Quality", result: cq });
const v = verifyNarrative(narrative, cq.facts);
assert.equal(v.unverified, 0, JSON.stringify(v.citations.filter((c) => c.type !== "fact")));
ok(`Channel & Campaign Quality gained ${cq.facts.filter((f) => f.source === "ad_performance").length} paid-media facts; narrative verified (${v.checked} numbers, 0 unverified)`);

console.log(`\n${pass} checks passed`);
process.exit(0);
