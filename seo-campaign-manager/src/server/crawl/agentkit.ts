import "server-only";
import { tx } from "../db";
import { brandDomain } from "../campaigns";
import { campaignMonths } from "@/lib/seo";
import type { AgentCtx, Evidence } from "../agents/types";
import { asArr, asStr, obj } from "../agents/shared";
import { crawlCaps, crawlSite, loadSite, type CrawlOutcome, type CrawlSite } from "./index";

/** Shared plumbing for the four Site agents (technical, on-page, architecture, international). */

const g = globalThis as unknown as { __scmCrawling?: Map<string, Promise<CrawlOutcome>> };
const crawling = (g.__scmCrawling ??= new Map());

export type SiteState = { site: (CrawlSite & { pages: number; competitor_pages: number }) | null; gaps: string[]; notes: string[]; sources: string[]; crawled: boolean };

/**
 * Make sure a crawl of the brand's site is stored and return it. `refresh` re-crawls when the stored crawl is older than
 * `maxAgeHours` (the technical agent); the other agents reuse what is stored and crawl only when nothing is.
 * A blocked or partial crawl is reported in `gaps` — never hidden.
 */
export async function ensureCrawl(ctx: AgentCtx, opts: { refresh?: boolean; maxAgeHours?: number } = {}): Promise<SiteState> {
  const gaps: string[] = [], notes: string[] = [];
  let site = await loadSite(ctx.tenantId, ctx.campaign.id);
  const ageH = site ? (Date.now() - +new Date(site.crawled_at)) / 36e5 : Infinity;
  const wantSource = ctx.campaign.is_demo ? "demo" : "crawl";
  let crawled = false;
  if (!site || site.pages === 0 || site.source !== wantSource || (opts.refresh && ageH > (opts.maxAgeHours ?? 6))) {
    try {
      const caps = crawlCaps(ctx.campaign.depth);
      // agents run side by side: when two of them need the crawl at the same moment they share one, not two
      let job = crawling.get(ctx.campaign.id);
      if (job) ctx.log("Another agent is crawling the site right now — waiting for that crawl instead of starting a second one.");
      else {
        job = crawlSite(ctx.tenantId, ctx.campaign.id, { maxPages: caps.maxPages, render: true, onLog: ctx.log }).finally(() => crawling.delete(ctx.campaign.id));
        crawling.set(ctx.campaign.id, job);
      }
      const r = await job;
      crawled = true;
      if (!r.site) for (const g of r.gaps) gaps.push(g); // nothing was stored (e.g. no brand URL): the reason must still reach the report
      ctx.log(`Crawl stored: ${r.pages} page(s), ${r.rendered} template(s) rendered, ${r.competitor_pages} competitor page(s)${r.capped ? ` — stopped at the ${caps.maxPages}-page cap` : ""}.`);
      site = await loadSite(ctx.tenantId, ctx.campaign.id);
    } catch (e) {
      const msg = `The site crawl failed: ${(e as Error).message}`;
      ctx.log(msg);
      gaps.push(site ? `${msg} — this report uses the crawl stored on ${site.crawled_at.slice(0, 10)}.` : `${msg} — there is no stored crawl, so nothing on the site could be assessed.`);
    }
  } else ctx.log(`Using the crawl stored ${ageH < 1 ? "less than an hour" : `${Math.round(ageH)} hour(s)`} ago (${site.pages} pages).`);
  for (const g of site?.gaps ?? []) gaps.push(g);
  for (const n of site?.notes ?? []) notes.push(n);
  const sources: string[] = [];
  if (site?.pages) {
    const m = asStr(obj(site.summary).method) || "crawl";
    sources.push(`Crawl of ${site.site}: ${site.pages} URL(s), ${m}, ${site.crawled_at.slice(0, 10)}`);
    if (site.competitor_pages) sources.push(`${site.competitor_pages} competitor page(s) that rank for target keywords (public pages, robots.txt obeyed)`);
  } else if (!gaps.length) gaps.push("No page of the brand's site is stored — the site could not be crawled.");
  return { site, gaps, notes, sources, crawled };
}

/** Site-level input for the Python audits. */
export const siteInfoOf = (s: SiteState["site"]) => (s ? { robots_status: s.robots_status, robots_txt: s.robots_txt, robots: s.robots ?? {}, sitemaps: s.sitemaps ?? [], sitemap_urls: s.sitemap_urls ?? [],
  sitemap_url_count: Number(obj(s.summary).sitemap_url_count ?? (s.sitemap_urls ?? []).length), summary: s.summary ?? {} } : null);

