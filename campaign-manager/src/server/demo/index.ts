import "server-only";
import { sys, sysOne, tx } from "../db";
import { createTenant } from "../tenants";
import { campaignMonths, parseBudget } from "../campaigns";
import { DEMO_BRAND, demoBrief } from "./brief";

/**
 * Demo brand: synthetic data that flows through the REAL pipeline (same tables, same Python,
 * same agents). Each slice seeds its own tables; a slice that fails to seed never blocks the rest.
 */
const SEEDERS: [string, () => Promise<{ seedDemo?: (tenantId: string, campaignId: string) => Promise<unknown> }>][] = [
  ["past campaigns", () => import("../pastdata/demo")],
  ["competitors", () => import("../competitors/demo")],
  ["first-party", () => import("../firstparty/demo")],
  ["leads", () => import("../leads/demo")],
];

const g = globalThis as unknown as { __pcmDemo?: Map<string, { state: "running" | "done" | "error"; step: string; error?: string }> };
const jobs = (g.__pcmDemo ??= new Map());
export const demoSeedStatus = (agencyId: string) => jobs.get(agencyId) ?? null;

export async function createDemoCampaign(agencyId: string): Promise<{ tenantId: string; campaignId: string }> {
  const existing = await sysOne<{ id: string }>(`select id from tenants where agency_id = $1 and is_demo limit 1`, [agencyId]);
  const tenantId = existing?.id ?? (await createTenant(agencyId, { name: DEMO_BRAND, domain: "voltramotors.example", industry: "Electric two-wheelers", isDemo: true })).id;
  const b = demoBrief();
  const budget = parseBudget(b.budget_text.replace(/Month (\d)/g, (_, n) => new Date(Date.UTC(Number(b.start_date.slice(0, 4)), Number(b.start_date.slice(5, 7)) - 1 + Number(n) - 1, 1)).toLocaleString("en", { month: "short", timeZone: "UTC" })), campaignMonths(b));
  const row = await tx([tenantId], async (q) => {
    const have = await q.one<{ id: string }>(`select id from campaigns where tenant_id = $1 and is_demo limit 1`, [tenantId]);
    if (have) return have;
    return q.one<{ id: string }>(
      `insert into campaigns (tenant_id, name, brand, category, brand_url, landing_url, start_date, end_date, geography, competitors, budget_text, budget, objective, mediums, status, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'connected',true) returning id`,
      [tenantId, b.name, b.brand, b.category, b.brand_url, b.landing_url, b.start_date, b.end_date, b.geography, JSON.stringify(b.competitors), b.budget_text, JSON.stringify(budget), b.objective, JSON.stringify(b.mediums)]);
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
