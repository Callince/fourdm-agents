// The overview reports which brand it is showing (brand.id), and it is the same brand the sidebar's
// switcher gets from getAuth — so the overview page can tell when the sidebar is stale and refresh it.
//   bash scripts/fixer-test.sh scripts/overview-brand-test.mts
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
// Next's server sets this before its request code loads; do the same, then load Next and the route.
(globalThis as unknown as { AsyncLocalStorage: typeof AsyncLocalStorage }).AsyncLocalStorage = AsyncLocalStorage;
const { NextRequest } = await import("next/server");
const { RequestCookies } = await import("next/dist/compiled/@edge-runtime/cookies");
const { RequestCookiesAdapter } = await import("next/dist/server/web/spec-extension/adapters/request-cookies");
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external");
const { fixture } = await import("./_fixture.mts");
const { sys, sysOne } = await import("@/server/db");
const { getAuth, sha256, SESSION_COOKIE } = await import("@/server/auth");
const { createTenant } = await import("@/server/tenants");
const { GET } = await import("@/app/api/overview/route");

const f = await fixture();
const user = (await sysOne<{ id: string }>(`select id from users where agency_id = $1 limit 1`, [f.agencyId]))!;

/** Run fn as if inside a signed-in request: a real session row, read back through next/headers cookies(). */
async function asUser<T>(userId: string, activeTenantId: string | null, fn: () => Promise<T>): Promise<T> {
  const token = crypto.randomBytes(16).toString("hex");
  await sys(`insert into sessions (token_hash, user_id, active_tenant_id, expires_at) values ($1,$2,$3, now() + interval '1 day')`, [sha256(token), userId, activeTenantId]);
  const cookies = RequestCookiesAdapter.seal(new RequestCookies(new Headers({ cookie: `${SESSION_COOKIE}=${token}` })));
  const work = { route: "/api/overview" } as unknown as Parameters<typeof workAsyncStorage.run>[0];
  const unit = { type: "request", phase: "render", cookies } as unknown as Parameters<typeof workUnitAsyncStorage.run>[0];
  return workAsyncStorage.run(work, () => workUnitAsyncStorage.run(unit, fn));
}
const overview = async () => (await GET(new NextRequest("http://localhost/api/overview"), { params: Promise.resolve({}) })).json() as Promise<{ brand: { id: string; name: string; is_demo: boolean } | null }>;

// 1 — a session that never picked a brand (fresh setup, demo loaded in the background) shows the demo brand.
const [o1, a1] = await asUser(user.id, null, async () => [await overview(), await getAuth()] as const);
assert.ok(o1.brand, "overview returns the brand");
assert.equal(o1.brand!.id, f.tenantId, "overview reports the demo brand's id");
assert.equal(o1.brand!.id, a1!.tenantId, "overview brand = the brand the sidebar switcher is given");
assert.ok(o1.brand!.is_demo && o1.brand!.name, "name and demo flag still returned");

// 2 — after switching to a second brand, both agree on the new one.
const other = await createTenant(f.agencyId, { name: "Second Brand" });
const [o2, a2] = await asUser(user.id, other.id, async () => [await overview(), await getAuth()] as const);
assert.equal(o2.brand!.id, other.id, "overview follows the active brand");
assert.equal(o2.brand!.id, a2!.tenantId, "and still matches the sidebar");

// 3 — a workspace with no brand yet: brand is null, matching the sidebar's null tenantId.
const a3 = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Empty Agency') returning id`))!;
const u3 = (await sysOne<{ id: string }>(`insert into users (agency_id, email, name, password_hash, role) values ($1,'empty@example.com','Empty','x','agency_admin') returning id`, [a3.id]))!;
const [o3, auth3] = await asUser(u3.id, null, async () => [await overview(), await getAuth()] as const);
assert.equal(o3.brand, null, "no brand yet → brand is null");
assert.equal(auth3!.tenantId, null, "and the sidebar has no brand either");

console.log("overview brand OK");
process.exit(0);
