import { tenantRoute } from "@/server/http";
import { recentEvents } from "@/server/ingest/collector";
import { liveStats, pendingRollup } from "@/server/ingest/live";

/**
 * GET /api/ingest/live — install verification for Settings: the last 50 events received for the
 * active brand (type, category, truncated anon id, path, received_at), counts for the last 5 minutes
 * and 24 hours, and in-process counters of dropped events by reason since the server started.
 */
export const GET = tenantRoute(async ({ auth }) => {
  const { events, counts } = await recentEvents(auth.tenantId);
  const s = liveStats(auth.tenantId);
  return {
    events,
    counts,
    dropped: s.dropped,
    acceptedSinceBoot: s.acceptedSinceBoot,
    since: s.since,
    lastAcceptedAt: s.lastAcceptedAt,
    lastDropAt: s.lastDropAt,
    rollupPending: pendingRollup(auth.tenantId),
    receiving: counts.last5m > 0,
  };
});
