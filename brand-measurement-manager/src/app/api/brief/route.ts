import { z } from "zod";
import { authed, body, conflict, forbidden, tenantRoute } from "@/server/http";
import { setActiveTenant } from "@/server/auth";
import { audit } from "@/server/audit";
import { BriefInput, saveBrief } from "@/server/brief";
import { activeCampaign } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { setRunSettings } from "./settings";

/** Create or update the measurement brief. Creating one for a new brand name creates that brand. */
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

/**
 * Change one run setting of an existing audit without re-posting the whole brief: the run depth and/or the consent for
 * modelled public data. (The cost cap has its own endpoint, PUT /api/builder/budget.) Refused while the brief is running —
 * a run follows the plan it was priced with.
 */
export const PATCH = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, z.object({
    campaignId: z.string().uuid(),
    depth: z.enum(["lite", "standard", "deep"]).optional(),
    modelled_ok: z.boolean().nullable().optional(),
  }).refine((v) => v.depth !== undefined || v.modelled_ok !== undefined, { message: "Nothing to change", path: ["depth"] }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (isBuilding(c.id)) throw conflict("The data refresh is running", "Change the depth once the run has finished or been stopped.");
  const campaign = await setRunSettings(auth.tenantId, c.id, { depth: input.depth, modelled_ok: input.modelled_ok });
  await audit(null, auth, auth.tenantId, "brief.update", c.id, { depth: input.depth, modelled_ok: input.modelled_ok });
  return { campaign };
}, { min: "analyst" });
