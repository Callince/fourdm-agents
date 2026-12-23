// Client portal: admins add, edit and delete client logins and tick their brands; a client signs in to the portal and
// sees only those brands; in the main app a client is read-only and sees only those brands.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/portal-test.mts
import assert from "node:assert/strict";
import { sys, sysOne } from "@/server/db";
import { allotBrand, allotments, gatewayAuth, hashPassword } from "@/server/auth";
import { clientAuth, clientCampaign, clientMay, deleteClient, forClient, listClients, portalClient, portalSetBrand, portalSignIn, saveClient } from "@/server/portal";

const a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test agency') returning id`))!;
const other = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Other agency') returning id`))!;
const brand = async (agency: string, name: string) =>
  (await sysOne<{ id: string }>(`insert into tenants (agency_id, name, slug) values ($1, $2, $3) returning id`, [agency, name, `${name.toLowerCase()}-${agency.slice(0, 4)}`]))!.id;
const [aroma, voltra, theirs] = [await brand(a.id, "Aroma"), await brand(a.id, "Voltra"), await brand(other.id, "Theirs")];
const PW = "client-pass-123", PW2 = "client-pass-456";
const names = (c: { brands: { name: string }[] } | null) => c?.brands.map((b) => b.name).sort();

const { id } = await saveClient(a.id, { name: "Meera", email: "Meera@Client.test", password: PW, brandIds: [aroma, voltra] });
const listed = (await listClients(a.id)).find((c) => c.id === id)!;
assert.equal(listed.email, "meera@client.test", "emails are kept lower-case");
assert.deepEqual([...listed.brand_ids].sort(), [aroma, voltra].sort());
assert.equal((await sysOne<{ role: string }>(`select role from users where id = $1`, [id]))!.role, "client_user");
console.log("  ✓ an admin adds a client with two brands");

await assert.rejects(saveClient(a.id, { name: "No pw", email: "nopw@client.test", brandIds: [aroma] }), /password/i, "a new client needs a password");
await assert.rejects(saveClient(a.id, { name: "Short", email: "short@client.test", password: "short", brandIds: [aroma] }), /10 characters/);
await assert.rejects(saveClient(a.id, { name: "Dup", email: "meera@client.test", password: PW, brandIds: [] }), /already/i, "one account per email");
await assert.rejects(saveClient(a.id, { name: "X", email: "x@client.test", password: PW, brandIds: [theirs] }), /brand/i, "only this agency's brands");
await sys(`insert into users (agency_id, email, name, password_hash, role) values ($1, 'staff@fourdm.test', 'Staff', $2, 'agency_admin')`, [a.id, hashPassword(PW)]);
const staff = (await sysOne<{ id: string }>(`select id from users where email = 'staff@fourdm.test'`))!.id;
await assert.rejects(saveClient(a.id, { id: staff, name: "Staff", email: "staff@fourdm.test", brandIds: [] }), /client/i, "staff accounts are not edited as clients");
assert.equal(await deleteClient(a.id, staff), false, "nor deleted as clients");
assert.equal(await deleteClient(other.id, id), false, "another agency cannot delete this client");
console.log("  ✓ bad input is refused: no password, short password, taken email, another agency's brand, a staff account");

assert.equal(await portalSignIn("meera@client.test", "wrong-password"), null);
assert.equal(await portalSignIn("staff@fourdm.test", PW), null, "only client accounts sign in to the portal");
const t1 = (await portalSignIn("MEERA@client.test", PW))!;
assert.ok(t1);
assert.deepEqual(names(await portalClient(t1)), ["Aroma", "Voltra"]);
assert.equal(await portalClient("not-a-token"), null);
console.log("  ✓ the client signs in and sees their two brands; wrong password and staff accounts get nothing");

await saveClient(a.id, { id, name: "Meera R", email: "meera@client.test", brandIds: [aroma] });
const c = (await portalClient(t1))!;
assert.deepEqual(names(c), ["Aroma"], "unticking a brand hides it at once");
assert.equal(c.name, "Meera R");
console.log("  ✓ editing without a new password keeps them signed in; an unticked brand disappears");

await saveClient(a.id, { id, name: "Meera R", email: "meera@client.test", password: PW2, brandIds: [aroma] });
assert.equal(await portalClient(t1), null, "a new password signs the client out");
assert.equal(await portalSignIn("meera@client.test", PW), null, "the old password no longer works");
const t2 = (await portalSignIn("meera@client.test", PW2))!;
assert.ok(await portalClient(t2));
console.log("  ✓ a new password ends their sessions and replaces the old one");

