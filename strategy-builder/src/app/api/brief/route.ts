import { authed, body, forbidden } from "@/server/http";
import { setActiveTenant } from "@/server/auth";
import { audit } from "@/server/audit";
import { BriefInput, saveBrief } from "@/server/brief";

/** Create or update the strategy brief. A brief for a new brand (or group) creates that client workspace. */
export const POST = authed(async ({ req, auth }) => {
  const input = await body(req, BriefInput);
  const client = (input.is_group ? input.group_name : input.brands[0]?.name ?? "").trim();
  const active = auth.tenants.find((t) => t.id === auth.tenantId);
  const same = active && !active.isDemo && active.name.toLowerCase() === client.toLowerCase();
  if (!input.id && !same && auth.role !== "agency_admin" && !auth.tenants.some((t) => t.name.toLowerCase() === client.toLowerCase()))
    throw forbidden("Only an agency admin can start a brief for a new brand");
  const r = await saveBrief(auth.agencyId, input.id ? auth.tenantId : null, input);
  if (r.tenantId !== auth.tenantId) await setActiveTenant(r.tenantId);
  await audit(null, auth, r.tenantId, input.id ? "brief.update" : "brief.create", r.campaign.id, { client });
  return { campaign: r.campaign, tenantId: r.tenantId, switchedBrand: r.tenantId !== auth.tenantId, createdBrand: r.createdBrand };
});
