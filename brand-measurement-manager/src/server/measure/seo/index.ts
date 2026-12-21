import "server-only";
import { sys, tx } from "@/server/db";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { brandDomain, competitorDomains, competitorKey, currencyOf, type Campaign } from "@/server/campaigns";
import { addDays, comparePeriod, delta, type Period } from "@/lib/measure";
import { cached } from "../cache";
import type { Scope } from "../period";
import { SEO_BLOCKS, type SeoAchievements, type SeoBlockKey, type SeoBlocks, type SeoSummary } from "@/components/measure/seo/types";

/**
 * SEO achievements: what organic search achieved in the period, against the comparison period and the pre-campaign
 * baseline, and what it did for the brand. A measurement, never an audit — there is no issue list. The scores it carries grade what was achieved (visibility, positions, AI presence…), not the site's health.
 *
 * This file gathers the rows (aggregated in SQL, handed to Python as temp CSVs) and python/bmm/seowins computes every
 * figure. Clicks, impressions and position come from the site totals (`seo_site_daily`, the grain Google measures them
 * at); when that table is empty the query rows stand in and the result says "from query rows — undercounts rare queries".
 */

export const GRAIN_NOTE =
  "Clicks, impressions and position are read at the grain Search Console measures them: site totals per day. Query rows are used for splits only, because Google hides rare queries and their sum undercounts. " +
  "A Search Console position is an average over the searches where the site was shown; a tracker position is one neutral reading. Third-party link and AI figures are estimates and are labelled so.";

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Postgres word-boundary pattern for the brief's brand terms ("$^" matches nothing when there are none). */
export function brandPattern(c: Pick<Campaign, "brand_terms">): string {
  const terms = (c.brand_terms ?? []).map((t) => String(t).trim().toLowerCase()).filter((t) => t.length > 1);
  return terms.length ? `\\m(${terms.map(reEsc).join("|")})\\M` : "$^";
}

/** The pre-campaign baseline: the window of the same length as the period, ending the day before the brief starts. */
export function baselineOf(s: Pick<Scope, "campaign" | "days">): Period | null {
  const start = s.campaign.start_date;
  if (!start || s.days < 1) return null;
  return { from: addDays(start, -s.days), to: addDays(start, -1) };
}

/** Demo rows never stand in for a real brand, and a demo brief reads only demo rows. */
export const demoFilter = (c: Pick<Campaign, "is_demo">, col = "source") => (c.is_demo ? `${col} = 'demo'` : `${col} <> 'demo'`);

/** The one source of site totals used for a brand (two connections to the same property must not be added together). */
export async function siteSource(tenantId: string, c: Campaign): Promise<string | null> {
  const r = await tx([tenantId], (q) => q.one<{ source: string }>(
    `select source from seo_site_daily where tenant_id = $1 and segment = 'total' and ${demoFilter(c)} group by 1 order by count(*) desc, source limit 1`, [tenantId]));
  return r?.source ?? null;
}

const pagePath = (u: string) => (u.trim().replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "") || "/").toLowerCase();
const PAGE_KEY = `lower(coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(page, '^https?://[^/]+', '', 'i'), '[?#].*$', ''), '/+$', ''), ''), '/'))`;

/** Sessions GA4 attributes to an AI engine's site (ported from the SEO Campaign Manager's AI-visibility agent). */
const AI_REF = String.raw`(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)`;
const aiRefSql = (df: string) =>
  `select case when source_medium ~* 'chatgpt\\.com|chat\\.openai\\.com' then 'chatgpt' when source_medium ~* 'perplexity\\.ai' then 'perplexity' when source_medium ~* 'claude\\.ai' then 'claude'
               when source_medium ~* 'gemini\\.google\\.com' then 'gemini' else 'copilot' end engine,
          sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
     from ga4_rows where tenant_id = $1 and ${df} and source_medium ~* $4 and date between $2::date and $3::date group by 1 order by 2 desc`;

type Bundle = Record<string, unknown> & { paths: Record<string, string> };