/** Search Console page × query, last 90 days against the 90 before (web search). null when no rows are stored. */
export async function gscPageQueryCsv(ctx: AgentCtx): Promise<{ path: string; rows: number; to: string } | null> {
  const max = await tx([ctx.tenantId], (q) => q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from gsc_rows where tenant_id = $1 and query <> '' and page <> ''`, [ctx.tenantId])).catch(() => null);
  if (!max?.d) return null;
  const r = await ctx.csv(
    `select page, query,
       coalesce(sum(clicks) filter (where date > $2::date - 90), 0)::float clicks, coalesce(sum(impressions) filter (where date > $2::date - 90), 0)::float impressions,
       (sum(position * impressions) filter (where date > $2::date - 90) / nullif(sum(impressions) filter (where date > $2::date - 90), 0))::float position,
       coalesce(sum(clicks) filter (where date <= $2::date - 90), 0)::float clicks_prev, coalesce(sum(impressions) filter (where date <= $2::date - 90), 0)::float impressions_prev
     from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and page <> '' and date > $2::date - 180
     group by page, query having sum(impressions) > 0 order by sum(impressions) desc limit 200000`, [ctx.tenantId, max.d]);
  return r.rows ? { ...r, to: max.d } : null;
}

/** GA4 organic sessions by page, last 90 days. null when no rows are stored. */
export async function ga4PagesCsv(ctx: AgentCtx): Promise<{ path: string; rows: number } | null> {
  const max = await tx([ctx.tenantId], (q) => q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from ga4_pages where tenant_id = $1`, [ctx.tenantId])).catch(() => null);
  if (!max?.d) return null;
  const r = await ctx.csv(
    `select page_path, sum(sessions)::float sessions, sum(engagement_seconds)::float engagement_seconds, sum(key_events)::float key_events, sum(views)::float views
     from ga4_pages where tenant_id = $1 and channel = 'Organic Search' and date > $2::date - 90 group by page_path having sum(sessions) > 0 or sum(views) > 0`, [ctx.tenantId, max.d]);
  return r.rows ? r : null;
}

export type PortfolioKw = { keyword: string; cluster?: string; kw_type?: string; intent?: string; volume?: number | null; position?: number | null; target_page?: string; page_action?: string; exp_clicks?: number | null };
/** The keyword agent's portfolio, trimmed to what the Site agents read ([] when the agent has not run). */
export function portfolioOf(ctx: AgentCtx, max = 1500): PortfolioKw[] {
  return asArr(ctx.prior.keywords?.output?.portfolio).map(obj).filter((k) => typeof k.keyword === "string" && k.keyword).slice(0, max).map((k) => ({
    keyword: String(k.keyword), cluster: asStr(k.cluster) || undefined, kw_type: asStr(k.kw_type) || undefined, intent: asStr(k.intent) || undefined,
    volume: typeof k.volume === "number" ? k.volume : null, position: typeof k.position === "number" ? k.position : null, target_page: asStr(k.target_page, 400) || undefined,
    page_action: asStr(k.page_action) || undefined, exp_clicks: typeof k.exp_clicks === "number" ? k.exp_clicks : null,
  }));
}
/** Existing cluster names → example queries, so every agent uses the same cluster names. */
export function seedsOf(ctx: AgentCtx): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of asArr(ctx.prior.past?.output?.clusters).map(obj)) {
    const name = asStr(c.cluster);
    const qs = asArr(c.top_queries).map((q) => (typeof q === "string" ? q : asStr(obj(q).query))).filter(Boolean).slice(0, 12);
    if (name && qs.length) out[name] = qs;
  }
  return out;
}

/** Months the plan covers: the campaign period, or the next three calendar months when the brief has no dates. */
export function planMonths(ctx: AgentCtx): { months: string[]; basis: "brief" | "assumed" } {
  const m = campaignMonths(ctx.campaign);
  if (m.length) return { months: m, basis: "brief" };
  const now = new Date();
  return { months: [0, 1, 2].map((i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; }), basis: "assumed" };
}

/** Evidence register with stable ids; the same ref is only stored once. */
export function evidenceBook(prefix: string) {
  const list: Evidence[] = [];
  const seen = new Map<string, string>();
  return {
    list,
    add(kind: Evidence["kind"], ref: string, note: string): string {
      const key = `${kind}|${ref}`;
      const had = seen.get(key);
      if (had) return had;
      const id = `${prefix}-${String(list.length + 1).padStart(3, "0")}`;
      list.push({ id, kind, ref: ref.slice(0, 500), note: note.slice(0, 300) });
      seen.set(key, id);
      return id;
    },
  };
}

export const pathOf = (u: string) => { try { const x = new URL(u); return x.pathname + x.search || "/"; } catch { return u; } };
export const siteLabel = (ctx: AgentCtx) => brandDomain(ctx.campaign) || ctx.campaign.brand;
export const n0 = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.round(v).toLocaleString("en-IN") : "—");
export const pc = (v: unknown, d = 0) => (typeof v === "number" && isFinite(v) ? `${(v * 100).toFixed(d)}%` : "—");
export const words = (md: string) => md.split(/\s+/).filter(Boolean).length;

/**
 * Keep an agent document inside the 1,500-word limit: sections are dropped whole, least important first (`droppable`
 * headings in the order to drop them), and a closing line says which were left to the view. Nothing is cut mid-table.
 */
export function fitDoc(md: string, droppable: string[], max = 1440): string {
  let out = md;
  const dropped: string[] = [];
  for (const h of droppable) {
    if (words(out) <= max) break;
    const start = out.indexOf(`\n## ${h}`);
    if (start < 0) continue;
    const next = out.indexOf("\n## ", start + 4);
    out = out.slice(0, start) + (next < 0 ? "\n" : out.slice(next));
    dropped.push(h);
  }
  return dropped.length ? `${out.trimEnd()}\n\n*Kept to length: ${dropped.join(", ").toLowerCase()} — see the panels above this document for the full detail.*\n` : out;
}
