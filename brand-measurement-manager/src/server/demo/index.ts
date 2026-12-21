import "server-only";
import { sys, sysOne, tx } from "../db";
import { createTenant } from "../tenants";
import { DEMO_BRAND, DEMO_DOMAIN, demoBrief } from "./brief";

/**
 * Demo brand: synthetic data that flows through the REAL pipeline (same tables, same Python,
 * same stages). Each seeder fills its own tables; one that fails never blocks the rest. A module that needs demo rows
 * of its own adds a seeder here: a file exporting `seedDemo(tenantId, campaignId)`.
 */
const SEEDERS: [string, () => Promise<{ seedDemo?: (tenantId: string, campaignId: string) => Promise<unknown> }>][] = [
  ["ad accounts, GA4, Search Console, organic social and the lead sheet", () => import("../connect/demo")],
];

const g = globalThis as unknown as { __bmmDemo?: Map<string, { state: "running" | "done" | "error"; step: string; error?: string }> };
const jobs = (g.__bmmDemo ??= new Map());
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

/** Module seeders that need the pipeline's output (campaign structure, daily facts). Run in order, after the build. */
const AFTER_BUILD: [string, () => Promise<(tenantId: string, campaignId: string) => Promise<unknown>>][] = [
  ["audience plan and funnel fill", async () => (await import("../measure/funnel/demo")).seedFunnelDemo],
  ["narratives", async () => (await import("../measure/narratives/demo")).seedNarrativeDemo],
  ["website pages and audience breakdowns", async () => (await import("../measure/site/demo")).seedSiteDemo],
  ["SEO keywords, rankings and work log", async () => (await import("../measure/seo/demo")).seedSeoDemo],
  ["audience segments (model training)", async () => (await import("../measure/segments/demo")).seedSegmentsDemo],
  ["brand connect score", async () => (await import("../measure/brand/demo")).seedBrandDemo],
];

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
  // The measurement modules read the pipeline's tables, so the data refresh runs before their own demo rows are added.
  jobs.set(agencyId, { state: "running", step: "refreshing the data (brief → ingest → features)" });
  try {
    const { isBuilding, startBuild } = await import("../agents/pipeline");
    await startBuild(tenantId, campaignId);
    const t0 = Date.now();
    while (isBuilding(campaignId) && Date.now() - t0 < 20 * 60_000) await new Promise((r) => setTimeout(r, 750));
  } catch (e) {
    console.error("[demo] data refresh:", e);
  }
  for (const [label, load] of AFTER_BUILD) {
    jobs.set(agencyId, { state: "running", step: label });
    try {
      await (await load())(tenantId, campaignId);
    } catch (e) {
      console.error(`[demo] ${label}:`, e);
    }
  }
  return { tenantId, campaignId };
}

export function startDemoSeed(agencyId: string) {
  if (jobs.get(agencyId)?.state === "running") return;
  jobs.set(agencyId, { state: "running", step: "starting" });
  seedDemo(agencyId)
    .then(() => jobs.set(agencyId, { state: "done", step: "done" }))
    .catch((e) => jobs.set(agencyId, { state: "error", step: "failed", error: (e as Error).message }));
}
