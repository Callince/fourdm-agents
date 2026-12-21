// Client portal: admins add, edit and delete client logins and tick their brands; a client signs in to the portal and
// sees only those brands; a client is never anyone in the main app.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/portal-test.mts
import assert from "node:assert/strict";
import { sys, sysOne } from "@/server/db";
import { allotBrand, allotments, gatewayAuth, hashPassword } from "@/server/auth";
import { briefFor, deleteClient, hideErrors, listClients, portalClient, portalSignIn, saveClient } from "@/server/portal";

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

assert.deepEqual(hideErrors([{ key: "perf", error: "relation ad_rows does not exist at /srv/x" }, { key: "seo" }]), [{ key: "perf", error: true }, { key: "seo", error: false }]);
const brief = { name: "B", start_date: "2026-01-01", end_date: "2026-01-31", budget: { currency: "usd" }, business_value: null } as unknown as Parameters<typeof briefFor>[0];
assert.deepEqual(briefFor(brief), { name: "B", start_date: "2026-01-01", end_date: "2026-01-31", currency: "USD" });
console.log("  ✓ clients see that a figure is missing, not the server's error, and money in the brief's own currency");

assert.equal(await deleteClient(a.id, id), true);
assert.equal(await portalClient(t2), null, "deleting a client signs them out");
assert.equal((await listClients(a.id)).length, 0);
console.log("  ✓ deleting a client removes them and their sessions");

console.log("portal-test: all passed");
process.exit(0);
