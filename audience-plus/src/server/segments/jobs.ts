import "server-only";
import { tx } from "@/server/db";
import { refreshSegment } from "./service";

/**
 * Scheduler hook (imported by src/server/scheduler.ts as ./segments/jobs → tick).
 *   1. refresh active segments whose refresh_schedule matches this tick
 *      (rule segments re-evaluate their rules; cluster segments re-assign to the saved centroids)
 *   2. run the ad syncs whose schedule matches (a sync follows its segment's refresh)
 * A failure in one segment/destination never stops the rest; sync failures raise alerts in runSync.
 */
export async function tick(tenantId: string, kind: "minute" | "hourly" | "nightly") {
  if (kind === "minute") return { refreshed: 0, synced: 0, errors: [] as string[] };
  const errors: string[] = [];
  const segs = await tx([tenantId], (q) =>
    q.q<{ id: string; name: string }>(`select id, name from segments where tenant_id = $1 and status = 'active' and refresh_schedule = $2`, [tenantId, kind]),
  );
  let refreshed = 0;
  for (const s of segs) {
    try {
      await refreshSegment(tenantId, s.id);
      refreshed++;
    } catch (e) {
      errors.push(`segment "${s.name}": ${(e as Error).message}`);
      await tx([tenantId], (q) =>
        q.q(
          `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'segment_refresh_failed','warning',$2,$3,'/audience',$4)
           on conflict (tenant_id, dedupe_key) where resolved_at is null do update set detail = excluded.detail, created_at = now()`,
          [tenantId, `Segment "${s.name}" failed to refresh`, (e as Error).message.slice(0, 500), `segment-refresh:${s.id}`],
        ),
      ).catch(() => {});
    }
  }

  const dests = await tx([tenantId], (q) =>
    q.q<{ id: string }>(
      `select d.id from sync_destinations d join segments s on s.id = d.segment_id
        where d.tenant_id = $1 and d.schedule = $2 and d.status <> 'paused' and s.status = 'active'`,
      [tenantId, kind],
    ),
  );
  let synced = 0;
  if (dests.length) {
    const { runSync } = await import("@/server/adsync/run");
    for (const d of dests) {
      try {
        await runSync(tenantId, d.id, { trigger: "schedule" });
        synced++;
      } catch (e) {
        errors.push(`sync ${d.id}: ${(e as Error).message}`);
      }
    }
  }
  if (errors.length) throw new Error(`${errors.length} segment job(s) failed: ${errors.slice(0, 3).join(" | ")}`);
  return { refreshed, synced, errors };
}
