import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { latestJob, startJob, type Job } from "../cache";
import type { Scope } from "../period";
import type { CrawlState, SitePage } from "@/components/measure/site/types";

const KIND = "site_crawl", KEY = "site";       // one site read per brief, whatever period is on screen
const MAX_PAGES = 150, STALE_DAYS = 30;

export type CrawlRow = { page_path: string; url: string; status: number | null; title: string; h1: string; word_count: number | null; page_type: string; topic: string; intent: string; has_form: boolean; has_price: boolean; method: string };
export type CrawlOut = {
  rows: CrawlRow[]; topics: { method: string; k: number; silhouette: number | null; clustered: number; labels: string[] }; types: Record<string, number>; methods: Record<string, number>;
  notes: string[]; gaps: string[]; stats?: Record<string, unknown>;
};
type CrawlResult = NonNullable<CrawlState["result"]>;

/** The pages visitors actually land on and view, busiest first: GA4 page paths over everything stored, landing pages first among equals. */
export async function visitedPaths(tenantId: string, limit = MAX_PAGES): Promise<string[]> {
  const rows = await tx([tenantId], (q) => q.q<{ page: string }>(
    `select page from (
        select page_path page, sum(views)::float8 v from ga4_pages where tenant_id = $1 group by 1
        union all
        select landing_page page, sum(sessions)::float8 v from ga4_rows where tenant_id = $1 group by 1) x
      where page like '/%' and page not like '/(%' group by 1 order by sum(v) desc limit $2`, [tenantId, limit]));
  return rows.map((r) => r.page);
}

/** Replace the brief's site_pages with a new read. */
export async function storePages(tenantId: string, campaignId: string, rows: CrawlRow[]): Promise<number> {
  const seen = new Set<string>();
  const clean = rows.filter((r) => r && r.page_path && !seen.has(r.page_path) && seen.add(r.page_path)).map((r) => ({
    page_path: String(r.page_path).slice(0, 500), url: String(r.url ?? "").slice(0, 1000), status: r.status ?? null, title: String(r.title ?? "").slice(0, 300), h1: String(r.h1 ?? "").slice(0, 300),
    word_count: r.word_count ?? null, page_type: r.page_type || "other", topic: String(r.topic ?? "").slice(0, 120), intent: r.intent || "", has_form: !!r.has_form, has_price: !!r.has_price, method: r.method || "path_rules",
  }));
  await tx([tenantId], async (q) => {
    await q.q(`delete from site_pages where campaign_id = $1`, [campaignId]);
    for (let i = 0; i < clean.length; i += 1000)
      await q.q(
        `insert into site_pages (tenant_id, campaign_id, page_path, url, status, title, h1, word_count, page_type, topic, intent, has_form, has_price, method)
         select $1::uuid, $2::uuid, page_path, url, status, title, h1, word_count, page_type, topic, intent, has_form, has_price, method
           from jsonb_to_recordset($3::jsonb) as x(page_path text, url text, status int, title text, h1 text, word_count int, page_type text, topic text, intent text, has_form boolean, has_price boolean, method text)`,
        [tenantId, campaignId, JSON.stringify(clean.slice(i, i + 1000))]);
  });
  return clean.length;
}

const origin = (u: string): string => { try { return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).origin; } catch { return ""; } };