assert.equal(await gatewayAuth({ email: "meera@client.test", isAdmin: false }), null, "a client is nobody in the main app");
assert.equal(await gatewayAuth({ email: "meera@client.test", isAdmin: true }), null, "even if the dashboard calls them an admin");
assert.equal((await sysOne<{ role: string }>(`select role from users where id = $1`, [id]))!.role, "client_user", "and their account stays a client");
console.log("  ✓ the main app refuses a client, whatever the dashboard says");

assert.equal(await allotBrand(a.id, { email: "meera@client.test", brandId: voltra, allowed: true }), false, "the dashboard's brand ticks cannot reach a client login");
assert.equal(await allotBrand(a.id, { email: "meera@client.test", brandId: aroma, allowed: false }), false);
assert.deepEqual(names(await portalClient(t2)), ["Aroma"], "nor take a brand away from one");
assert.equal((await allotments(a.id)).some((p) => p.email === "meera@client.test"), false, "clients are not listed on the dashboard's Admin page");
console.log("  ✓ a client login and a staff member with the same email never mix");

const may = (m: string, u: string) => { const x = new URL(u, "http://x"); return clientMay(m, x.pathname, x.searchParams); };
for (const [m, u] of [["GET", "/api/overview"], ["GET", "/api/me"], ["GET", "/api/campaigns"], ["GET", "/api/tenants"], ["GET", "/api/measure/perf/lens?metric=spend"],
  ["GET", "/api/exports/6f1c2b9e-1d2a-4b8e-9c3d-2a1b0c9d8e7f"], ["POST", "/api/me/tenant"], ["POST", "/api/measure/perf/significance"], ["HEAD", "/api/overview"]])
  assert.equal(may(m, u), true, `${m} ${u} is allowed`);
for (const [m, u] of [["POST", "/api/brief"], ["GET", "/api/connect"], ["GET", "/api/settings"], ["GET", "/api/exports"], ["GET", "/api/exports/not-an-id"],
  ["GET", "/api/measure/site/interests?fresh=1"], ["DELETE", "/api/measure/seo/keywords"], ["POST", "/api/measure/council"], ["GET", "/api/admin/clients"],
  ["POST", "/api/tenants"], ["PUT", "/api/me/tenant"], ["GET", "/api/overviewx"], ["GET", "/api/measurement"], ["GET", "/api/fixer"], ["GET", "/api/ask/recipes"]])
  assert.equal(may(m, u), false, `${m} ${u} is refused`);
console.log("  ✓ in the main app a client may only read, and only the pages meant for them");

await saveClient(a.id, { id, name: "Meera R", email: "meera@client.test", brandIds: [aroma, voltra] });
const ca = (await clientAuth(t2))!;
assert.equal(ca.role, "client_user");
assert.deepEqual([...ca.tenantIds].sort(), [aroma, voltra].sort(), "the main app shows a client their ticked brands");
assert.equal(ca.tenantRole, "viewer");
assert.equal(await clientAuth("not-a-token"), null);
await portalSetBrand(t2, aroma);
assert.equal((await clientAuth(t2))!.tenantId, aroma, "a client switches between their brands");
await portalSetBrand(t2, theirs);
assert.equal((await clientAuth(t2))!.tenantId, aroma, "never to another agency's brand");
await saveClient(a.id, { id, name: "Meera R", email: "meera@client.test", brandIds: [voltra] });
assert.equal((await clientAuth(t2))!.tenantId, voltra, "an unticked brand that was open falls back to a ticked one");
console.log("  ✓ a client's brands in the main app are the ticked ones, and the open one is always one of them");

assert.deepEqual(forClient({ groups: [{ key: "perf", error: "python x exited 9009 at C:/srv/x.py" }, { key: "seo", error: null }], job: { state: "failed", error: "relation ad_rows", log: ["Traceback…"], stderr: "x" }, n: 1 }),
  { groups: [{ key: "perf", error: "Not available yet" }, { key: "seo", error: null }], job: { state: "failed", error: "Not available yet", log: [] }, n: 1 },
  "a run's log comes back empty, not missing: the pages list it (job.log.map) and would break without it");
const raw = new Response("file");
assert.equal(forClient(raw), raw, "a file download passes as it is");
const full = { id: "c1", name: "Brief", budget: { currency: "INR" }, audit_question: "q", naming_hint: "h", next_campaign: { notes: "n" }, cost_cap_usd: 5, depth: "deep", run_state: {}, last_run: { error: "e" } };
assert.deepEqual(clientCampaign(full as unknown as Parameters<typeof clientCampaign>[0]), { id: "c1", name: "Brief", budget: { currency: "INR" } });
console.log("  ✓ clients get no server error text, run logs or the agency's own brief notes");

assert.equal(await deleteClient(a.id, id), true);
assert.equal(await portalClient(t2), null, "deleting a client signs them out");
assert.equal((await listClients(a.id)).length, 0);
console.log("  ✓ deleting a client removes them and their sessions");

console.log("portal-test: all passed");
process.exit(0);
