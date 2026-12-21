import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { geoOf } from "@/server/geo";
import { ProviderUnavailable } from "@/server/providers";
import { brandDomain, competitorDomains, type Campaign } from "@/server/campaigns";
import { iso } from "@/lib/measure";
import { latestJob, startJob, type Job } from "../cache";
import type { Scope } from "../period";
import { backlinksSummary, SERP_DEPTH, serpPosition } from "./dfs";
import type { TrackResult } from "@/components/measure/seo/types";

/**
 * "Update rankings": positions, authority and AI-answer presence for the tracked keywords.
 *   - Always: weekly Search Console average positions are written to seo_rank_history as source 'gsc', so the page
 *     works with no paid key.
 *   - With a DataForSEO key: one neutral results page per tracked keyword (source 'dataforseo'), the link totals of
 *     the brand's domain (seo_authority) and one run of the AI probes (seo_ai_probes).
 * Every paid call goes through the shared provider client: budgeted, cached, and refused as ProviderUnavailable when
 * providers are off, the brand is the demo brand or the key is missing — which becomes a stated gap, never an error.
 */
export const TRACK_KIND = "seo_track", TRACK_KEY = "track";
export const NO_KEY_GAP = "Rank tracking needs a DataForSEO key — until then positions come from Search Console averages";
const MAX_KEYWORDS = 200;
const demoSrc = (c: Pick<Campaign, "is_demo">) => (c.is_demo ? `source = 'demo'` : `source <> 'demo'`);

/** Weekly Search Console average position per tracked keyword → seo_rank_history (source 'gsc'). Replaces the earlier backfill. */
export async function backfillGscRanks(tenantId: string, c: Pick<Campaign, "id" | "is_demo">): Promise<number> {
  return tx([tenantId], async (q) => {
    await q.q(`delete from seo_rank_history where campaign_id = $1 and source = 'gsc'`, [c.id]);
    const r = await q.q<{ n: number }>(
      `with ins as (
         insert into seo_rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
         select $1::uuid, $2::uuid, k.keyword, max(g.date), (sum(g.position * g.impressions) / sum(g.impressions))::float8, (array_agg(g.page order by g.clicks desc))[1], 'gsc'
           from seo_keywords k join gsc_rows g on g.tenant_id = $1 and lower(g.query) = k.keyword and g.search_type = 'web' and g.impressions > 0 and g.${demoSrc(c)}
          where k.campaign_id = $2 group by k.keyword, date_trunc('week', g.date)
         on conflict (campaign_id, keyword, date, source) do nothing returning 1)
       select count(*)::int n from ins`, [tenantId, c.id]);
    return r[0]?.n ?? 0;
  });
}

/** Run the backfill only when Search Console has newer days than the stored 'gsc' readings (cheap check). */
export async function ensureGscBackfill(tenantId: string, c: Pick<Campaign, "id" | "is_demo">): Promise<number> {
  const st = await tx([tenantId], (q) => q.one<{ kws: number; hist: string | null; gsc: string | null }>(
    `select (select count(*)::int from seo_keywords where campaign_id = $2) kws,
            (select to_char(max(date),'YYYY-MM-DD') from seo_rank_history where campaign_id = $2 and source = 'gsc') hist,
            (select to_char(max(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $1 and ${demoSrc(c)}) gsc`, [tenantId, c.id]));
  if (!st?.kws || !st.gsc || (st.hist && st.hist >= st.gsc)) return 0;
  return backfillGscRanks(tenantId, c);
}