/** Everything python/bmm/seowins needs for a scope. Returns the bundle and the temp files to remove afterwards. */
export async function bundle(s: Scope): Promise<{ input: Bundle; files: string[]; coverage: SeoAchievements["coverage"]; baseline: Period | null }> {
  const t = s.tenantId, c = s.campaign;
  const P = s.period, C = s.compare, B = baselineOf(s), Y = comparePeriod(P, "yoy");
  const brand = brandPattern(c), df = demoFilter(c);
  const hi = addDays(P.to, 28);
  const windows: [string, Period][] = [["now", P], ...(C ? [["before", C] as [string, Period]] : []), ...(B ? [["base", B] as [string, Period]] : [])];
  const paths: Record<string, string> = {};
  const files: string[] = [];
  const csv = async (name: string, sql: string, params: unknown[]) => {
    const r = await exportCsv(t, sql, params);
    paths[name] = r.path; files.push(r.path);
    return r.rows;
  };

  const src = await siteSource(t, c);
  const small = await tx([t], async (q) => ({
    cov: await q.one<SeoAchievements["coverage"]>(
      `select (select to_char(min(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $1 and ${df}) gsc_from, (select to_char(max(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $1 and ${df}) gsc_to,
              (select to_char(min(date),'YYYY-MM-DD') from seo_site_daily where tenant_id = $1 and source = $2) site_from, (select to_char(max(date),'YYYY-MM-DD') from seo_site_daily where tenant_id = $1 and source = $2) site_to,
              (select to_char(min(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1 and ${df}) ga4_from, (select to_char(max(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1 and ${df}) ga4_to,
              (select to_char(max(date),'YYYY-MM-DD') from seo_rank_history where campaign_id = $3) rank_to`, [t, src ?? "", c.id]),
    keywords: await q.q<Record<string, unknown>>(`select keyword, cluster, kw_type, target_url, volume, cpc from seo_keywords where campaign_id = $1 order by keyword limit 5000`, [c.id]),
    authority: await q.q<Record<string, unknown>>(
      `select domain, is_brand, to_char(date,'YYYY-MM-DD') date, ref_domains, backlinks, domain_rank, new_ref_domains, lost_ref_domains, source from seo_authority where campaign_id = $1 and is_brand and date <= $2::date order by date`, [c.id, P.to]),
    aiRows: await q.q<Record<string, unknown>>(
      `select engine, prompt, cluster, stage, run, to_char((at at time zone 'UTC')::date,'YYYY-MM-DD') "day", mentioned, cited, cited_url, sentiment, competitors, sources, left(answer_excerpt, 320) answer_excerpt
         from seo_ai_probes where campaign_id = $1 and (at at time zone 'UTC')::date <= $2::date and ${df} order by at, engine limit 20000`, [c.id, hi]),
    aiLastRun: await q.one<Record<string, unknown>>(`select status, stages, to_char((started_at at time zone 'UTC')::date,'YYYY-MM-DD') started from seo_ai_runs where campaign_id = $1 order by started_at desc limit 1`, [c.id]).catch(() => null),
    aiReadiness: (await q.one<{ readiness: unknown }>(`select readiness from seo_ai_runs where campaign_id = $1 and readiness is not null and readiness <> 'null'::jsonb order by started_at desc limit 1`, [c.id]).catch(() => null))?.readiness ?? null,
    ga4Any: (await q.one<{ n: number }>(`select count(*)::int n from (select 1 from ga4_rows where tenant_id = $1 and ${df} limit 1) x`, [t]))?.n ?? 0,
    aiRefNow: await q.q<Record<string, unknown>>(aiRefSql(df), [t, P.from, P.to, AI_REF]),
    aiRefBefore: C ? await q.q<Record<string, unknown>>(aiRefSql(df), [t, C.from, C.to, AI_REF]) : null,
    work: await q.q<{ id: number; page: string; done_on: string | null }>(
      `select id::int id, to_char(done_on,'YYYY-MM-DD') done_on, workstream, title, page, keywords from seo_work_log where campaign_id = $1 and status = 'done' and (done_on is null or done_on <= $2::date) order by done_on nulls last, id limit 400`, [c.id, P.to]),
    users: await q.one<Record<string, number>>(
      `select count(*) filter (where converted)::int converting_paths, count(*) filter (where converted and touchpoints::text ilike '%organic search%')::int with_organic,
              count(*) filter (where converted and (touchpoints ->> -1) ilike '%organic search%')::int organic_last
         from ga4_users where tenant_id = $1 and touchpoints is not null and jsonb_typeof(touchpoints) = 'array' and jsonb_array_length(touchpoints) > 0`, [t]).catch(() => null),
    pageTotals: (await q.one<{ n: number }>(`select count(*)::int n from (select 1 from gsc_page_totals where tenant_id = $1 and ${df} and date between $2::date and $3::date limit 1) x`, [t, P.from, P.to]))?.n ?? 0,
    adsCurrency: await q.q<{ currency: string }>(`select distinct currency from ad_rows where tenant_id = $1 and platform = 'google_ads' and currency <> '' limit 3`, [t]).catch(() => []),
  }));

  // Site totals per day (one source) and the query rows summed per day.
  if (src) await csv("site_daily", `select to_char(date,'YYYY-MM-DD') date, segment, clicks, impressions, position from seo_site_daily where tenant_id = $1 and source = $2 and date <= $3::date order by date`, [t, src, hi]);
  await csv("gsc_daily",
    `select to_char(date,'YYYY-MM-DD') date, (lower(query) ~ $2)::int is_brand, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw
       from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and query <> '' and date <= $3::date group by 1, 2 order by 1`, [t, brand, hi]);

  // Per-window aggregates. Windows may overlap (the comparison period can be the baseline), so each is its own select.
  const union = (one: (label: string, i: number) => string) => windows.map(([label], i) => one(label, i)).join(" union all ");
  const wParams = windows.flatMap(([, p]) => [p.from, p.to]);
  const between = (i: number, base: number) => `date between $${base + 2 * i}::date and $${base + 2 * i + 1}::date`;
  await csv("gsc_dims", union((w, i) => ["device", "country"].map((dim) =>
    `select '${w}' w, '${dim}' dim, lower(${dim}) "key", sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw
       from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and ${dim} <> '' and ${between(i, 2)} group by 3`).join(" union all ")), [t, ...wParams]);
  await csv("gsc_qp", union((w, i) =>
    `select '${w}' w, query, page, (lower(query) ~ $2)::int is_brand, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw
       from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and query <> '' and ${between(i, 3)} group by 2, 3 having sum(impressions) > 0`), [t, brand, ...wParams]);
  const pagesFrom = small.pageTotals ? "gsc_page_totals" : "gsc_rows";
  await csv("pages", union((w, i) =>
    `select '${w}' w, page, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw
       from ${pagesFrom} where tenant_id = $1 and ${df} and search_type = 'web' and page <> '' and ${between(i, 2)} group by 2`), [t, ...wParams]);
  await csv("page_first", `select page, to_char(min(date),'YYYY-MM-DD') first_click from ${pagesFrom} where tenant_id = $1 and ${df} and search_type = 'web' and page <> '' and clicks > 0 and date <= $2::date group by 1`, [t, P.to]);
  const workPaths = [...new Set(small.work.map((w) => w.page).filter(Boolean).map(pagePath))];
  if (workPaths.length)
    await csv("page_daily",
      `select page, to_char(date,'YYYY-MM-DD') date, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw
         from ${pagesFrom} where tenant_id = $1 and ${df} and search_type = 'web' and ${PAGE_KEY} = any($2::text[]) and date <= $3::date group by 1, 2`, [t, workPaths, hi]);
  await csv("ga4_daily",
    `select to_char(date,'YYYY-MM-DD') date, (channel = 'Organic Search')::int organic, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events,
            sum(revenue)::float8 revenue, sum(new_users)::float8 new_users, sum(users)::float8 users, sum(leads)::float8 leads
       from ga4_rows where tenant_id = $1 and ${df} and date <= $2::date group by 1, 2 order by 1`, [t, P.to]);

  // Positions: the tracked keywords' readings; with nothing tracked, the period's top queries stand in (weekly Search Console averages).
  const implicit = small.keywords.length === 0;
  if (!implicit) await csv("ranks", `select keyword, to_char(date,'YYYY-MM-DD') date, position, url, source from seo_rank_history where campaign_id = $1 and date <= $2::date order by keyword, date`, [c.id, P.to]);
  else
    await csv("ranks",
      `with top as (select lower(query) k from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and query <> '' and date between $2::date and $3::date group by 1 order by sum(clicks) desc, sum(impressions) desc limit 200)
       select lower(query) keyword, to_char(max(date),'YYYY-MM-DD') date, (sum(position * impressions) / nullif(sum(impressions), 0))::float8 "position", (array_agg(page order by clicks desc))[1] url, 'gsc' source
         from gsc_rows where tenant_id = $1 and ${df} and search_type = 'web' and impressions > 0 and lower(query) in (select k from top) and date <= $3::date group by 1, date_trunc('week', date) order by 1, 2`, [t, P.from, P.to]);

  // What the brand pays per click for its own search terms and keywords (the twelve months up to the period's end).
  const paidFrom = `${addDays(P.to, -365).slice(0, 7)}-01`;
  const paid = (table: string, col: string, kind: string) =>
    `(select term, '${kind}' kind, (term ~ $2)::int is_brand, sum(spend)::float8 spend, sum(clicks)::float8 clicks, min(spend / nullif(clicks, 0)) filter (where clicks >= 5)::float8 cpc_min, max(spend / nullif(clicks, 0)) filter (where clicks >= 5)::float8 cpc_max
        from (select lower(trim(${col})) term, month, sum(spend) spend, sum(clicks) clicks from ${table} where tenant_id = $1 and ${df} and platform = 'google_ads' and month between $3::date and $4::date group by 1, 2) m
       group by 1 having sum(clicks) > 0 and sum(spend) > 0 order by 5 desc limit 20000)`;
  await csv("paid_terms", `${paid("ad_search_terms", "search_term", "search_term")} union all ${paid("ad_keywords", "keyword", "keyword")}`, [t, brand, paidFrom, P.to]);

  // Competitor visibility for share of search — a shared public store (no tenant column), read only when it holds the brand too.
  const comps = competitorDomains(c).filter((x) => x.domain);
  const own = brandDomain(c);
  const market = own && comps.length
    ? await sys<Record<string, unknown>>(
        `select domain, (domain = $1) is_brand, to_char(month,'YYYY-MM') "month", est_traffic from market_seo where is_demo = $4 and (domain = $1 or competitor_key = any($2::text[])) and month <= $3::date and est_traffic is not null
          and source = (select source from market_seo where domain = $1 and is_demo = $4 order by month desc limit 1)`,
        [own, c.competitors.map(competitorKey), P.to, c.is_demo]).catch(() => [])
    : [];

  const adsCur = small.adsCurrency.length === 1 ? small.adsCurrency[0].currency.toUpperCase() : currencyOf(c);
  const cov = small.cov ?? { gsc_from: null, gsc_to: null, site_from: null, site_to: null, ga4_from: null, ga4_to: null, rank_to: null };
  return {
    input: {
      period: P, compare: C, compare_mode: s.compareMode, baseline: B, yoy: Y, brief: { start: c.start_date, end: c.end_date },
      brand: c.brand, brand_terms: c.brand_terms, currency: currencyOf(c), ads_currency: adsCur, paths,
      keywords: small.keywords, implicit_keywords: implicit, authority: small.authority, ai_rows: small.aiRows, ai_last_run: small.aiLastRun, ai_readiness: small.aiReadiness,
      ai_referrals: { has_ga4: small.ga4Any > 0, now: small.aiRefNow, before: small.aiRefBefore }, brand_domain: own, competitors: comps, work: small.work,
      users: small.users, market, coverage: cov, site_source: src, pages_source: small.pageTotals ? "page_totals" : "query_rows",
    },
    files, coverage: cov, baseline: B,
  };
}

