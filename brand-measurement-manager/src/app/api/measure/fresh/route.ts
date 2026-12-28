import { tenantRoute } from "@/server/http";
import { freshAt, runsToday } from "@/server/connect/api";

/** How fresh the brand's data is, for the period bar: when it was last read, and whether today keeps coming in (connect/api liveRefresh). */
export const GET = tenantRoute(async ({ auth }) => {
  const [at, win] = await Promise.all([freshAt(auth.tenantId), runsToday(auth.tenantId)]);
  const live = !!at && !!win && process.env.BMM_LIVE !== "off" && process.env.BMM_SCHEDULER !== "off";
  return { at, live, today: new Date().toISOString().slice(0, 10) };
});
