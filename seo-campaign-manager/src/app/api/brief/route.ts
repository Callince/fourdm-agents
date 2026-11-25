import { authed, body, forbidden } from "@/server/http";
import { setActiveTenant } from "@/server/auth";
import { audit } from "@/server/audit";
import { BriefInput, saveBrief } from "@/server/brief";

/** Create or update the campaign brief. Creating one for a new brand name creates that brand. */
export const POST = authed(async ({ req, auth }) => {
  const input = await body(req, BriefInput);
  // Editing an existing brief stays inside the active brand; a new brief may create a brand (admins only).
  const active = auth.tenants.find((t) => t.id === auth.tenantId);
  const sameBrand = active && !active.isDemo && active.name.toLowerCase() === input.brand.toLowerCase();
  if (!input.id && !sameBrand && auth.role !== "agency_admin" && !auth.tenants.some((t) => t.name.toLowerCase() === input.brand.toLowerCase()))
    throw forbidden("Only an agency admin can start a brief for a new brand");
  const r = await saveBrief(auth.agencyId, input.id ? auth.tenantId : null, input);
  if (r.tenantId !== auth.tenantId) await setActiveTenant(r.tenantId);
  await audit(null, auth, r.tenantId, input.id ? "brief.update" : "brief.create", r.campaign.id, { brand: input.brand });
  return { campaign: r.campaign, tenantId: r.tenantId, switchedBrand: r.tenantId !== auth.tenantId, createdBrand: r.createdBrand };
});