export async function updateRankings(tenantId: string, c: Campaign, log: (line: string) => void = () => {}): Promise<TrackResult> {
  const gaps: string[] = [];
  const out: TrackResult = { keywords: 0, gsc_backfilled: 0, dataforseo_checked: 0, authority: false, ai_answers: 0, gaps, cost_usd: 0 };
  const kws = await tx([tenantId], (q) => q.q<{ keyword: string }>(`select keyword from seo_keywords where campaign_id = $1 order by (kw_type = 'brand'), volume desc nulls last, keyword`, [c.id]));
  out.keywords = kws.length;
  if (!kws.length) {
    gaps.push("No keywords are tracked yet. Add keywords or use Take from Search Console, then update again.");
    log(gaps[0]);
    return out;
  }
  // 1. Search Console averages — always.
  out.gsc_backfilled = await backfillGscRanks(tenantId, c);
  log(out.gsc_backfilled ? `Search Console: ${out.gsc_backfilled} weekly average positions stored for the tracked keywords.` : "Search Console has no rows for the tracked keywords, so no average positions could be stored.");
  if (!out.gsc_backfilled) gaps.push("Search Console has no query rows matching the tracked keywords. Connect Search Console and run Refresh data.");

  // 2. DataForSEO — positions, link totals, AI answers. The first refusal ends the paid part and is stated once.
  let down = null as string | null;
  const refuse = (e: unknown, what: string): boolean => {
    if (!(e instanceof ProviderUnavailable)) throw e;
    if (e.reason === "error") { log(`${what}: ${e.message}`); return false; }      // one failed call; the next may work
    down = e.reason === "no_key" ? NO_KEY_GAP + "." : `${NO_KEY_GAP}. (${e.message}${e.hint ? ` — ${e.hint}` : ""})`;
    gaps.push(down);
    log(down);
    return true;
  };
  const geo = geoOf(c).primary, own = brandDomain(c), today = iso(new Date());
  if (!own) { gaps.push("The brief has no brand website, so the brand cannot be found on a results page. Add it to the brief."); down = gaps[gaps.length - 1]; log(down); }
  const rows: { keyword: string; date: string; position: number | null; url: string }[] = [];
  let failed = 0;
  for (const { keyword } of kws.slice(0, MAX_KEYWORDS)) {
    if (down) break;
    try {
      const r = await serpPosition(tenantId, keyword, geo, own);
      out.cost_usd += r.costUsd;
      rows.push({ keyword, date: today, position: r.position, url: r.url });
      if (rows.length % 25 === 0) log(`Positions read for ${rows.length} of ${Math.min(kws.length, MAX_KEYWORDS)} keywords.`);
    } catch (e) {
      if (!refuse(e, `"${keyword}"`)) failed++;
    }
  }
  if (rows.length) {
    await tx([tenantId], (q) => q.q(
      `insert into seo_rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
       select $1::uuid, $2::uuid, keyword, date, position, coalesce(url, ''), 'dataforseo' from jsonb_to_recordset($3::jsonb) as x(keyword text, date date, position float8, url text)
       on conflict (campaign_id, keyword, date, source) do update set position = excluded.position, url = excluded.url`, [tenantId, c.id, JSON.stringify(rows)]));
    out.dataforseo_checked = rows.length;
    const found = rows.filter((r) => r.position != null).length;
    log(`DataForSEO: ${rows.length} keywords checked today, the brand found for ${found}. The first ${SERP_DEPTH} results are read; a keyword outside them is stored as not ranking.`);
    if (kws.length > MAX_KEYWORDS) gaps.push(`Only the first ${MAX_KEYWORDS} of ${kws.length} tracked keywords are checked on a results page in one update.`);
    if (failed) gaps.push(`${failed} keyword(s) could not be read on this update and keep their earlier reading.`);
  }
  if (!down && own) {
    try {
      const s = await backlinksSummary(tenantId, own);
      out.cost_usd += s.costUsd;
      if (s.ref_domains != null || s.backlinks != null) {
        await tx([tenantId], (q) => q.q(
          `insert into seo_authority (tenant_id, campaign_id, domain, is_brand, date, ref_domains, backlinks, domain_rank, new_ref_domains, lost_ref_domains, source) values ($1,$2,$3,true,$4::date,$5,$6,$7,$8,$9,'dataforseo')
           on conflict (campaign_id, domain, date, source) do update set ref_domains = excluded.ref_domains, backlinks = excluded.backlinks, domain_rank = excluded.domain_rank, new_ref_domains = excluded.new_ref_domains, lost_ref_domains = excluded.lost_ref_domains`,
          [tenantId, c.id, own, today, s.ref_domains, s.backlinks, s.domain_rank, s.new_ref_domains, s.lost_ref_domains]));
        out.authority = true;
        log(`Link totals stored for ${own}: a snapshot for ${today}. Change is measured between snapshots.`);
      } else gaps.push(`DataForSEO returned no link totals for ${own}.`);
    } catch (e) { refuse(e, "Link totals"); }
  }
  if (!down && own) {
    // The AI-answers pipeline (questions → models → ask → score → store → crawler access), each stage logged.
    const { runAiPipeline } = await import("./aipipe");
    const ai = await runAiPipeline(tenantId, c, log, { trigger: "update_rankings" });
    out.ai_answers = ai.answers;
    out.cost_usd += ai.cost_usd;
    for (const g of ai.gaps) if (!gaps.includes(g)) gaps.push(g);
  }
  out.cost_usd = Math.round(out.cost_usd * 10000) / 10000;
  log(`Done. Paid calls this update: $${out.cost_usd.toFixed(3)}.`);
  return out;
}

/** Start the job (or return the one already running). */
export const startTrack = (s: Scope): Promise<Job<TrackResult>> => startJob<TrackResult>(s, TRACK_KIND, TRACK_KEY, (log) => updateRankings(s.tenantId, s.campaign, log));
export const trackJob = (s: Scope) => latestJob<TrackResult>(s, TRACK_KIND, TRACK_KEY);
