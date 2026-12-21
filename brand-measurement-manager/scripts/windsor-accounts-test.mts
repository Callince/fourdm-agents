// Saving several Windsor.ai accounts for one brand: add, relabel, remove; nothing secret comes back.
import assert from "node:assert/strict";
import http from "node:http";
process.env.STEADY_FAST = "1";
let n = 0;
const ok = (m: string) => { n++; console.log(`  ✓ ${m}`); };
const GOOD = new Set(["K1aaaaaaaaaaaaaaaa", "K2bbbbbbbbbbbbbbbb"]);
const server = http.createServer((req, res) => {
  const key = new URL(req.url!, "http://x").searchParams.get("api_key")!;
  res.writeHead(400);
  res.end(JSON.stringify(GOOD.has(key) ? { error: "No accounts are configured", code: "no_accounts_configured" } : { error: `Please check the API key used: ${key}`, code: "user_error" }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const { setup } = await import("./funnel-setup.mts");
const { tenantId } = await setup();
const { addWindsorKey, removeWindsorKey, windsorAccountList, removeCredential, KIND } = await import("../src/server/connect/creds");
const { serviceKey } = await import("../src/server/llm");
await removeCredential(tenantId, KIND.windsor);
const before = (await windsorAccountList(tenantId)).length; // a shared key on this machine, if any, stays in the list

await addWindsorKey(tenantId, "K1aaaaaaaaaaaaaaaa", "Agency login");
await addWindsorKey(tenantId, "  K2bbbbbbbbbbbbbbbb\n", "Client login");
let list = await windsorAccountList(tenantId);
assert.equal(list.length, before + 2);
assert.deepEqual(list.slice(-2).map((a) => a.label), ["Agency login", "Client login"]);
assert.ok(list.every((a) => a.source === "brand" && /^••••.{4}$/.test(a.hint) && !JSON.stringify(a).includes("aaaaaaaa")));
assert.equal((await serviceKey(tenantId, "windsor"))!.split(",").length, before + 2);
ok("two Windsor accounts are saved side by side and listed by name, without their keys");

const again = await addWindsorKey(tenantId, "K1aaaaaaaaaaaaaaaa", "Main");
list = await windsorAccountList(tenantId);
assert.match(again.message, /already saved/); assert.equal(list.length, before + 2); assert.equal(list[before].label, "Main");
ok("the same key again is not saved twice; it only takes the new name");

await assert.rejects(() => addWindsorKey(tenantId, "WRONGWRONGWRONGWRONG"), /rejected/);
assert.equal((await windsorAccountList(tenantId)).length, before + 2);
ok("a key Windsor rejects is not saved");

await removeWindsorKey(tenantId, before);
list = await windsorAccountList(tenantId);
assert.deepEqual(list.slice(before).map((a) => a.label), ["Client login"]);
await assert.rejects(() => removeWindsorKey(tenantId, 99), /not in the list/);
ok("one Windsor account is removed and the others stay");
await removeCredential(tenantId, KIND.windsor);
const many = await addWindsorKey(tenantId, "K1aaaaaaaaaaaaaaaa\nK2bbbbbbbbbbbbbbbb, WRONGWRONGWRONGWRONG\n\nK1aaaaaaaaaaaaaaaa", "Agency");
list = await windsorAccountList(tenantId);
assert.equal(many.added, 2); assert.equal(many.rejected, 1); assert.equal(many.ok, false);
assert.match(many.message, /2 Windsor\.ai keys accepted and saved/); assert.match(many.message, /Key 3 \(ending RONG\)/); assert.ok(!many.message.includes("WRONGWRONG"));
assert.deepEqual(list.slice(before).map((a) => a.label), ["Agency 1", "Agency 2"]);
ok("several keys pasted together: the accepted ones are saved, the rejected one is named and left out");
await assert.rejects(() => addWindsorKey(tenantId, "WRONGWRONGWRONGWRONG\nALSOWRONGALSOWRONGXX"), /None of the 2 keys/);
assert.equal((await windsorAccountList(tenantId)).length, before + 2);
ok("when every pasted key is rejected nothing changes");
await removeCredential(tenantId, KIND.windsor);
server.close();
console.log(`\nALL ${n} CHECKS PASSED`);
process.exit(0);