async function compute(s: Scope): Promise<SeoAchievements> {
  const { ensureGscBackfill } = await import("./track");
  await ensureGscBackfill(s.tenantId, s.campaign);
  const b = await bundle(s);
  const blocks = await withCleanup(b.files, () => runPy<SeoBlocks>("seowins_all", b.input, { timeoutMs: 240_000 }));
  const gaps = [...new Set(SEO_BLOCKS.flatMap((k) => blocks[k]?.gaps ?? []))];
  return {
    ...blocks, period: s.period, compare: s.compare, compare_mode: s.compareMode, baseline: b.baseline,
    brand: s.campaign.brand, currency: currencyOf(s.campaign), is_demo: s.campaign.is_demo, coverage: b.coverage, gaps, grain_note: GRAIN_NOTE,
  };
}

/** Every achievement block for the scope (cached per brief × period × comparison; a new pull makes it stale). */
export function seoAchievements(s: Scope, opts: { fresh?: boolean } = {}): Promise<SeoAchievements> {
  return cached(s, "seo", `all|${s.compareMode}`, () => compute(s), opts);
}

/** One block, from the same cached result. */
export async function seoBlock<K extends SeoBlockKey>(s: Scope, key: K, opts: { fresh?: boolean } = {}): Promise<SeoBlocks[K] & { period: Period; compare: Period | null; baseline: Period | null }> {
  const all = await seoAchievements(s, opts);
  return { ...all[key], period: all.period, compare: all.compare, baseline: all.baseline };
}

/** Headline numbers for the overview: five Deltas against the comparison period. */
export async function summary(s: Scope): Promise<SeoSummary> {
  const a = await seoAchievements(s);
  const none = delta(null, null);
  const mv = a.traffic_value.media_value;
  return {
    non_brand_clicks: a.visibility.non_brand?.clicks.vs_compare ?? none,
    impressions: a.visibility.totals?.impressions.vs_compare ?? none,
    keywords_on_page_one: a.rankings.page_one ?? none,          // start of the period → end of the period
    organic_key_events: a.traffic_value.organic?.key_events.vs_compare ?? none,
    media_value: { now: mv.value, before: mv.before, change: mv.change, basis: "estimated", low: mv.low, high: mv.high, currency: mv.currency },
    gaps: a.gaps,
  };
}
