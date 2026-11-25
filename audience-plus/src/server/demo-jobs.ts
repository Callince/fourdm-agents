import "server-only";
import { seedDemoTenant } from "./seed";
import { sys } from "./db";

type Status = { state: "idle" | "running" | "done" | "failed"; startedAt?: number; error?: string; tenantId?: string };
const g = globalThis as unknown as { __apDemo?: Map<string, Status> };
const jobs = (g.__apDemo ??= new Map());

export function demoSeedStatus(agencyId: string): Status {
  return jobs.get(agencyId) ?? { state: "idle" };
}

/** Seeds the demo brand in the background; the UI polls /api/me for progress. */
export function startDemoSeed(agencyId: string) {
  const cur = jobs.get(agencyId);
  if (cur?.state === "running") return cur;
  const st: Status = { state: "running", startedAt: Date.now() };
  jobs.set(agencyId, st);
  seedDemoTenant(agencyId)
    .then(async (r) => {
      st.state = "done";
      st.tenantId = r.tenantId;
      // Make the demo brand active for any session that has no brand yet.
      await sys(`update sessions set active_tenant_id = $1 where active_tenant_id is null and user_id in (select id from users where agency_id = $2)`, [r.tenantId, agencyId]);
    })
    .catch(async (e) => {
      console.error("[demo seed]", e);
      // Never leave a half-built demo brand behind.
      await sys(`delete from tenants where agency_id = $1 and is_demo and created_at > to_timestamp($2 / 1000.0) - interval '5 seconds'`, [agencyId, st.startedAt]).catch(() => {});
      st.state = "failed";
      st.error = (e as Error).message;
    });
  return st;
}
