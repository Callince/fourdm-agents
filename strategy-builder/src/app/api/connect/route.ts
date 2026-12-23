import { z } from "zod";
import { bad, body, tenantRoute } from "@/server/http";
import { audit } from "@/server/audit";
import { SOURCES } from "@/server/connect/catalog";
import { overview, removeConnection, saveConnection } from "@/server/connect";

const Key = z.enum(SOURCES.map((s) => s.key) as [string, ...string[]]);

/** Everything the First-party data page shows. Contains no secret. */
export const GET = tenantRoute(async ({ auth }) => overview(auth.tenantId));

/** Keep the brand's account selection for one source, then check it live. An empty list removes the connection. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ key: Key, accounts: z.array(z.object({ id: z.string().trim().min(1).max(300), name: z.string().trim().max(300).default(""), via: z.string().trim().max(40).optional() })).max(10) }));
  const c = await saveConnection(auth.tenantId, input.key, input.accounts);
  await audit(null, auth, auth.tenantId, c ? "connection.save" : "connection.delete", input.key, { accounts: input.accounts.length });
  return { connection: c };
}, { min: "analyst" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const key = Key.safeParse(req.nextUrl.searchParams.get("key"));
  if (!key.success) throw bad("Unknown source");
  await removeConnection(auth.tenantId, key.data);
  await audit(null, auth, auth.tenantId, "connection.delete", key.data);
  return { ok: true };
}, { min: "analyst" });
