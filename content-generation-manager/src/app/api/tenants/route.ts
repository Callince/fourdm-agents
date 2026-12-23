import { z } from "zod";
import { authed, body, forbidden } from "@/server/http";
import { createTenant } from "@/server/tenants";
import { setActiveTenant } from "@/server/auth";
import { audit } from "@/server/audit";

export const GET = authed(async ({ auth }) => ({ tenants: auth.tenants, activeTenantId: auth.tenantId }));

export const POST = authed(async ({ req, auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can add brands");
  const input = await body(
    req,
    z.object({
      name: z.string().trim().min(2, "Brand name is too short").max(80),
      domain: z.string().trim().max(120).regex(/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/.*)?$/i, "Enter a domain like brand.com").optional().or(z.literal("")),
      industry: z.string().trim().max(80).optional(),
      storeDetected: z.boolean().optional(),
    }),
  );
  const t = await createTenant(auth.agencyId, { ...input, domain: input.domain || null });
  await setActiveTenant(t.id);
  await audit(null, auth, t.id, "tenant.create", t.slug, { name: input.name });
  return t;
});
