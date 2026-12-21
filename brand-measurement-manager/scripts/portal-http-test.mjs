// The client portal over HTTP, against a running server in dashboard mode on a throwaway data dir:
//   BMM_DATA_DIR=$(mktemp -d) BMM_GATEWAY=1 BMM_INSECURE_COOKIES=1 BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off npx next start -p 5199
//   BASE=http://127.0.0.1:5199 node scripts/portal-http-test.mjs
// Requests carry the dashboard's x-forwarded-* headers the way its gateway sends them (the gateway itself is tested in
// ../dashboard/test/gateway.test.js).
import assert from "node:assert/strict";

const BASE = process.env.BASE || "http://127.0.0.1:5199";
const admin = { "x-forwarded-user": "boss@fourdm.test", "x-forwarded-admin": "1" };
const call = async (method, path, { headers = {}, json, cookie } = {}) => {
  const r = await fetch(BASE + path, { method, redirect: "manual",
    headers: { ...headers, ...(json ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: json ? JSON.stringify(json) : undefined });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch {}
  return { status: r.status, body, setCookie: r.headers.getSetCookie?.() ?? [] };
};
const ok = (r, what) => { assert.equal(r.status, 200, `${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

ok(await call("POST", "/api/auth/setup", { json: { agencyName: "Test agency", name: "Owner", email: "owner@fourdm.test", password: "owner-pass-123", loadDemo: false } }), "setup");
const aroma = ok(await call("POST", "/api/tenants", { headers: admin, json: { name: "Aroma" } }), "add Aroma").id;
const voltra = ok(await call("POST", "/api/tenants", { headers: admin, json: { name: "Voltra" } }), "add Voltra").id;

const made = ok(await call("POST", "/api/admin/clients", { headers: admin, json: { name: "Meera", email: "meera@client.test", password: "client-pass-123", brandIds: [aroma, voltra] } }), "add client");
const list = ok(await call("GET", "/api/admin/clients", { headers: admin }), "list clients");
assert.deepEqual(list.clients.map((c) => c.email), ["meera@client.test"]);
assert.deepEqual(list.brands.map((b) => b.name).sort(), ["Aroma", "Voltra"]);
const bad = await call("POST", "/api/admin/clients", { headers: admin, json: { name: "Short", email: "s@client.test", password: "short", brandIds: [] } });
assert.equal(bad.status, 422, "a short password is refused");
console.log("  ✓ an admin adds and lists clients; a short password is refused");

await call("POST", "/api/gateway/brands", { headers: admin, json: { email: "kanya@fourdm.test", brandId: aroma, allowed: true } });
const member = { "x-forwarded-user": "kanya@fourdm.test", "x-forwarded-admin": "0" };
assert.equal((await call("GET", "/api/admin/clients", { headers: member })).status, 403, "a non-admin cannot see clients");
assert.equal((await call("POST", "/api/admin/clients", { headers: member, json: { name: "X", email: "x@client.test", password: "client-pass-123", brandIds: [aroma] } })).status, 403);
console.log("  ✓ a member of staff who is not an admin cannot see or add clients");

assert.equal((await call("POST", "/api/portal/login", { json: { email: "meera@client.test", password: "wrong-password" } })).status, 401);
assert.equal((await call("POST", "/api/portal/login", { json: { email: "meera@client.test", password: "x".repeat(201) } })).status, 422, "an over-long password is refused before it is hashed");
const login = await call("POST", "/api/portal/login", { json: { email: "meera@client.test", password: "client-pass-123" } });
ok(login, "portal login");
const cookie = login.setCookie.map((c) => c.split(";")[0]).find((c) => c.startsWith("bmm_portal="));
assert.ok(cookie, "the portal sets its own cookie");
const token = cookie.slice("bmm_portal=".length);
let me = ok(await call("GET", "/api/portal/me", { cookie }), "portal me");
assert.deepEqual(me.brands.map((b) => b.name), ["Aroma", "Voltra"]);
assert.equal((await call("GET", "/api/portal/me")).status, 401, "no cookie, no portal");
assert.equal((await call("GET", "/api/portal/me", { headers: admin })).status, 401, "the dashboard's headers do not open the portal");
console.log("  ✓ the client signs in to the portal and sees their two brands");

ok(await call("POST", "/api/admin/clients", { headers: admin, json: { id: made.id, name: "Meera", email: "meera@client.test", brandIds: [aroma] } }), "untick Voltra");
me = ok(await call("GET", "/api/portal/me", { cookie }), "portal me after edit");
assert.deepEqual(me.brands.map((b) => b.name), ["Aroma"]);
assert.equal((await call("GET", `/api/portal/brand?id=${voltra}`, { cookie })).status, 404, "an unticked brand is not found");
const b = ok(await call("GET", `/api/portal/brand?id=${aroma}`, { cookie }), "ticked brand");
assert.equal(b.brand.name, "Aroma");
assert.equal(b.brief, null, "a brand with no brief yet says so");
assert.deepEqual(b.reports, []);
assert.equal((await call("GET", `/api/portal/file?brand=${voltra}&id=00000000-0000-0000-0000-000000000000`, { cookie })).status, 404);
assert.equal((await call("GET", `/api/portal/file?brand=${aroma}&id=00000000-0000-0000-0000-000000000000`, { cookie })).status, 404);
console.log("  ✓ unticking a brand hides it at once; only ticked brands and their own files are served");

assert.equal((await call("GET", "/api/me", { cookie })).status, 401, "the portal cookie does not open the main app");
assert.equal((await call("GET", "/api/me", { cookie: `bmm_session=portal|${token}` })).status, 401, "nor does its token as a main-app cookie");
assert.equal((await call("GET", "/api/me", { headers: { "x-forwarded-user": "meera@client.test", "x-forwarded-admin": "1" } })).status, 401, "nor a dashboard header with the client's email");
const bossId = ok(await call("GET", "/api/me", { headers: admin }), "admin me").user.id;
assert.equal((await call("GET", "/api/me", { cookie: `bmm_session=gateway|${bossId}` })).status, 401, "behind the dashboard, no cookie signs anyone in to the main app");
console.log("  ✓ a client is nobody in the main app, whatever cookie or header they bring");

ok(await call("POST", "/api/portal/logout", { cookie }), "portal logout");
assert.equal((await call("GET", "/api/portal/me", { cookie })).status, 401, "signed out");
const again = await call("POST", "/api/portal/login", { json: { email: "meera@client.test", password: "client-pass-123" } });
const cookie2 = again.setCookie.map((c) => c.split(";")[0]).find((c) => c.startsWith("bmm_portal="));
ok(await call("DELETE", `/api/admin/clients?id=${made.id}`, { headers: admin }), "delete client");
assert.equal((await call("GET", "/api/portal/me", { cookie: cookie2 })).status, 401, "a deleted client is signed out");
assert.equal(ok(await call("GET", "/api/admin/clients", { headers: admin }), "list after delete").clients.length, 0);
console.log("  ✓ signing out and deleting the client both end the portal session");

const out = ok(await call("POST", "/api/auth/logout", { headers: { ...admin, "x-forwarded-host": "brand-measurement-manager.apps.test" } }), "staff logout");
assert.equal(out.signout, "/__dashboard/signout", "logging out also ends the dashboard sign-in");
assert.equal(out.to, "/signed-out", "and lands on this app's signed-out page, not the dashboard");
assert.equal((await call("GET", "/signed-out")).status, 200);
console.log("  ✓ staff log out of the dashboard sign-in and land on this app's signed-out page");

console.log("portal-http-test: all passed");
