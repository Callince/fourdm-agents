import { tenantRoute, body, ApiError } from "@/server/http";
import { tx } from "@/server/db";
import { getExperienceSettings, saveExperienceSettings, SettingsInput } from "@/server/behaviour/service";

/** GET /api/experience/settings — on/off (the "experience" category), sampling, anonymous tier, key sections. */
export const GET = tenantRoute(async ({ auth }) => tx([auth.tenantId], (q) => getExperienceSettings(q, auth.tenantId)));

/**
 * PUT /api/experience/settings (admin). Switching Experience analytics on or off changes the tracked
 * categories, so the consent notice is regenerated (new notice version: visitors are asked again).
 */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, SettingsInput);
  try {
    return await tx([auth.tenantId], (q) => saveExperienceSettings(q, auth, auth.tenantId, input));
  } catch (e) {
    if ((e as { code?: string }).code === "anon_ack")
      throw new ApiError(422, "acknowledgement_required", "Confirm the brand's legal sign-off to switch on anonymous heatmaps", "Type who approved it (name, role) in the acknowledgement field.", { anonTierAcknowledgement: "Required to switch the anonymous tier on" });
    throw e;
  }
}, { min: "admin" });
