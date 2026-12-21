// Dashboard sign-in (BMM_GATEWAY=1): dashboard admins are agency admins and see every brand; anyone else sees only the
// brands an admin allotted them, and with none, no app.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/gateway-test.mts
import assert from "node:assert/strict";
import { sys, sysOne } from "@/server/db";
import { allotBrand, allotments, gatewayAuth, hashPassword, sha256, verifyPassword } from "@/server/auth";

const admin = { email: "boss@fourdm.test", isAdmin: true };
const member = { email: "kanya@fourdm.test", isAdmin: false };

assert.equal(await gatewayAuth(admin), null, "before first-run setup there is no agency to join");
const a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test agency') returning id`))!;
const brand = async (name: string) =>
  (await sysOne<{ id: string }>(`insert into tenants (agency_id, name, slug) values ($1, $2, $3) returning id`, [a.id, name, name.toLowerCase()]))!.id;
const [aroma, voltra] = [await brand("Aroma"), await brand("Voltra")];

const boss = (await gatewayAuth(admin))!;
assert.equal(boss.role, "agency_admin");
assert.deepEqual(boss.tenants.map((t) => t.name).sort(), ["Aroma", "Voltra"]);
const row = (await sysOne<{ password_hash: string }>(`select password_hash from users where email = $1`, [admin.email]))!;
assert.equal(verifyPassword("!", row.password_hash) || verifyPassword("", row.password_hash), false, "a dashboard account has no usable password");
console.log("  ✓ a dashboard admin gets an agency-admin account on first visit and sees every brand");

assert.equal(await gatewayAuth(member), null, "no account and no brand: no app");
await allotBrand(a.id, { email: member.email, name: "Kanya", brandId: aroma, allowed: true });
const k = (await gatewayAuth(member))!;
assert.equal(k.role, "agency_member");
assert.deepEqual(k.tenants.map((t) => t.name), ["Aroma"], "only the allotted brand");
assert.equal(k.tenantId, aroma);
assert.equal(k.name, "Kanya");
console.log("  ✓ an allotted person sees only their brand");

await allotBrand(a.id, { email: member.email, brandId: voltra, allowed: true });
await sys(`insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1, $2, $3, 'infinity')`, [sha256(`gateway|${k.userId}`), k.userId, voltra]);
assert.equal((await gatewayAuth(member))!.tenantId, voltra, "the brand they picked last stays picked");
const listed = (await allotments(a.id)).find((p) => p.email === member.email)!;
assert.deepEqual([...listed.brand_ids].sort(), [aroma, voltra].sort());
console.log("  ✓ a second brand adds to the list, and the picked brand is remembered");

await allotBrand(a.id, { email: member.email, brandId: aroma, allowed: false });
await allotBrand(a.id, { email: member.email, brandId: voltra, allowed: false });
assert.equal(await gatewayAuth(member), null, "every brand taken away: no app again");
console.log("  ✓ taking every brand away shuts them out");

await allotBrand(a.id, { email: member.email, brandId: aroma, allowed: true });
assert.equal((await gatewayAuth({ ...member, isAdmin: true }))!.role, "agency_admin", "made a dashboard admin: agency admin here");
const back = (await gatewayAuth(member))!;
assert.equal(back.role, "agency_member", "no longer a dashboard admin: back to their brands");
assert.deepEqual(back.tenants.map((t) => t.name), ["Aroma"]);
console.log("  ✓ the dashboard's admin flag decides the role here, both ways");

await sys(`insert into users (agency_id, email, name, password_hash, role) values ($1, 'owner@fourdm.test', 'Owner', $2, 'agency_admin')`, [a.id, hashPassword("first-run-password")]);
const owner = (await gatewayAuth({ email: "owner@fourdm.test", isAdmin: false }))!;
assert.equal(owner.role, "agency_admin", "whoever ran first-run setup keeps agency admin");
assert.equal(owner.tenants.length, 2, "and every brand");
assert.equal((await allotments(a.id)).find((p) => p.email === "owner@fourdm.test")!.role, "agency_admin", "the Admin page is told so");
console.log("  ✓ the first-run owner, not a dashboard admin, keeps their role and every brand");

console.log("gateway-test: all passed");
process.exit(0);