/** Read the site now (not as a job) and store it. The demo brand's pages are generated, never fetched. */
export async function readSite(s: Scope, log: (line: string) => void = () => {}): Promise<CrawlResult> {
  const paths = await visitedPaths(s.tenantId);
  let out: CrawlOut;
  if (s.campaign.is_demo) {
    log("Demo brand — its pages are generated from the demo world; nothing is fetched.");
    out = await runPy<CrawlOut>("sitecrawl_demo", { paths }, { timeoutMs: 120_000, onLog: log });
  } else {
    const site = origin(s.campaign.brand_url);
    if (!site) throw new Error("The brief has no brand URL, so the site cannot be read. Add the brand's website to the brief.");
    if (!paths.length) throw new Error("GA4 has no page paths stored for this brand yet, so there is nothing to read. Connect GA4 and refresh the data first.");
    log(`Reading the ${paths.length} most visited pages of ${site}…`);
    out = await runPy<CrawlOut>("sitecrawl_read", { site, paths, max_pages: MAX_PAGES, budget_s: 180, selenium: true, brand_terms: [s.campaign.brand, ...(s.campaign.brand_terms ?? [])].filter(Boolean) }, { timeoutMs: 420_000, onLog: log });
  }
  const n = await storePages(s.tenantId, s.campaignId, out.rows);
  const rules = out.rows.filter((r) => r.method === "path_rules").length;
  log(`Stored ${n} pages: ${Object.entries(out.types).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(", ")}.`);
  for (const g of out.gaps) log(g);
  return { pages: n, read: n - rules, path_rules: rules, topics: { method: out.topics.method, k: out.topics.k, silhouette: out.topics.silhouette }, notes: out.notes, gaps: out.gaps };
}

/** Start the site read in the background (POST). */
export async function startCrawl(s: Scope): Promise<Job<CrawlResult>> {
  return startJob<CrawlResult>(s, KIND, KEY, (log) => readSite(s, log));
}

/** Where the site read stands (GET): the newest job, what is stored and whether it is stale. */
export async function crawlState(s: Scope): Promise<CrawlState> {
  const [job, st] = await Promise.all([
    latestJob<CrawlResult>(s, KIND, KEY),
    tx([s.tenantId], async (q) => ({
      pages: await q.one<{ n: number; read_at: string | null; age: number | null }>(
        `select count(*)::int n, to_char(max(read_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') read_at, extract(epoch from now() - max(read_at))::float8 / 86400 age from site_pages where campaign_id = $1`, [s.campaignId]),
      cover: await q.one<{ typed: number; total: number }>(
        `select coalesce(sum(v) filter (where exists (select 1 from site_pages sp where sp.campaign_id = $4 and sp.page_path = x.page_path)),0)::float8 typed, coalesce(sum(v),0)::float8 total
           from (select page_path, sum(views)::float8 v from ga4_pages where tenant_id = $1 and date between $2::date and $3::date group by 1) x`, [s.tenantId, s.period.from, s.period.to, s.campaignId]),
    })),
  ]);
  const n = st.pages?.n ?? 0, age = st.pages?.age ?? null;
  const share = st.cover && st.cover.total > 0 ? st.cover.typed / st.cover.total : null;
  const reason = !n ? "The site has not been read yet."
    : age != null && age > STALE_DAYS ? `The site was last read ${Math.round(age)} days ago.`
    : share != null && share < 0.8 ? `Pages that were read carry ${(share * 100).toFixed(0)}% of this period's views; newer pages are missing.` : "";
  return {
    job: job ? { id: job.id, status: job.status, log: job.log ?? [], error: job.error, started_at: String(job.started_at), finished_at: job.finished_at ? String(job.finished_at) : null } : null,
    result: job?.status === "done" ? job.result : null,
    pages: n, read_at: st.pages?.read_at ?? null, stale: !!reason, reason, view_share: share,
    site: origin(s.campaign.brand_url), is_demo: !!s.campaign.is_demo,
  };
}

/** The stored pages with their views in the period, busiest first. */
export function sitePages(s: Scope): Promise<SitePage[]> {
  return tx([s.tenantId], (q) => q.q<SitePage>(
    `select sp.page_path, sp.url, sp.status, sp.title, sp.h1, sp.word_count, sp.page_type, sp.topic, sp.intent, sp.has_form, sp.has_price, sp.method,
            to_char(sp.read_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') read_at, v.views
       from site_pages sp left join (select page_path, sum(views)::float8 views from ga4_pages where tenant_id = $1 and date between $2::date and $3::date group by 1) v on v.page_path = sp.page_path
      where sp.campaign_id = $4 order by v.views desc nulls last, sp.page_path limit 500`, [s.tenantId, s.period.from, s.period.to, s.campaignId]));
}
