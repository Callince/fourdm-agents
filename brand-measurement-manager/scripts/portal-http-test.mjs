// The client portal and clients in the main app over HTTP, against a running server in dashboard mode on a throwaway data dir:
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
  return { status: r.status, body, text, setCookie: r.headers.getSetCookie?.() ?? [], location: r.headers.get("location") };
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

const mine = ok(await call("GET", "/api/me", { cookie }), "client in the main app");
assert.equal(mine.user.role, "client_user");
assert.deepEqual(mine.tenants.map((t) => t.name).sort(), ["Aroma", "Voltra"], "the main app shows a client their ticked brands");
const ov = await call("GET", "/api/overview", { cookie });
assert.ok(![401, 403].includes(ov.status), `a client reads the Overview: ${ov.status} ${JSON.stringify(ov.body)}`);
const no = await call("POST", "/api/brief", { cookie, json: { name: "Mine now" } });
assert.equal(no.status, 403, "a client cannot change a brief");
assert.match(no.body.error.message, /Clients can look but not change anything/);
assert.equal((await call("GET", "/api/connect", { cookie })).status, 403, "nor see account connections");
assert.equal((await call("GET", "/api/settings", { cookie })).status, 403, "nor settings");
assert.equal((await call("GET", "/api/admin/clients", { cookie })).status, 403, "nor the client list");
ok(await call("POST", "/api/me/tenant", { cookie, json: { tenantId: voltra } }), "a client switches brand");
assert.equal(ok(await call("GET", "/api/me", { cookie }), "me after switch").tenant.id, voltra);
assert.equal(ok(await call("GET", "/api/me", { headers: admin, cookie }), "staff with a portal cookie").user.role, "agency_admin", "staff stay staff, whatever portal cookie they carry");
console.log("  ✓ in the main app a client reads their brands' pages, switches between them, and can change nothing");

assert.equal((await call("GET", "/overview", { cookie })).status, 200, "a client opens the Overview page");
const briefPage = await call("GET", "/brief", { cookie });
assert.match(briefPage.text, /not part of the client view/i, "a page outside the client view says so instead of showing itself");
const nobody = { "x-forwarded-user": "nobrand@fourdm.test", "x-forwarded-admin": "0" };
assert.match((await call("GET", "/overview", { headers: nobody, cookie })).location ?? "", /\/login$/, "a staff member without brands is never sent to the client sign-in");
assert.equal((await call("GET", "/login", { headers: nobody, cookie })).status, 200, "so no redirect loop between /portal and /overview");
const dead = "bmm_portal=not-a-session";
assert.match((await call("GET", "/overview", { cookie: dead })).location ?? "", /\/portal$/, "an ended client session goes back to the client sign-in");
assert.match((await call("GET", "/login", { cookie: dead })).location ?? "", /\/portal$/, "and not to the agency's");
const cleared = await call("GET", "/api/portal/me", { cookie: dead });
assert.equal(cleared.status, 401);
assert.ok(cleared.setCookie.some((c) => /^bmm_portal=;|^bmm_portal=[^;]*;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i.test(c)), `the dead cookie is cleared: ${cleared.setCookie}`);
console.log("  ✓ a client whose session ended is sent to the client sign-in, which clears the dead cookie");

ok(await call("POST", "/api/admin/clients", { headers: admin, json: { id: made.id, name: "Meera", email: "meera@client.test", brandIds: [aroma] } }), "untick Voltra");
me = ok(await call("GET", "/api/portal/me", { cookie }), "portal me after edit");
assert.deepEqual(me.brands.map((b) => b.name), ["Aroma"]);
const after = ok(await call("GET", "/api/me", { cookie }), "me after untick");
assert.deepEqual(after.tenants.map((t) => t.name), ["Aroma"], "an unticked brand leaves the main app at once");
assert.equal(after.tenant.id, aroma, "and the open brand falls back to a ticked one");
assert.equal((await call("POST", "/api/me/tenant", { cookie, json: { tenantId: voltra } })).status, 403, "the client cannot switch back to it");
console.log("  ✓ unticking a brand hides it at once, in the portal and in the main app");

assert.equal((await call("GET", "/api/me", { cookie: `bmm_session=portal|${token}` })).status, 401, "nor does its token as a main-app cookie");
assert.equal((await call("GET", "/api/me", { headers: { "x-forwarded-user": "meera@client.test", "x-forwarded-admin": "1" } })).status, 401, "nor a dashboard header with the client's email");
const bossId = ok(await call("GET", "/api/me", { headers: admin }), "admin me").user.id;
assert.equal((await call("GET", "/api/me", { cookie: `bmm_session=gateway|${bossId}` })).status, 401, "behind the dashboard, no cookie signs anyone in to the main app");
console.log("  ✓ no other cookie or dashboard header signs a client in to the main app");

assert.equal(ok(await call("POST", "/api/auth/logout", { cookie }), "client logout").to, "/portal", "a client signing out goes back to the client sign-in");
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
