/** Exercises the Google Ads + Meta clients against a mocked fetch (run after segments-test.mts on the same DB copy). */
import assert from "node:assert/strict";
import { sys, tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { runSync, testMeta, testGoogleAds } from "@/server/adsync";
import { createDestination } from "@/server/adsync/destinations";
import { discoverClusters } from "@/server/segments/service";

const t = (await sys<{ id: string }>("select id from tenants"))[0].id;
const seg = (await tx([t], (q) => q.one<{ id: string }>(`select id from segments where tenant_id = $1 and name = 'Identified visitors (test)'`, [t])))!.id;
await tx([t], async (q) => {
  await putCredential(q, t, "meta_ads", { access_token: "EAAB_FAKE_TOKEN_123456", ad_account_id: "act_1234567890" });
  await putCredential(q, t, "google_ads", { developer_token: "dev", client_id: "cid", client_secret: "sec", refresh_token: "1//fake", customer_id: "123-456-7890" });
});
const rawPii = await tx([t], (q) => q.q<{ email: string | null; phone: string | null }>(`select email, phone from identities where tenant_id = $1`, [t]));

const calls: { method: string; url: string; body: string; headers: Record<string, string> }[] = [];
let failMetaUpload = false;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const body = typeof init?.body === "string" ? init.body : "";
  calls.push({ method: init?.method ?? "GET", url, body, headers: (init?.headers ?? {}) as Record<string, string> });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "ya29.fake" });
  if (url.includes("listAccessibleCustomers")) return json({ resourceNames: ["customers/1234567890"] });
  if (url.includes("googleAds:search")) return json({ results: body.includes("match_rate") ? [{ userList: { sizeForSearch: "0" } }] : [] });
  if (url.includes("userLists:mutate")) return json({ results: [{ resourceName: "customers/1234567890/userLists/555" }] });
  if (url.includes("offlineUserDataJobs:create")) return json({ resourceName: "customers/1234567890/offlineUserDataJobs/777" });
  if (url.includes(":addOperations")) return json({ partialFailureError: { message: "1 invalid", details: [{ errors: [{ message: "bad hash", location: { fieldPathElements: [{ fieldName: "operations", index: 3 }] } }] }] } });
  if (url.includes(":run")) return json({ name: "operations/1" });
  if (url.includes("graph.facebook.com")) {
    if (url.endsWith("/me?fields=id,name")) return json({ id: "1", name: "Voltra System User" });
    if (url.includes("act_1234567890?fields")) return json({ id: "act_1234567890", name: "Voltra", account_status: 1 });
    if (url.includes("/customaudiences")) return json({ id: "2384" });
    if (url.includes("/users") || url.includes("/usersreplace")) {
      if (failMetaUpload) return json({ error: { message: "Invalid OAuth access token.", code: 190 } }, 400);
      const n = (JSON.parse(body).payload.data as unknown[]).length;
      return json({ audience_id: "2384", session_id: 1, num_received: n, num_invalid_entries: 2 });
    }
    if (url.includes("2384?fields=id")) return json({ id: "2384" });
    if (url.includes("2384?fields=approximate")) return json({ approximate_count_lower_bound: 150, operation_status: { code: 200, description: "Normal" } });
  }
  return json({ error: { message: `unmocked ${url}` } }, 404);
}) as typeof fetch;

console.log("test connection:", await testMeta(t), await testGoogleAds(t));

const meta = await createDestination(t, { segmentId: seg, platform: "meta", schedule: "manual" });
const r1 = await runSync(t, meta.id);
console.log("meta #1:", r1.status, "uploaded", r1.uploaded, "match", r1.matchRate, r1.counts);
assert.equal(r1.status, "ok");
const up = calls.find((c) => c.url.endsWith("/2384/users"))!;
const payload = JSON.parse(up.body);
assert.deepEqual(payload.payload.schema, ["EMAIL_SHA256", "PHONE_SHA256"]);
assert.equal(payload.session.last_batch_flag, true);
assert.ok(!up.url.includes("EAAB"), "token not in URL");
const wire = calls.map((c) => c.body).join("\n");
for (const p of rawPii) {
  if (p.email) assert.ok(!wire.includes(p.email), "raw email on the wire");
  if (p.phone) assert.ok(!wire.includes(p.phone) && !wire.includes(p.phone.replace("+", "")), "raw phone on the wire");
}
const r2 = await runSync(t, meta.id);
assert.ok(calls.some((c) => c.url.endsWith("/2384/usersreplace")), "re-sync uses usersreplace");
console.log("meta #2 (replace):", r2.status);

failMetaUpload = true;
const r3 = await runSync(t, meta.id);
console.log("meta #3 (token revoked):", r3.status, "—", r3.error, "|", r3.hint);
assert.equal(r3.status, "error");
const alert = await tx([t], (q) => q.one<{ kind: string; severity: string }>(`select kind, severity from alerts where dedupe_key = $1 and resolved_at is null`, [`sync:${meta.id}`]));
assert.deepEqual(alert, { kind: "sync_failed", severity: "critical" });
const log = r3.log.filter((l) => l.method !== "—");
assert.ok(log.every((l) => !l.url.includes("EAAB")) && log.some((l) => l.status === 400 && l.error));
failMetaUpload = false;
await runSync(t, meta.id);
const resolved = await tx([t], (q) => q.one(`select 1 from alerts where dedupe_key = $1 and resolved_at is null`, [`sync:${meta.id}`]));
assert.equal(resolved, null, "alert resolved after a good run");

const g = (await tx([t], (q) => q.one<{ id: string }>(`select id from sync_destinations where tenant_id = $1 and platform = 'google_ads' and segment_id = $2`, [t, seg])))!.id;
const r4 = await runSync(t, g);
console.log("google:", r4.status, "uploaded", r4.uploaded, "match", r4.matchRate, r4.log.filter((l) => l.note).map((l) => l.note).slice(-3));
assert.equal(r4.status, "ok");
const add = calls.find((c) => c.url.endsWith(":addOperations"))!;
const ops = JSON.parse(add.body);
assert.equal(ops.enablePartialFailure, true);
assert.ok(ops.operations[0].create.userIdentifiers.every((u: Record<string, string>) => /^[a-f0-9]{64}$/.test(u.hashedEmail ?? u.hashedPhoneNumber)));
assert.equal(add.headers["developer-token"], "dev");
assert.equal(r4.uploaded, r1.counts.uploadable - 1, "partial failure counted");
const r5 = await runSync(t, g);
const add2 = calls.filter((c) => c.url.endsWith(":addOperations")).pop()!;
assert.deepEqual(JSON.parse(add2.body).operations[0], { removeAll: true }, "re-sync replaces list membership");
console.log("google #2:", r5.status);

const k4 = await discoverClusters(t, { k: 4 });
console.log("k=4 rule names:", k4.clusters.map((c) => `${c.naming.name} (${c.size})`).join(" | "));
console.log("\nMOCKED SYNC TESTS PASSED");
process.exit(0);
