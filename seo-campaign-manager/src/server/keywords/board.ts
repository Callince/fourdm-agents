import "server-only";
import { sys, tx } from "../db";
import { brandDomain, type Campaign } from "../campaigns";
import { exportCsv } from "../agents/data";
import { runPy } from "../py";
import type { Prior } from "../agents/types";
import { relevanceProfile } from "../relevance";

export const TOLERANCE = 1;
export const BOARD_QUERIES = 3000;

export type BoardKeyword = {
  keyword: string; cluster: string; kw_type: string; status: "winning" | "lost" | "retention"; ai: boolean; ai_source: string | null; sub_tags: string[];
  pos_prev: number | null; pos_now: number | null; delta: number | null; url: string; clicks: number | null; impressions: number | null; clicks_prev: number | null; impressions_prev: number | null;
  reason: string; reason_basis: "evidence" | "inferred"; reason_check: string; checks: { check: string; text: string; ref: string }[]; action: string; strategy: string; priority: 1 | 2 | 3 | 4; worded_by?: "model";
};
export type W = {
  from: string | null; to: string | null; prev_from: string | null; prev_to: string | null;
  counts: { winning: number; lost: number; retention: number; ai: number };
  clicks_at_stake: { winning: number; lost: number; retention: number; ai?: number };
  clicks_lost?: number; clicks_at_stake_note?: string; keywords: BoardKeyword[]; keywords_total: number; sub_tag_counts: Record<string, number>; reason_counts: Record<string, number>; evidence_share?: number | null;
};
export type Classified = { has_data: boolean; as_of: string | null; windows: Record<string, W>; tolerance: Record<string, unknown>; by_cluster: Record<string, unknown>[] };

const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const a = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const pathOf = (u: string) => u.replace(/^https?:\/\/[^/]+/i, "") || "/";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** past.clusters → {cluster: example queries} — the seeds every agent clusters with. */
export function seedsFrom(prior: Prior): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of a(o(prior.past?.output).clusters)) {
    const r = o(c);
    const name = typeof r.cluster === "string" ? r.cluster : "";
    const qs = a(r.top_queries).map((x) => (typeof x === "string" ? x : typeof o(x).query === "string" ? (o(x).query as string) : typeof o(x).keyword === "string" ? (o(x).keyword as string) : "")).filter(Boolean);
    if (name && qs.length) out[name] = qs.slice(0, 40);
  }
  return out;
}

export function ctrCurveFrom(prior: Prior): { position: number; ctr: number; impressions?: number }[] {
  return a(o(prior.past?.output).ctr_curve).map(o).filter((r) => typeof r.position === "number" && typeof r.ctr === "number") as { position: number; ctr: number }[];
}

function seasonalityFrom(prior: Prior): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of a(o(o(prior.brand?.output).category).seasonality)) {
    const r = o(s);
    const idx = typeof r.index === "number" ? r.index : null;
    if (idx == null) continue;
    let m: number | null = null;
    if (typeof r.month === "number") m = r.month;
    else if (typeof r.month === "string") {
      const t = r.month.trim().toLowerCase();
      if (/^\d{4}-\d{2}/.test(t)) m = Number(t.slice(5, 7));
      else if (/^\d{1,2}$/.test(t)) m = Number(t);
      else if (MONTHS.indexOf(t.slice(0, 3)) >= 0) m = MONTHS.indexOf(t.slice(0, 3)) + 1;
    }
    if (m && m >= 1 && m <= 12) out[String(m)] = idx;
  }
  return out;
}

/**
 * Classify every owned keyword for both windows. Reads stored rows only (Search Console, rank history, competitor
 * rank snapshots, results pages, AI probes, backlinks, update log) plus what upstream agents found (technical issues,
 * decaying pages, seasonality). No network, no model. Used by the analyser agent and by the live status board.
 */
