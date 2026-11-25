import { tenantRoute, body, bad } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { ConfigSchema, deriveDefaults, effectiveConfig, saveConfig } from "@/server/s2s/config";
import { ahrefsKey, dfsCredentials, isPlaceholderDomain } from "@/server/connectors/market";
import { recompute } from "@/server/s2s/run";

/** GET /api/s2s/config — effective config (saved, or derived from the brand's data), defaults and market connectors. */
export const GET = tenantRoute(async ({ auth }) => {
  const { cfg, defaults, regionsSeen } = await tx([auth.tenantId], async (q) => {
    const cfg = await effectiveConfig(q, auth.tenantId);
    const defaults = await deriveDefaults(q, auth.tenantId, cfg.brand);
    const regionsSeen = await q.q<{ region: string; leads: number }>(
      `select region, count(*)::int leads from leads where tenant_id = $1 and coalesce(region, '') <> '' group by 1 order by 2 desc limit 40`,
      [auth.tenantId],
    );
    return { cfg, defaults, regionsSeen };
  });
  const [dfs, ahrefs] = await Promise.all([dfsCredentials(auth.tenantId).catch(() => null), ahrefsKey(auth.tenantId).catch(() => null)]);
  const domain = cfg.domain || cfg.tenantDomain;
  return {
    config: { topics: cfg.topics, regions: cfg.regions, domain: cfg.domain ?? "", cadence: cfg.cadence, maxSerpKeywords: cfg.maxSerpKeywords, regionalTrends: cfg.regionalTrends, maxTrendsCalls: cfg.maxTrendsCalls, positionSource: cfg.positionSource },
    isDefault: cfg.isDefault,
    isDemo: cfg.isDemo,
    tenantDomain: cfg.tenantDomain,
    domainUsable: !isPlaceholderDomain(domain),
    defaults,
    regionsSeen,
    market: { dataforseo: !!dfs, ahrefs: !!ahrefs },
  };
});

/** PUT /api/s2s/config — save topics / keywords / regions / cadence (admin). Recomputes in the background. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, ConfigSchema);
  const topics = Object.fromEntries(Object.entries(input.topics).map(([k, v]) => [k.trim(), [...new Set(v.map((x) => x.trim().toLowerCase()).filter(Boolean))]]));
  if (Object.values(topics).some((v) => !v.length)) throw bad("Every topic needs at least one keyword");
  const saved = await tx([auth.tenantId], async (q) => {
    const cur = await effectiveConfig(q, auth.tenantId);
    const out = await saveConfig(q, auth.tenantId, { ...input, topics, regions: [...new Set(input.regions)] }, cur.locationCodes);
    await audit(q, auth, auth.tenantId, "s2s.config", "tenants.settings.s2s", { topics: Object.keys(topics), regions: input.regions.length, cadence: input.cadence, maxSerpKeywords: input.maxSerpKeywords });
    return out;
  });
  void recompute(auth.tenantId).catch((e) => console.error("[s2s] recompute after config failed", (e as Error).message));
  return { config: saved, recomputing: true };
}, { min: "admin" });
