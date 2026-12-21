import "server-only";
import { tx, sysOne } from "@/server/db";
import { latestCampaign } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { AGENT_ORDER } from "@/server/agents/types";
import { demoSeedStatus } from "@/server/demo";
import { windowDays } from "@/lib/audit";

/**
 * The overview of the active brand: its active measurement brief, how much first-party data is stored (row counts and
 * the dates they span) and the demo brand's state. Every figure is read from the database — nothing is computed or
 * defaulted here; a value that does not exist yet is `null`.
 */
export type Who = { agencyId: string; tenantId: string | null; role: string; tenants: { id: string; name: string; isDemo: boolean }[] };
export type Coverage = { table: "ad_rows" | "ga4_rows" | "gsc_rows"; label: string; rows: number; from: string | null; to: string | null };

const SOURCES: { table: Coverage["table"]; label: string }[] = [
  { table: "ad_rows", label: "Paid media (ad rows)" },
  { table: "ga4_rows", label: "GA4 sessions" },
  { table: "gsc_rows", label: "Search Console" },
];

/** Is the demo brand there, and has its data been loaded? */
async function demoState(who: Who) {
  const job = demoSeedStatus(who.agencyId);
  const t = who.tenants.find((x) => x.isDemo) ?? null;
  let adRows: number | null = null;
  if (t) adRows = (await tx([t.id], (q) => q.one<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1`, [t.id])).catch(() => null))?.n ?? null;
  const state: "running" | "error" | "ready" | "empty" | "none" = job?.state === "running" ? "running" : job?.state === "error" ? "error" : t ? (adRows ? "ready" : "empty") : "none";
  return { state, step: job?.state === "running" ? job.step : null, error: job?.state === "error" ? job.error ?? "The demo brand could not be loaded." : null,
    tenant_id: t?.id ?? null, name: t?.name ?? null, ad_rows: adRows, active: !!t && t.id === who.tenantId, can_load: who.role === "agency_admin" };
}

export async function overviewFor(who: Who) {
  const demo = await demoState(who);
  // A new workspace has no brand yet: the start state, not an error.
  if (!who.tenantId) return { brand: null, demo, brief: null, stages: { done: 0, total: AGENT_ORDER.length }, data: [] as Coverage[] };
  const t = who.tenantId;
  const [c, tenant, data] = await Promise.all([
    latestCampaign(t),
    sysOne<{ name: string; is_demo: boolean }>(`select name, is_demo from tenants where id = $1`, [t]),
    Promise.all(SOURCES.map(async (s): Promise<Coverage> => {
      const r = await tx([t], (q) => q.one<{ rows: number; from: string | null; to: string | null }>(
        `select count(*)::int "rows", to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to" from ${s.table} where tenant_id = $1`, [t]));
      return { ...s, rows: r?.rows ?? 0, from: r?.from ?? null, to: r?.to ?? null };
    })),
  ]);
  const done = c ? (await tx([t], (q) => q.one<{ n: number }>(`select count(*)::int n from agent_runs where campaign_id = $1 and status = 'done' and agent = any($2::text[])`, [c.id, [...AGENT_ORDER]])))?.n ?? 0 : 0;
  return {
    brand: tenant, demo,
    brief: c ? { id: c.id, name: c.name, brand: c.brand, objective_type: c.objective_type, start_date: c.start_date, end_date: c.end_date, days: windowDays(c), is_demo: c.is_demo, building: isBuilding(c.id), updated_at: c.updated_at } : null,
    stages: { done, total: AGENT_ORDER.length }, data,
  };
}
export type OverviewPayload = Awaited<ReturnType<typeof overviewFor>>;
