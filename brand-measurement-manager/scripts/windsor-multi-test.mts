// Several Windsor.ai accounts for one brand: the picker lists every account of every key, and a data call sends each
// selected account to the key that holds it. A local server stands in for Windsor; no real key is used.
import assert from "node:assert/strict";
import http from "node:http";
process.env.STEADY_FAST = "1";
let n = 0;
const ok = (m: string) => { n++; console.log(`  ✓ ${m}`); };
const HELD: Record<string, { id: string; name: string }[]> = { K1aaaaaaaaaaaaaaaa: [{ id: "a1", name: "Alpha one" }, { id: "a2", name: "Alpha two" }], K2bbbbbbbbbbbbbbbb: [{ id: "b1", name: "Beta one" }, { id: "a2", name: "Alpha two (again)" }], K3cccccccccccccccc: [] };
const calls: { key: string; accounts: string }[] = [];
let k2down = false;
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const key = u.searchParams.get("api_key")!;
  const sel = (u.searchParams.get("select_accounts") ?? "").split(",").filter(Boolean);
  const held = HELD[key];
  if (!held) { res.writeHead(400); return res.end(JSON.stringify({ error: `Please check the API key used: ${key}`, code: "user_error" })); }
  if (key.startsWith("K2") && k2down) { res.writeHead(502); return res.end("<html>Bad gateway</html>"); }
  if (!held.length) { res.writeHead(400); return res.end(JSON.stringify({ error: "No accounts are configured", code: "no_accounts_configured", details: { connect_url: "https://onboard.windsor.ai" } })); }
  const miss = sel.filter((s) => !held.some((h) => h.id === s));
  if (miss.length) { res.writeHead(400); return res.end(JSON.stringify({ error: "account not available", code: "account_not_available", details: { configured: held } })); }
  calls.push({ key, accounts: sel.join(",") });
  res.writeHead(200);
  res.end(JSON.stringify({ data: (sel.length ? sel : held.map((h) => h.id)).map((id) => ({ account_id: id, clicks: 1, via: key.slice(0, 2) })) }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const { windsorGet, windsorAccounts, testWindsorKey, splitWindsorKeys, joinWindsorKeys } = await import("../src/server/connect/windsor");
const K1 = "K1aaaaaaaaaaaaaaaa", K2 = "K2bbbbbbbbbbbbbbbb", K3 = "K3cccccccccccccccc";
const both = joinWindsorKeys([K1, K2, K1]);
assert.deepEqual(splitWindsorKeys(both), [K1, K2]);
ok("keys travel as one value and a repeated key is kept once");

let l = await windsorAccounts(both, "ads");
assert.ok(l.connected && !l.error);
assert.deepEqual(l.accounts.map((a) => `${a.id}:${a.via}`).sort(), ["a1:0", "a2:0", "b1:1"]);
ok("the picker lists every account of both Windsor accounts, each once, with the one that holds it");

let r = await windsorGet(both, "ads", ["account_id", "clicks"], { from: "2026-11-01", to: "2026-11-07", accounts: ["a1", "b1", "a2"] });
assert.ok(r.ok, r.error);
assert.deepEqual(r.rows.map((x) => `${x.account_id}:${x.via}`).sort(), ["a1:K1", "a2:K1", "b1:K2"]);
assert.deepEqual(calls.map((c) => `${c.key.slice(0, 2)}=${c.accounts}`).sort(), ["K1=a1,a2", "K2=b1"]);
ok("a data call sends each account to the Windsor account that holds it and joins the rows");

r = await windsorGet(both, "ads", ["account_id"], { accounts: ["zz"] });
assert.equal(r.ok, false); assert.equal(r.code, "account_not_available");
ok("an account neither Windsor account holds is still reported as not available");

l = await windsorAccounts(joinWindsorKeys([K1, K3]), "ads");
assert.ok(l.connected && !l.error && l.accounts.length === 2);
ok("a Windsor account with nothing attached for a source does not hide the other's accounts");

let t = await testWindsorKey(both);
assert.ok(t.ok);
t = await testWindsorKey(joinWindsorKeys([K1, "WRONGWRONGWRONGWRONG"]));
assert.equal(t.ok, false); assert.match(t.message, /account 2 of 2/); assert.ok(!t.message.includes("WRONG"));
ok("the key check names the Windsor account that is rejected, without showing a key");

k2down = true;
l = await windsorAccounts(both, "ads2");
assert.ok(l.connected); assert.match(l.error ?? "", /Windsor account 2 of 2 could not be read/);
assert.deepEqual(l.accounts.map((a) => a.id).sort(), ["a1", "a2"]);
ok("when one Windsor account cannot be read, the list says it is incomplete");
r = await windsorGet(both, "ads2", ["account_id"], { accounts: ["a1", "b1"], timeoutMs: 5000 });
assert.equal(r.ok, false); assert.notEqual(r.code, "account_not_available");
ok("a pull does not blame the account when its Windsor account could not be reached");

r = await windsorGet(K1, "ads", ["account_id"], { accounts: ["a1"] });
assert.ok(r.ok && r.rows.length === 1);
ok("a single key behaves as before");
server.close();
console.log(`\nALL ${n} CHECKS PASSED`);
process.exit(0);
