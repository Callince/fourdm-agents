import "server-only";
import { sys, sysOne, tx } from "../db";
import { createTenant } from "../tenants";
import { DEMO_BRAND, DEMO_DOMAIN, demoBrief } from "./brief";

/**
 * Demo brand: synthetic data that flows through the REAL pipeline (same tables, same Python,
 * same agents). Each slice seeds its own tables; a slice that fails to seed never blocks the rest.
 */
const SEEDERS: [string, () => Promise<{ seedDemo?: (tenantId: string, campaignId: string) => Promise<unknown> }>][] = [
  ["ad accounts, GA4, Search Console, organic social and the lead sheet", () => import("../connect/demo")],
  ["platform rule base, competitor ads and the calibration set", () => import("../market/demo")],
];

const g = globalThis as unknown as { __pamDemo?: Map<string, { state: "running" | "done" | "error"; step: string; error?: string }> };
const jobs = (g.__pamDemo ??= new Map());
export const demoSeedStatus = (agencyId: string) => jobs.get(agencyId) ?? null;

export async function createDemoCampaign(agencyId: string): Promise<{ tenantId: string; campaignId: string }> {
  const existing = await sysOne<{ id: string }>(`select id from tenants where agency_id = $1 and is_demo limit 1`, [agencyId]);
  const tenantId = existing?.id ?? (await createTenant(agencyId, { name: DEMO_BRAND, domain: DEMO_DOMAIN, industry: "Electric two-wheelers", isDemo: true })).id;
  const b = demoBrief();
  const row = await tx([tenantId], async (q) => {
    const have = await q.one<{ id: string }>(`select id from campaigns where tenant_id = $1 and is_demo limit 1`, [tenantId]);
    if (have) return have;
    const cols = ["name", "brand", "category", "brand_url", "landing_urls", "start_date", "end_date", "geography", "languages", "competitors", "objective", "objective_type", "kpis_promised", "audit_question",
      "budget_text", "budget", "business_value", "brand_terms", "platforms", "next_campaign", "naming_hint", "depth", "cost_cap_usd", "modelled_ok"] as const;
    const v = (k: (typeof cols)[number]) => { const x = (b as Record<string, unknown>)[k]; return x !== null && typeof x === "object" ? JSON.stringify(x) : x; };
    return q.one<{ id: string }>(
      `insert into campaigns (tenant_id, ${cols.join(", ")}, status, is_demo) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(",")}, 'connected', true) returning id`,
      [tenantId, ...cols.map(v)]);
  });
  return { tenantId, campaignId: row!.id };
}

export async function seedDemo(agencyId: string) {
  const { tenantId, campaignId } = await createDemoCampaign(agencyId);
  for (const [label, load] of SEEDERS) {
    jobs.set(agencyId, { state: "running", step: label });
    try {
      const m = await load();
      if (m.seedDemo) await m.seedDemo(tenantId, campaignId);
    } catch (e) {
      console.error(`[demo] ${label}:`, e);
    }
  }
  await sys(`update tenants set setup_step = 3 where id = $1`, [tenantId]);
  return { tenantId, campaignId };
}

export function startDemoSeed(agencyId: string) {
  if (jobs.get(agencyId)?.state === "running") return;
  jobs.set(agencyId, { state: "running", step: "starting" });
  seedDemo(agencyId)
    .then(() => jobs.set(agencyId, { state: "done", step: "done" }))
    .catch((e) => jobs.set(agencyId, { state: "error", step: "failed", error: (e as Error).message }));
}
