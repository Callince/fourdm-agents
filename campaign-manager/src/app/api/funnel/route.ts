import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { isRefreshing, isRunning, latestSnapshots } from "@/server/firstparty";
import type { FunnelPayload } from "@/server/firstparty/types";

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const plus = (d: Date | null | undefined, hours: number) => (d ? new Date(new Date(d).getTime() + hours * 3600_000).toISOString() : null);

/** The dashboard's read: the newest 2-hourly report snapshot, exactly as stored — nothing is recomputed or filled in here. */
export const GET = tenantRoute(async ({ auth, req }): Promise<FunnelPayload> => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const s = await latestSnapshots(auth.tenantId, c.id);
  const running = isRunning(c);
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, is_demo: c.is_demo, running, start_date: c.start_date, end_date: c.end_date, currency: c.budget?.currency || "INR" },
    rows: s.rows,
    snapshot: s.report?.data ?? null,
    report_at: iso(s.report?.at),
    analysed_at: iso(s.analysedAt),
    // Expected times: the scheduler analyses hourly and refreshes this dashboard every 2nd hour while the campaign runs.
    next_report_at: running ? plus(s.report?.at, 2) : null,
    next_hourly_at: running ? plus(s.hourlyAt ?? s.analysedAt, 1) : null,
    refreshing: isRefreshing(c.id),
  };
});
