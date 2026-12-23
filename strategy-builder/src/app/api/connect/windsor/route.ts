import { z } from "zod";
import { bad, body, tenantRoute, unprocessable } from "@/server/http";
import { audit } from "@/server/audit";
import { KeyError } from "@/server/settings";
import { addWindsorAccount, removeWindsorAccount, testWindsorAccount } from "@/server/connect/keys";

/** Windsor.ai accounts (API keys) beyond the main one in Settings. Workspace-wide, like every key; nothing secret is returned. */
const keyError = (e: unknown) => (e instanceof KeyError ? unprocessable(e.message, e.hint) : e);

/** Add a Windsor.ai account: a name and its API key. Windsor is asked first; a key it rejects is not saved. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { label, value } = await body(req, z.object({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(4000) }));
  try {
    const r = await addWindsorAccount(auth.agencyId, auth.tenantId, label, value);
    await audit(null, auth, auth.tenantId, "credential.save", `windsor:${r.account.id}`, { label: r.account.label });
    return r;
  } catch (e) {
    throw keyError(e);
  }
}, { min: "admin", workspace: true });

/** Check that one Windsor.ai account's key still authenticates. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const { id } = await body(req, z.object({ id: z.string().trim().min(1).max(40) }));
  return { test: await testWindsorAccount(auth.tenantId, id) };
}, { min: "analyst", workspace: true });

/** Remove an added Windsor.ai account (the main one is managed in Settings). */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const id = req.nextUrl.searchParams.get("id")?.trim();
  if (!id) throw bad("Which Windsor.ai account?");
  try {
    const label = await removeWindsorAccount(auth.tenantId, id);
    if (label) await audit(null, auth, auth.tenantId, "credential.delete", `windsor:${id}`, { label });
    return { ok: true, removed: label };
  } catch (e) {
    throw keyError(e);
  }
}, { min: "admin", workspace: true });
