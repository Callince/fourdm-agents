import { z } from "zod";
import { tenantRoute, body, query, bad, notFound } from "@/server/http";
import { audit } from "@/server/audit";
import { catalogItem, isProviderKey, type Route } from "@/server/connect/catalog";
import { guard, startPull } from "@/server/connect/api";
import { KIND, removeCredential, resolveAccess } from "@/server/connect/creds";
import { listAccounts } from "@/server/connect/sources";
import { deleteConnection, getConnection, isDemoTenant, saveConnection } from "@/server/connect/store";
import { verifyConnection } from "@/server/connect/verify";
import { clearProviderStatusCache } from "@/server/providers";

/** Check the connection; the moment Search Console or GA4 is ready its history is fetched — nobody has to remember to press a button. */
async function verifyThenPull(tenantId: string, key: string) {
  const conn = await verifyConnection(tenantId, key);
  if (conn.status === "ready" && catalogItem(key)?.feeds !== "none" && !(await isDemoTenant(tenantId))) startPull(tenantId, undefined, "connect");
  return conn;
}

const RouteZ = z.enum(["windsor", "direct", "oauth"]);
const item = (key: string) => {
  const i = catalogItem(key);
  if (!i) throw notFound("Connection type");
  return i;
};
const isKeyKind = (key: string) => isProviderKey(key) || key === "bing_webmaster";

/** Accounts the chosen route can see, for the picker. Lists only — nothing is pulled or stored. */
export const GET = tenantRoute<{ key: string }>(async ({ auth, req, params }) => {
  const i = item(params.key);
  const route = RouteZ.safeParse(query(req).route ?? "windsor");
  if (i.kind !== "account" || !route.success || !i.routes.includes(route.data as Route)) throw bad(`${i.label} can't be connected through that route`);
  return guard(async () => ({ key: i.key, route: route.data, listings: await listAccounts(i, await resolveAccess(auth.tenantId, i, route.data as Route)) }));
}, { min: "analyst" });

const Save = z.object({
  route: RouteZ,
  accounts: z.array(z.object({ id: z.string().min(1).max(400), name: z.string().max(300).default(""), connector: z.string().max(60).optional() })).min(1, "Pick at least one account").max(10),
});

/** Save the brand's selection, then prove it: property match, history, and a scoped test pull. */
export const PUT = tenantRoute<{ key: string }>(async ({ auth, req, params }) => {
  const i = item(params.key);
  const input = await body(req, Save);
  if (i.kind !== "account" || !i.routes.includes(input.route)) throw bad(`${i.label} can't be connected through that route`);
  await saveConnection(auth.tenantId, i.key, input.route, input.accounts);
  await audit(null, auth, auth.tenantId, "connect.save", i.key, { route: input.route, accounts: input.accounts.map((a) => a.id) });
  return guard(() => verifyThenPull(auth.tenantId, i.key));
}, { min: "analyst" });

/** Run the access check again (accounts, paid-tool keys and Bing alike). */
export const POST = tenantRoute<{ key: string }>(async ({ auth, params }) => {
  const i = item(params.key);
  if (i.kind !== "account" && !isKeyKind(i.key)) throw bad(`${i.label} has nothing to check from here`);
  if (i.kind === "account" && !(await getConnection(auth.tenantId, i.key))) throw notFound("Connection");
  if (isProviderKey(i.key)) clearProviderStatusCache();
  return guard(() => verifyThenPull(auth.tenantId, i.key));
}, { min: "analyst" });

/** Disconnect. Rows already pulled stay (they are the brand's own history). For a key, this brand's own copy is removed from the vault. */
export const DELETE = tenantRoute<{ key: string }>(async ({ auth, params }) => {
  const i = item(params.key);
  await deleteConnection(auth.tenantId, i.key);
  if (isKeyKind(i.key)) {
    await removeCredential(auth.tenantId, KIND[i.key as "dataforseo" | "ahrefs" | "apify" | "bing_webmaster"]);
    clearProviderStatusCache();
  }
  await audit(null, auth, auth.tenantId, "connect.remove", i.key);
  return { ok: true };
}, { min: "analyst" });