export async function classifyKeywords(tenantId: string, campaign: Campaign, prior: Prior, opts: { limit?: number; log?: (m: string) => void } = {}): Promise<{ result: Classified; sources: string[]; gaps: string[] }> {
  const cid = campaign.id;
  const brand = brandDomain(campaign);
  const sources: string[] = [], gaps: string[] = [];
  const counts = await tx([tenantId], async (q) => ({
    gsc: (await q.one<{ n: number }>(`select count(*)::int n from (select 1 from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' limit 1) x`, [tenantId]))?.n ?? 0,
    // the newest Search Console day, read once and passed as a parameter (a join on it can plan badly on stale statistics)
    last: (await q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from gsc_rows where tenant_id = $1 and search_type = 'web'`, [tenantId]))?.d ?? "1900-01-01",
    rh: (await q.one<{ n: number }>(`select count(*)::int n from (select 1 from rank_history where campaign_id = $1 and source <> 'gsc' and position is not null limit 1) x`, [cid]))?.n ?? 0,
    comp: (await q.one<{ n: number }>(`select count(distinct fetched_at::date)::int n from domain_keywords where campaign_id = $1 and not is_brand`, [cid]))?.n ?? 0,
    serp: (await q.one<{ n: number }>(`select count(*)::int n from (select 1 from serp_rows where campaign_id = $1 limit 1) x`, [cid]))?.n ?? 0,
  }));
  if (counts.gsc) sources.push("Search Console daily positions by query and page (gsc_rows)");
  else gaps.push("Search Console is not connected (or has no query rows) — keyword status rests on rank-tracker history only, with no clicks.");
  if (counts.rh) sources.push("rank-tracker history (rank_history)");
  if (!counts.gsc && !counts.rh) {
    gaps.push("No ranking history is stored for this brand yet — nothing can be classified.");
  }
  if (counts.comp >= 2) sources.push(`competitor rank snapshots on ${counts.comp} dates (domain_keywords)`);
  else gaps.push("Fewer than two dated competitor rank snapshots are stored, so the 'competitor moved' check cannot fire yet.");
  if (counts.serp) sources.push("results-page rows (serp_rows)");
  else gaps.push("No results pages are stored, so the SERP-feature and intent checks cannot fire.");

  const t0 = Date.now();
  const main = await exportCsv(tenantId, `
    with daily as materialized (
      select g.query, g.date, sum(g.clicks)::float clicks, sum(g.impressions)::float impressions, (sum(g.position * greatest(g.impressions, 1)) / sum(greatest(g.impressions, 1)))::float pos
        from gsc_rows g where g.tenant_id = $1 and g.search_type = 'web' and g.query <> '' and g.date > $3::date - 120 group by 1, 2),
    top as materialized (select query from daily group by query order by sum(clicks) desc, sum(impressions) desc limit ${BOARD_QUERIES})
    select d.query keyword, to_char(d.date,'YYYY-MM-DD') date, d.clicks, d.impressions, d.pos "position", '' url, 'gsc' source from daily d join top t on t.query = d.query
    union all
    select r.keyword, to_char(r.date,'YYYY-MM-DD'), 0, 0, r.position, r.url, r.source from rank_history r
     where r.campaign_id = $2 and r.source <> 'gsc' and r.position is not null
       and r.date > (select coalesce(max(date), current_date) from rank_history where campaign_id = $2 and source <> 'gsc') - 120`, [tenantId, cid, counts.last]);
  const tA = Date.now();
  const pages = await exportCsv(tenantId, `
    select g.query, g.page, sum(g.clicks)::float clicks, sum(g.impressions)::float impressions from gsc_rows g
     where g.tenant_id = $1 and g.search_type = 'web' and g.query <> '' and g.page <> '' and g.date > $2::date - 60 group by 1, 2 order by 4 desc limit 60000`, [tenantId, counts.last]);
  const tB = Date.now();
  const comp = await exportCsv(tenantId, `select domain, keyword, position::float "position", url, to_char(fetched_at,'YYYY-MM-DD') at from domain_keywords
     where campaign_id = $1 and not is_brand and position is not null and fetched_at > now() - interval '135 days'`, [cid]);
  const tC = Date.now();
  const serp = await exportCsv(tenantId, `select keyword, kind, rank, domain, url from serp_rows where campaign_id = $1`, [cid]);

  const t1 = Date.now();
  const ctxRows = await tx([tenantId], async (q) => ({
    ai: await q.q<{ k: string; src: string }>(
      `select lower(prompt) k, 'AI answer (' || engine || ')' src from ai_probes where campaign_id = $1 and (cited is true or mentioned is true) group by 1, 2
       union select lower(keyword), 'AI overview citation' from serp_rows where campaign_id = $1 and kind = 'ai_overview' and domain = $2 group by 1`, [cid, brand]),
    probes: (await q.one<{ n: number }>(`select count(*)::int n from ai_probes where campaign_id = $1`, [cid]))?.n ?? 0,
    links: await q.q<{ target_url: string; lost: number; domains: string[] }>(
      `select target_url, count(distinct ref_domain)::int lost, (array_agg(distinct ref_domain))[1:5] domains from backlinks
        where campaign_id = $1 and is_brand and lost and target_url <> '' and (last_seen is null or last_seen > current_date - 130) group by 1`, [cid]),
    tracked: await q.q<{ keyword: string; cluster: string; kw_type: string }>(`select keyword, cluster, kw_type from tracked_keywords where campaign_id = $1`, [cid]),
  }));
  const tAlgo = Date.now();
  const algo = await sys<{ date: string; engine: string; title: string; kind: string; url: string }>(
    `select to_char(date,'YYYY-MM-DD') date, engine, title, kind, url from algo_updates where date is not null and date > current_date - 130 and official order by date`).catch(() => []);
  if (ctxRows.probes) sources.push("AI probe results (ai_probes)");
  else if (!counts.serp) gaps.push("No AI probe or AI-overview rows are stored, so no keyword can carry the AI flag yet.");
  if (algo.length) sources.push(`${algo.length} official search-engine updates in the last 130 days (algo_updates)`);
  else gaps.push("No official search-engine update is logged for the last 130 days, so the 'algorithm update' check had nothing to test.");

  const technical: Record<string, string[]> = {};
  const issues = a(o(prior.technical?.output).issues).map(o);
  for (const i of issues) {
    if (i.severity !== "critical" && i.severity !== "high") continue;
    for (const u of a(i.sample_urls)) if (typeof u === "string" && u) (technical[pathOf(u)] ??= []).push(String(i.check ?? i.id ?? "technical issue").slice(0, 120));
  }
  if (prior.technical) sources.push("technical audit findings (technical agent)");
  else gaps.push("The technical audit has not run (or is out of scope), so the 'technical cause' check had nothing to test.");
  if (!ctxRows.links.length) gaps.push("No lost backlinks are stored for the brand, so the 'links lost' check had nothing to test.");
  else sources.push("lost backlinks (backlinks)");
  const decayed = a(o(o(prior.past?.output).pages).decayed).map((x) => (typeof x === "string" ? x : typeof o(x).page === "string" ? (o(x).page as string) : typeof o(x).url === "string" ? (o(x).url as string) : "")).filter(Boolean);
  if (!prior.past) gaps.push("The past-performance analysis has not run, so decaying pages are unknown to the 'content outdated' check.");
  const seasonality = seasonalityFrom(prior);

  const sec = (a: number, b: number) => ((b - a) / 1000).toFixed(1);
  opts.log?.(`Read ${main.rows.toLocaleString("en-IN")} keyword-day rows (${sec(t0, tA)}s), ${pages.rows.toLocaleString("en-IN")} query-page rows (${sec(tA, tB)}s), ${comp.rows.toLocaleString("en-IN")} competitor positions (${sec(tB, tC)}s), ${serp.rows.toLocaleString("en-IN")} results-page rows (${sec(tC, t1)}s) and the evidence stores (${sec(t1, tAlgo)}s + ${sec(tAlgo, Date.now())}s).`);
  const result = await runPy<Classified>("analyser_classify", {
    path: main.path, pages_path: pages.path, comp_path: comp.path, serp_path: serp.path, brand_domain: brand, brand_terms: campaign.brand_terms, tolerance: TOLERANCE, windows: [30, 60],
    limit: opts.limit ?? 150, seeds: seedsFrom(prior), clusters: Object.fromEntries(ctxRows.tracked.filter((t) => t.cluster).map((t) => [t.keyword, t.cluster])),
    kw_types: Object.fromEntries(ctxRows.tracked.filter((t) => t.kw_type).map((t) => [t.keyword, t.kw_type])),
    ai: Object.fromEntries(ctxRows.ai.map((r) => [r.k, { source: r.src }])), algo, technical,
    links_lost: Object.fromEntries(ctxRows.links.map((l) => [pathOf(l.target_url), { lost: l.lost, domains: l.domains }])), decayed_pages: decayed, seasonality,
    _relevance: await relevanceProfile(tenantId, campaign),
  }, { timeoutMs: 240_000, onLog: opts.log });
  return { result, sources, gaps };
}
