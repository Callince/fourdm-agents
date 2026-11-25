import { z } from "zod";
import { body, conflict, notFound, query, tenantRoute } from "@/server/http";
import { activeCampaign, getCampaign } from "@/server/campaigns";
import { audit } from "@/server/audit";
import { evaluateAlerts, resolveAlert, setLive, snapshot } from "@/server/tracking";
import { liveDashboard } from "@/server/tracking/live";

export const GET = tenantRoute(async ({ auth, req }) => liveDashboard(auth.tenantId, await activeCampaign(auth.tenantId, query(req).c)));

const Schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("go_live") }), z.object({ action: z.literal("pause") }), z.object({ action: z.literal("refresh") }),
  z.object({ action: z.literal("resolve"), id: z.string().uuid() }),
]);

/**
 * go_live — campaigns.status = 'live': scheduled PAID refreshes (DataForSEO / Ahrefs / Apify) are now allowed for this campaign.
 * pause   — back to 'built': paid refreshes stop; free refreshes and every stored reading stay.
 * refresh — recompute the funnel and the keyword status board from the stored rows now (free; no paid call).
 * resolve — close one alert.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const input = await body(req, Schema);
  if (input.action === "go_live" || input.action === "pause") {
    const r = await setLive(auth.tenantId, c.id, input.action === "go_live");
    if (!r) throw conflict("This campaign cannot go live yet", "Run the campaign builder through to the SEO campaign architect first — a campaign goes live once its plan is built.");
    await audit(null, auth, auth.tenantId, input.action === "go_live" ? "campaign.go_live" : "campaign.pause", c.id, { name: c.name });
    return { status: r.status, live: r.status === "live" };
  }
  if (input.action === "resolve") {
    const r = await resolveAlert(auth.tenantId, c.id, input.id);
    if (!r) throw notFound("Open alert");
    return { resolved: r.id };
  }
  if (c.status !== "built" && c.status !== "live") throw conflict("There is nothing to refresh yet", "The live readings start once the campaign builder has finished.");
  const fresh = await getCampaign(auth.tenantId, c.id);
  const snaps = await snapshot(auth.tenantId, fresh, ["funnel", "status_board"]);
  const alerts = await evaluateAlerts(auth.tenantId, fresh);
  return { refreshed: Object.keys(snaps), new_alerts: alerts };
}, { min: "analyst" });
