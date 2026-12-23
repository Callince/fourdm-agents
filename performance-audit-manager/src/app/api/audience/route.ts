import { tenantRoute, query } from "@/server/http";
import { activeCampaign, currencyOf } from "@/server/campaigns";
import { audienceRun, funnelFor, pathsFor, segmentsFor } from "@/server/audience";
import { fillCells } from "@/server/cells";
import { isBuilding } from "@/server/agents/pipeline";

type Any = Record<string, unknown>;
const arr = (v: unknown): Any[] => (Array.isArray(v) ? (v as Any[]) : []);
const rec = (v: unknown): Any => (v && typeof v === "object" && !Array.isArray(v) ? (v as Any) : {});

/**
 * Everything the Audience & funnel page shows, for the active audit. Filters: ?platform=, ?entity_key= (one campaign),
 * ?audience= (an audience type). The tier mix, funnel, segments and reading are the S7 stage's stored result — nothing is
 * recomputed here; only the path chart is re-read from ga4_paths for the selection.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qy = query(req);
  const c = await activeCampaign(auth.tenantId, qy.c);
  const head = { campaign: { id: c.id, name: c.name, brand: c.brand, currency: currencyOf(c), objective_type: c.objective_type, is_demo: c.is_demo, start_date: c.start_date, end_date: c.end_date }, running: isBuilding(c.id) };
  const run = await audienceRun(auth.tenantId, c.id);
  if (!run) return { ...head, ran: false };
  const o = run.output;
  const tiers = rec(o.tiers);
  const campaigns = arr(tiers.by_campaign).map((r) => ({ entity_key: String(r.entity_key ?? ""), platform: String(r.platform ?? ""), campaign: String(r.campaign ?? ""), audience_type: String(r.audience_type ?? ""), funnel_stage: String(r.funnel_stage ?? "") }));
  const platform = qy.platform && campaigns.some((x) => x.platform === qy.platform) ? qy.platform : undefined;
  const one = qy.entity_key ? campaigns.find((x) => x.entity_key === qy.entity_key) : undefined;
  const audience = qy.audience && campaigns.some((x) => x.audience_type === qy.audience) ? qy.audience : undefined;
  const window = rec(o.window) as { from?: string; to?: string };
  const [funnel, segments, paths] = await Promise.all([
    funnelFor(auth.tenantId, c.id, one ? { entity_key: one.entity_key } : { platform, audience_type: audience }),
    segmentsFor(auth.tenantId, c.id),
    one || platform ? pathsFor(auth.tenantId, c.id, { from: window.from ?? c.start_date, to: window.to ?? c.end_date }, one ? { platform: one.platform, campaign: one.campaign } : { platform }) : Promise.resolve(o.paths),
  ]);
  const display = new Map(Object.entries(rec(o.cell_display)).map(([k, v]) => [k, { display: String(v) }]));
  const fill = (s: unknown) => fillCells(typeof s === "string" ? s : "", display).text;
  const keep = (r: Any) => (!one || r.entity_key === one.entity_key) && (!platform || r.platform === platform) && (!audience || r.audience_type === audience);
  const extra = new Map(arr(o.segments).map((s) => [String(s.key), s]));
  return {
    ...head, ran: true, finished_at: run.finished_at, mode: run.mode, gate: run.gate,
    depth: o.depth, depth_note: o.depth_note, window: o.window,
    filters: { platforms: [...new Set(campaigns.map((x) => x.platform))], campaigns, audiences: [...new Set(campaigns.map((x) => x.audience_type).filter(Boolean))], applied: { platform: platform ?? null, entity_key: one?.entity_key ?? null, audience: audience ?? null } },
    tiers: { ...tiers, by_campaign: arr(tiers.by_campaign).filter(keep), by_platform: arr(tiers.by_platform).filter((r) => !platform || r.platform === platform), unmatched_campaigns: arr(tiers.unmatched_campaigns).filter((r) => !platform || r.platform === platform) },
    funnel: { ...funnel, labels: rec(o.funnel).labels, evaluation_basis: rec(o.funnel).evaluation_basis, category: rec(o.funnel).category, click_basis: rec(o.funnel).click_basis },
    paths,
    segments: segments.map((s) => ({ ...s, exclusions: (extra.get(s.key)?.exclusions as string[] | undefined) ?? [] })),
    overlap: o.overlap, overlap_basis: o.overlap_basis, overlap_threshold_pct: o.overlap_threshold_pct,
    attribution: o.attribution, lookalike: o.lookalike,
    reading: fill(o.reading), findings: arr(o.findings).map((f) => ({ ...f, text: fill(f.text) })), actions: arr(o.actions).map((a) => ({ ...a, detail: fill(a.detail) })),
    coverage: o.coverage,
  };
});
