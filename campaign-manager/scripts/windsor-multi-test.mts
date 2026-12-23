// Several Windsor.ai accounts: each added in Settings with its own key, every Connect card lists the accounts of all
// of them, and each selected account is read ONLY with the key of the Windsor.ai account it was picked from.
// A local server stands in for two Windsor.ai accounts: nothing reaches the real API and no real key is used.
//   bash scripts/fixer-test.sh scripts/windsor-multi-test.mts
import assert from "node:assert/strict";
import http from "node:http";

// Keep the owner's shared key file and environment out of this test entirely.
process.env.HOME = process.env.PCM_DATA_DIR!;
delete process.env.WINDSOR_API_KEY;

const KEY_A = "test-windsor-key-AAAA-0000-1111"; // the main key
const KEY_B = "test-windsor-key-BBBB-2222-3333"; // a second Windsor.ai account, added in Settings
const KEY_C = "test-windsor-key-CCCC-4444-5555"; // a third, added while on another brand
const ATTACHED: Record<string, Record<string, { id: string; name: string }[]>> = {
  [KEY_A]: { facebook: [{ id: "111", name: "Main-only ad account" }, { id: "333", name: "Attached to both" }], searchconsole: [{ id: "https://a.example/", name: "a.example" }] },
  [KEY_B]: { facebook: [{ id: "222", name: "Second-only ad account" }, { id: "333", name: "Attached to both" }] },
  [KEY_C]: { facebook: [{ id: "444", name: "Third-only ad account" }] },
};
const NUM = /^(spend|impressions|reach|clicks|link_clicks|actions_|action_values_)/;
type Hit = { key: string; connector: string; accounts: string[] };
const hits: Hit[] = [];
let failB = false;

const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const key = u.searchParams.get("api_key") ?? "";
  const connector = u.pathname.slice(1);
  const sel = (u.searchParams.get("select_accounts") ?? "").split(",").filter(Boolean);
  hits.push({ key, connector, accounts: sel });
  const send = (status: number, o: unknown) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
  if (!ATTACHED[key] || (failB && key === KEY_B)) return send(400, { error: "Please check the API key used: " + key, code: "user_error" });
  const conf = ATTACHED[key][connector];
  if (!conf?.length) return send(400, { error: `No ${connector} accounts are configured`, code: "no_accounts_configured", details: { connect_url: "https://onboard.windsor.ai" } });
  const missing = sel.filter((s) => !conf.some((c) => c.id === s));
  if (missing.length) return send(400, { error: `Account ${missing[0]} is not available.`, code: "account_not_available", details: { configured: conf } });
  const fields = (u.searchParams.get("fields") ?? "").split(",");
  const from = u.searchParams.get("date_from"), to = u.searchParams.get("date_to");
  const dates: (string | null)[] = [];
  if (fields.includes("date") && from && to) for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) dates.push(new Date(t).toISOString().slice(0, 10));
  else dates.push(fields.includes("date") ? new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10) : null);
  const rows = [];
  for (const id of sel.length ? sel : conf.map((c) => c.id))
    for (const date of dates)
      rows.push(Object.fromEntries(fields.map((f) => [f, f === "account_id" ? id : f === "date" ? date : f === "account_name" ? conf.find((c) => c.id === id)?.name : f === "adset_targeting" ? "{}" : f === "campaign_objective" ? "OUTCOME_LEADS" : NUM.test(f) ? 10 : `${f}-${id}`])));
  send(200, { data: rows });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.PCM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const { fixture } = await import("./_fixture.mts");
const { tx } = await import("@/server/db");
const { putCredential } = await import("@/server/vault");
const { createTenant } = await import("@/server/tenants");
const { addWindsorAccount, credentialStatus, removeWindsorAccount, resolveAccess, testWindsorAccount, windsorAccountList, windsorKeys } = await import("@/server/connect/creds");
const { listAccounts, rawMetaAds } = await import("@/server/connect/sources");
const { catalogItem } = await import("@/server/connect/catalog");
const { saveConnection, getConnection } = await import("@/server/connect/store");
const { verifyConnection } = await import("@/server/connect/verify");
const { pullAll } = await import("@/server/connect");

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const noKeys = (o: unknown, what: string) => { const s = JSON.stringify(o); for (const k of [KEY_A, KEY_B, KEY_C]) assert.ok(!s.includes(k), `${what} must not contain a key`); };

const f = await fixture();
const T = (await createTenant(f.agencyId, { name: "Multi Windsor Brand", domain: "multi.example", industry: "EV" })).id;
const U = (await createTenant(f.agencyId, { name: "Sister Brand", domain: "sister.example", industry: "EV" })).id;
await tx([T], (q) => putCredential(q, T, "windsor", { api_key: KEY_A }));
const meta = catalogItem("meta_ads")!;

// ── Settings: adding accounts ──
await assert.rejects(addWindsorAccount(T, "Bad", "test-windsor-key-WRONG-9999-0000"), /does not recognise|rejected/i);
assert.equal((await windsorAccountList(T)).length, 0);
ok("a key Windsor.ai refuses is not saved");

await assert.rejects(addWindsorAccount(T, "Again", KEY_A), /already in use/);
ok("the main key cannot be added a second time");

