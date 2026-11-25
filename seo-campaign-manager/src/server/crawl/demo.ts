import "server-only";
import { runPy } from "../py";
import { storeCrawl, type CrawlResult } from "./index";

/**
 * Demo brand only: fills crawl_pages / crawl_sites for voltramotors.example. The site does not exist on the web, so
 * nothing is fetched — scm.sitecrawl.demo generates each page as an HTML document from the demo world (deliberately
 * imperfect: missing descriptions, duplicate titles, a thin outdated subsidy guide, JavaScript-only product copy,
 * missing Product / FAQ schema, orphan city pages, a redirect chain, images without alt) and runs it through the same
 * parser, assembly and render-diff code as a live crawl. Competitor rows are synthetic pages for the domains that rank.
 */
export async function seedDemo(tenantId: string, campaignId: string): Promise<{ pages: number; rendered: number; capped: boolean; gaps: string[]; notes: string[]; site: string; competitor_pages: number }> {
  const r = await runPy<CrawlResult>("sitecrawl_demo", {}, { timeoutMs: 120_000 });
  // competitor rows from an earlier seed are replaced as a set
  const { tx } = await import("../db");
  await tx([tenantId], (q) => q.q(`delete from crawl_pages where campaign_id = $1 and not is_own`, [campaignId]));
  await storeCrawl(tenantId, campaignId, r, "demo");
  return { pages: r.rows.filter((x) => x.is_own && x.status === 200).length, rendered: Number(r.summary.rendered ?? 0), capped: false, gaps: r.gaps ?? [], notes: r.notes ?? [], site: r.site,
    competitor_pages: r.rows.filter((x) => !x.is_own).length };
}
