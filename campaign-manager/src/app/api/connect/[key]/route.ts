import { z } from "zod";
import { tenantRoute, body, query, bad, notFound } from "@/server/http";
import { audit } from "@/server/audit";
import { catalogItem, type Route } from "@/server/connect/catalog";
import { guard } from "@/server/connect/api";
import { resolveAccess } from "@/server/connect/creds";
import { listAccounts } from "@/server/connect/sources";
import { deleteConnection, getConnection, mergeConfig, saveConnection } from "@/server/connect/store";
import { verifyConnection } from "@/server/connect/verify";
import { startPull } from "@/server/connect/api";
import { isDemoTenant } from "@/server/connect/store";

/** Check the connection; the moment it is ready its history is fetched — nobody has to remember to press a button. */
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

/** Accounts the chosen route can see, for the picker. Lists only — nothing is pulled or stored. */
export const GET = tenantRoute<{ key: string }>(async ({ auth, req, params }) => {
  const i = item(params.key);
  const route = RouteZ.safeParse(query(req).route ?? "windsor");
  if (!route.success || !i.routes.includes(route.data as Route)) throw bad(`${i.label} can't be connected through that route`);
  return guard(async () => ({ key: i.key, route: route.data, listings: await listAccounts(i, await resolveAccess(auth.tenantId, i, route.data as Route)) }));
}, { min: "analyst" });

const Save = z.object({
  route: RouteZ,
  accounts: z.array(z.object({ id: z.string().min(1).max(400), name: z.string().max(300).default(""), connector: z.string().max(60).optional(), windsor: z.string().max(40).optional() })).min(1, "Pick at least one account").max(25),
});

/** Save the brand's selection, then prove it: a scoped pull of a small recent window. */
export const PUT = tenantRoute<{ key: string }>(async ({ auth, req, params }) => {
  const i = item(params.key);
  const input = await body(req, Save);
  if (!i.routes.includes(input.route)) throw bad(`${i.label} can't be connected through that route`);
  await saveConnection(auth.tenantId, i.key, input.route, input.accounts);
  await audit(null, auth, auth.tenantId, "connect.save", i.key, { route: input.route, accounts: input.accounts.map((a) => a.id) });
  return guard(() => verifyThenPull(auth.tenantId, i.key));
}, { min: "analyst" });

/** Run the access check again. */
export const POST = tenantRoute<{ key: string }>(async ({ auth, params }) => {
  const i = item(params.key);
  if (!(await getConnection(auth.tenantId, i.key))) throw notFound("Connection");
  return guard(() => verifyThenPull(auth.tenantId, i.key));
}, { min: "analyst" });

const Patch = z.object({ lead_events: z.array(z.string().min(1).max(80)).max(8) });

/** Per-connection settings (GA4: which event names count as leads). */
export const PATCH = tenantRoute<{ key: string }>(async ({ auth, req, params }) => {
  const i = item(params.key);
  const input = await body(req, Patch);
  if (!(await getConnection(auth.tenantId, i.key))) throw notFound("Connection");
  await mergeConfig(auth.tenantId, i.key, { lead_events: [...new Set(input.lead_events.map((e) => e.trim()).filter(Boolean))] });
  return getConnection(auth.tenantId, i.key);
}, { min: "analyst" });

/** Disconnect. Rows already pulled stay in the warehouse (they are the brand's own history). */
export const DELETE = tenantRoute<{ key: string }>(async ({ auth, params }) => {
  const i = item(params.key);
  await deleteConnection(auth.tenantId, i.key);
  await audit(null, auth, auth.tenantId, "connect.remove", i.key);
  return { ok: true };
}, { min: "analyst" });
