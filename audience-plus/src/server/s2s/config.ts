import "server-only";
import { z } from "zod";
import type { Q } from "@/server/db";
import type { EffectiveConfig, S2SConfig } from "./types";

/**
 * S2S configuration lives in tenants.settings.s2s. Until an admin saves one, the effective config is derived
 * from the brand's own data: the most-researched topics/products (session topics ∪ products, by distinct
 * visitors), keywords from matching on-site search terms, and the states that produce leads and sessions.
 */

export const ConfigSchema = z.object({
  topics: z
    .record(z.string().trim().min(1).max(60), z.array(z.string().trim().min(1).max(80)).min(1).max(10))
    .refine((t) => Object.keys(t).length >= 1 && Object.keys(t).length <= 16, "Pick between 1 and 16 topics"),
  regions: z.array(z.string().trim().min(1).max(60)).min(1).max(36),
  domain: z.string().trim().max(200).regex(/^[a-z0-9.-]*$/i, "Just the domain, e.g. voltra.in").optional(),
  cadence: z.enum(["weekly", "daily", "manual"]).default("weekly"),
  maxSerpKeywords: z.number().int().min(0).max(200).default(20),
  regionalTrends: z.boolean().default(true),
  maxTrendsCalls: z.number().int().min(0).max(200).default(40),
  positionSource: z.enum(["auto", "dataforseo", "ahrefs", "none"]).default("auto"),
});
export type ConfigInput = z.infer<typeof ConfigSchema>;

export const DEFAULTS = { cadence: "weekly" as const, maxSerpKeywords: 20, regionalTrends: true, maxTrendsCalls: 40, positionSource: "auto" as const };

type TenantRow = { name: string; domain: string | null; is_demo: boolean; settings: Record<string, unknown> | null };

export async function effectiveConfig(q: Q, tenantId: string): Promise<EffectiveConfig> {
  const t = (await q.one<TenantRow>(`select name, domain, is_demo, settings from tenants where id = $1`, [tenantId]))!;
  const saved = (t.settings?.s2s ?? null) as Partial<S2SConfig> | null;
  const timezone = typeof t.settings?.timezone === "string" ? (t.settings.timezone as string) : "Asia/Kolkata";
  const base = { tenantDomain: t.domain, isDemo: t.is_demo, brand: t.name, timezone };
  if (saved?.topics && Object.keys(saved.topics).length && saved.regions?.length) {
    return {
      ...DEFAULTS,
      ...saved,
      topics: saved.topics,
      regions: saved.regions,
      isDefault: false,
      ...base,
    } as EffectiveConfig;
  }
  const derived = await deriveDefaults(q, tenantId, t.name);
  return { ...DEFAULTS, ...(saved ?? {}), ...derived, isDefault: true, ...base } as EffectiveConfig;
}

/** Topics (6 topics + 2 products by distinct visitors), keywords, and lead/session-producing states. */
export async function deriveDefaults(q: Q, tenantId: string, brand: string) {
  const topics = await q.q<{ k: string; kind: string; v: number }>(
    `select k, kind, count(distinct anon_id)::int v from (
        select anon_id, t k, 'topic' kind from session_rollup, unnest(topics) t where tenant_id = $1
        union all
        select anon_id, p k, 'product' kind from session_rollup, unnest(products) p where tenant_id = $1
      ) x where k is not null and k <> '' group by 1, 2 order by 3 desc limit 40`,
    [tenantId],
  );
  const picked = [...topics.filter((x) => x.kind === "topic").slice(0, 6), ...topics.filter((x) => x.kind === "product").slice(0, 2)];
  const terms = await q.q<{ term: string; n: number }>(
    `select dim_value term, sum(value)::int n from event_rollup where tenant_id = $1 and metric = 'search_term' and period = 'day' and dim_value <> '(none)'
      group by 1 order by 2 desc limit 200`,
    [tenantId],
  );
  const brandWord = brand.split(/\s+/)[0]?.toLowerCase() ?? "";
  const out: Record<string, string[]> = {};
  for (const tp of picked) {
    const key = tp.k;
    const head = tp.kind === "product" ? key.toLowerCase() : `${brandWord} ${key.replace(/-/g, " ")}`.trim();
    const tokens = key.toLowerCase().split(/[\s-]+/).filter((w) => w.length > 2 && w !== brandWord);
    const matches = terms.filter((x) => tokens.some((tok) => x.term.toLowerCase().includes(tok))).slice(0, 3).map((x) => x.term.toLowerCase());
    out[key] = [...new Set([head, ...matches])].slice(0, 4);
  }
  const regions = await q.q<{ region: string }>(
    `select region from (
        select region, count(*)::int n, 1 pri from leads where tenant_id = $1 and region is not null and region <> '' group by 1
        union all
        select geo_region, count(*)::int n, 2 pri from session_rollup where tenant_id = $1 and geo_region is not null and geo_region <> '' group by 1
      ) x group by region order by min(pri), sum(n) desc limit 16`,
    [tenantId],
  );
  return { topics: out, regions: regions.map((r) => r.region) };
}

export async function saveConfig(q: Q, tenantId: string, cfg: ConfigInput, locationCodes?: Record<string, number>) {
  const value: S2SConfig = { ...cfg, ...(locationCodes ? { locationCodes } : {}) };
  await q.q(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{s2s}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify(value)]);
  return value;
}

/** Merge a patch into the stored config (used by the collector to cache location codes). */
export async function patchStoredConfig(q: Q, tenantId: string, patch: Partial<S2SConfig>) {
  await q.q(
    `update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{s2s}', coalesce(settings->'s2s', '{}'::jsonb) || $2::jsonb, true) where id = $1`,
    [tenantId, JSON.stringify(patch)],
  );
}
