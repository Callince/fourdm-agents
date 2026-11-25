import "server-only";
import { sys, sysOne, tx } from "../db";
import { createTenant } from "../tenants";
import { DEMO_BRAND, DEMO_DOMAIN, demoBrief } from "./brief";

/**
 * Demo brand: synthetic data that flows through the REAL pipeline (same tables, same Python,
 * same agents). Each slice seeds its own tables; a slice that fails to seed never blocks the rest.
 */
const SEEDERS: [string, () => Promise<{ seedDemo?: (tenantId: string, campaignId: string) => Promise<unknown> }>][] = [
  ["Search Console and GA4 history", () => import("../connect/demo")],
  ["keywords, rankings and competitors", () => import("../keywords/demo")],
  ["site crawl", () => import("../crawl/demo")],
  ["backlinks, AI visibility and locations", () => import("../authority/demo")],
];

const g = globalThis as unknown as { __scmDemo?: Map<string, { state: "running" | "done" | "error"; step: string; error?: string }> };
const jobs = (g.__scmDemo ??= new Map());
export const demoSeedStatus = (agencyId: string) => jobs.get(agencyId) ?? null;

export async function createDemoCampaign(agencyId: string): Promise<{ tenantId: string; campaignId: string }> {
  const existing = await sysOne<{ id: string }>(`select id from tenants where agency_id = $1 and is_demo limit 1`, [agencyId]);
  const tenantId = existing?.id ?? (await createTenant(agencyId, { name: DEMO_BRAND, domain: DEMO_DOMAIN, industry: "Electric two-wheelers", isDemo: true })).id;
  const b = demoBrief();
  const row = await tx([tenantId], async (q) => {
    const have = await q.one<{ id: string }>(`select id from campaigns where tenant_id = $1 and is_demo limit 1`, [tenantId]);
    if (have) return have;
    return q.one<{ id: string }>(
      `insert into campaigns (tenant_id, name, brand, category, brand_url, site_scope, priority_pages, start_date, end_date, geography, languages, competitors, objective, targets, business_value, platform,
         seed_keywords, brand_terms, negative_terms, scope, depth, status, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'connected',true) returning id`,
      [tenantId, b.name, b.brand, b.category, b.brand_url, b.site_scope, JSON.stringify(b.priority_pages), b.start_date, b.end_date, b.geography, b.languages, JSON.stringify(b.competitors), b.objective,
        JSON.stringify(b.targets), JSON.stringify(b.business_value), JSON.stringify(b.platform), JSON.stringify(b.seed_keywords), JSON.stringify(b.brand_terms), JSON.stringify(b.negative_terms), JSON.stringify(b.scope), b.depth]);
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