const added = await addWindsorAccount(T, "Client B workspace", KEY_B);
assert.ok(added.ok && /Client B workspace/.test(added.message));
await addWindsorAccount(U, "", KEY_C); // added while on another brand of the same agency
const listT = await windsorAccountList(T);
assert.deepEqual(listT.map((a) => [a.label, a.own]), [["Client B workspace", true], ["Windsor.ai account 3", false]]);
assert.equal(listT[1].brand, "Sister Brand");
noKeys(listT, "the Settings list");
noKeys(await credentialStatus(T), "the Connect page status");
assert.equal((await credentialStatus(T)).windsor.accounts, 3);
assert.deepEqual((await windsorKeys(U)).map((k) => k.id === "main" ? "main" : k.label), ["main", "Client B workspace", "Windsor.ai account 3"]);
ok("added accounts are listed by name with a masked hint only, and serve every brand of the agency (3 Windsor.ai accounts in use)");

assert.equal(await removeWindsorAccount(T, listT[1].id), false);
assert.equal((await windsorAccountList(T)).length, 2);
ok("an account added on another brand cannot be removed from this one");

assert.equal((await testWindsorAccount(T, listT[0].id)).ok, true);
ok("an added account's key can be checked again from Settings");

// ── Connect: the picker lists the accounts of every Windsor.ai account ──
const access = await resolveAccess(T, meta, "windsor");
const [listing] = await listAccounts(meta, access);
const byId = Object.fromEntries(listing.accounts.map((a) => [a.id, a]));
assert.deepEqual(Object.keys(byId).sort(), ["111", "222", "333", "444"]);
assert.equal(byId["111"].windsor, undefined);
assert.equal(byId["333"].windsor, undefined, "attached to both: read through the main key");
assert.equal(byId["222"].windsor, listT[0].id);
assert.equal(byId["222"].via, "Client B workspace");
assert.equal(byId["444"].via, "Windsor.ai account 3");
noKeys(listing, "the picker listing");
ok("the Meta Ads picker lists 4 ad accounts from 3 Windsor.ai accounts, each labelled with where it is attached, the shared one once");

const [gsc] = await listAccounts(catalogItem("gsc")!, await resolveAccess(T, catalogItem("gsc")!, "windsor"));
assert.ok(gsc.connected && gsc.accounts.length === 1 && !gsc.warnings, JSON.stringify(gsc));
ok("a source attached in only one Windsor.ai account is listed without a false warning");

// ── Checks and pulls read each account with its own key only ──
const picked = [byId["111"], byId["222"], byId["333"]];
await saveConnection(T, "meta_ads", "windsor", picked);
assert.equal((await getConnection(T, "meta_ads"))!.accounts.find((a) => a.id === "222")!.windsor, listT[0].id);
ok("the saved selection remembers which Windsor.ai account each ad account came from");

hits.length = 0;
const checked = await verifyConnection(T, "meta_ads");
assert.equal(checked.status, "ready", JSON.stringify(checked.check_result));
assert.ok(hits.length >= 2);
for (const h of hits) {
  if (h.key === KEY_A) assert.deepEqual(h.accounts.sort(), ["111", "333"]);
  else if (h.key === KEY_B) assert.deepEqual(h.accounts, ["222"]);
  else assert.fail(`unexpected key on a data call for ${h.accounts}`);
}
ok("the access check asks the main account for 111 + 333 and Client B's account for 222 — never one account through the other's key");

hits.length = 0;
const pulled = await pullAll(T, { days: 7 });
assert.ok(pulled.ok, pulled.messages.join(" | "));
for (const h of hits.filter((x) => x.accounts.length)) assert.ok(h.key === KEY_A ? h.accounts.every((a) => a === "111" || a === "333") : h.key === KEY_B && h.accounts.every((a) => a === "222"), JSON.stringify(h));
const stored = await tx([T], (q) => q.q<{ account_id: string; n: number }>(`select account_id, count(*)::int n from ad_rows where tenant_id = $1 group by 1 order by 1`, [T]));
assert.deepEqual(stored.map((r) => r.account_id), ["111", "222", "333"]);
ok(`a full pull stores rows for all three selected ad accounts (${stored.map((r) => `${r.account_id}: ${r.n}`).join(", ")}), each fetched through its own Windsor.ai account`);

// ── Failures are named and nothing half-stored ──
failB = true;
const day = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
await assert.rejects(rawMetaAds(access, picked, day, day), (e: Error) => /rejected the API key of “Client B workspace”/.test(e.message));
failB = false;
ok("when one Windsor.ai account fails, the error names it and the period is not stored with only the other account's rows");

await tx([T], (q) => q.q(`delete from credentials where tenant_id = $1 and kind like 'windsor:%'`, [T]));
await assert.rejects(rawMetaAds(await resolveAccess(T, meta, "windsor"), picked, day, day), /no longer in Settings/);
ok("an ad account whose Windsor.ai account was removed fails with a plain reason instead of being read through another key");

server.close();
console.log(`\nWINDSOR MULTI-ACCOUNT OK — ${n} checks`);
process.exit(0);
