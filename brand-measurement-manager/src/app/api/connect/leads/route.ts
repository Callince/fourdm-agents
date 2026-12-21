import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { loadLeadSheet } from "@/server/connect/leads";

/** Read the lead sheet uploaded with the measurement brief into the lead table now, and say which columns were matched. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return loadLeadSheet(auth.tenantId, c.id);
}, { min: "analyst" });
