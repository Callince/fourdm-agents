import { z } from "zod";
import { authed, body, forbidden } from "@/server/http";
import { setActiveTenant } from "@/server/auth";
import { portalSetBrand, portalToken } from "@/server/portal";

export const POST = authed(async ({ req, auth }) => {
  const { tenantId } = await body(req, z.object({ tenantId: z.string().uuid() }));
  // The switcher only accepts a tenant from this user's authorized list.
  if (!auth.tenantIds.includes(tenantId)) throw forbidden("You aren't authorized for that brand");
  if (auth.role === "client_user") await portalSetBrand((await portalToken()) ?? "", tenantId);
  else await setActiveTenant(tenantId);
  return { ok: true };
});
