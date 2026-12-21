import { z } from "zod";
import { body, tenantRoute, unprocessable } from "@/server/http";
import { audit } from "@/server/audit";
import { ConnectError } from "@/server/connect/google";
import { addWindsorKey, removeWindsorKey, windsorAccountList } from "@/server/connect/creds";

/** The Windsor.ai accounts this brand reads through: labels only, never a key. */
export const GET = tenantRoute(async ({ auth }) => ({ accounts: await windsorAccountList(auth.tenantId) }));

/** Add Windsor.ai accounts: one key or several pasted together. Each is checked with Windsor before it is sealed in the vault. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { api_key, label } = await body(req, z.object({ api_key: z.string().trim().min(8).max(6000), label: z.string().trim().max(60).optional() }));
  try {
    const result = await addWindsorKey(auth.tenantId, api_key, label);
    await audit(null, auth, auth.tenantId, "credential.save", "windsor");
    return { ...result, accounts: await windsorAccountList(auth.tenantId) };
  } catch (e) {
    if (e instanceof ConnectError) throw unprocessable(e.message, e.hint);
    throw e;
  }
}, { min: "admin" });

/** Stop reading through one Windsor.ai account (?n=<position in the list>). */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const n = z.coerce.number().int().min(0).max(50).parse(req.nextUrl.searchParams.get("n"));
  try {
    await removeWindsorKey(auth.tenantId, n);
  } catch (e) {
    if (e instanceof ConnectError) throw unprocessable(e.message, e.hint);
    throw e;
  }
  await audit(null, auth, auth.tenantId, "credential.delete", "windsor");
  return { ok: true, accounts: await windsorAccountList(auth.tenantId) };
}, { min: "admin" });
