import "server-only";
import { tx } from "../db";
import { getCampaign, type Campaign } from "../campaigns";
import { geoOf } from "../geo";

/**
 * What a full campaign build is expected to consume on the paid tools — shown before the build starts.
 *
 * Everything here is an ESTIMATE built from ASSUMED unit prices and ASSUMED call counts per depth
 * setting. It is arithmetic on the brief (depth, tracked keywords, competitors, seeds, scope), not a
 * measurement. What a build actually cost is recorded per call in api_cache.cost_usd.
 */

/** Assumed list prices (USD). DataForSEO publishes per-task + per-row prices; Apify bills compute, so its figures are typical per-result costs. */
export const UNIT_PRICES = {
  dfs_serp_live: 0.002, // one live Google SERP (advanced)
  dfs_labs_task: 0.01, // one DataForSEO Labs task …
  dfs_labs_row: 0.0001, // … plus each returned row
  dfs_backlinks_task: 0.02,
  dfs_backlinks_row: 0.00003,
  dfs_lighthouse: 0.00425, // one Lighthouse audit
  dfs_ai_response: 0.01, // one AI-engine answer / mention lookup
  dfs_local: 0.002, // one maps / local-pack SERP
  apify_crawl_page: 0.0005, // one crawled page of a competitor site
  apify_ai_answer: 0.005, // one scraped AI answer
  apify_place: 0.004, // one maps listing with reviews
} as const;

export type EstimateLine = {
  provider: "dataforseo" | "ahrefs" | "apify";
  what: string;
  units: number;
  /** Estimated USD. Ahrefs lines are 0: its API is billed in plan units, not dollars. */
  usd: number;
  unit: string;
  when: "build" | "monthly";
  basis: "assumed";
  note?: string;
};
export type BuildEstimate = {
  lines: EstimateLine[];
  /** One full build (the `when: "build"` lines). */
  total_usd: number;
  /** Each month the campaign stays live (the `when: "monthly"` lines). */
  monthly_usd: number;
  ahrefs_units: number;
  by_provider: Record<"dataforseo" | "ahrefs" | "apify", { usd: number; units: number }>;
  basis: string;
  assumptions: string[];
  inputs: { depth: string; tracked_keywords: number; competitors: number; discovered_competitors: number; seeds: number; locations: number; scope: string[] };
  /** Calls already in the cache for this brand — they will not be paid for again while fresh. */
  cached_calls: number;
};

type Brief = Pick<Campaign, "depth" | "tracked_keywords" | "competitors" | "seed_keywords" | "scope" | "geography">;
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** Pure: brief → estimate lines. Exported for the tests. */
export function estimateUnits(c: Brief): Omit<BuildEstimate, "cached_calls"> {
  const deep = c.depth === "deep";
  const P = UNIT_PRICES;
  const tracked = Math.max(0, Math.round(Number(c.tracked_keywords) || 1000));
  const listed = (c.competitors ?? []).length;
  const discovered = 0; // competitors are only the ones the brief names
  const domains = 1 + listed + discovered; // the brand, the listed competitors, and the ones the SERPs reveal
  const seeds = Math.min(Math.max((c.seed_keywords ?? []).length, 3), deep ? 25 : 10);
  const scope = new Set<string>(c.scope ?? []);
  const cities = Math.max(1, Math.min(40, (c.geography || "").split(/[—–:-]/).slice(1).join(" ").split(/[,;/\n]| and /i).map((s) => s.trim()).filter(Boolean).length || 1));

  const rankedRows = deep ? 3000 : 1000;
  const ideaRows = deep ? 1000 : 500;
  const serpKeywords = Math.min(tracked, deep ? 500 : 200);
  const blRows = deep ? 3000 : 1000;
  const lighthouse = deep ? 25 : 10;
  const prompts = deep ? 100 : 40;
  const engines = 4;
  const runs = 3;
  const localKeywords = deep ? 20 : 10;
  const crawlPages = deep ? 100 : 30;

  const L: EstimateLine[] = [];
  const add = (provider: EstimateLine["provider"], when: EstimateLine["when"], what: string, units: number, unit: string, usd: number, note?: string) =>
    L.push({ provider, when, what, units: Math.round(units), unit, usd: round(usd, 2), basis: "assumed", ...(note ? { note } : {}) });

  // ── DataForSEO
  add("dataforseo", "build", `Keywords each domain ranks for (${domains} domains × up to ${rankedRows.toLocaleString("en-IN")} rows)`, domains * rankedRows, "rows", domains * (P.dfs_labs_task + rankedRows * P.dfs_labs_row));
  add("dataforseo", "build", `Keyword ideas from ${seeds} seed keywords (up to ${ideaRows} each)`, seeds * ideaRows, "rows", seeds * (P.dfs_labs_task + ideaRows * P.dfs_labs_row));
  add("dataforseo", "build", `Volume, difficulty and intent for the ${tracked.toLocaleString("en-IN")} tracked keywords`, tracked, "keywords", Math.ceil(tracked / 1000) * 2 * P.dfs_labs_task + tracked * 2 * P.dfs_labs_row);
  add("dataforseo", "build", `Live search results for ${serpKeywords} priority keywords (SERP features, AI overviews, who ranks)`, serpKeywords, "SERPs", serpKeywords * P.dfs_serp_live);
  add("dataforseo", "build", `First positions for the ${tracked.toLocaleString("en-IN")} tracked keywords`, tracked, "SERPs", tracked * P.dfs_serp_live);
  if (scope.has("backlinks")) add("dataforseo", "build", `Backlink profile of the brand and ${listed} listed competitors (summary, referring domains, anchors)`, (1 + listed) * 3 * blRows, "rows", (1 + listed) * 3 * (P.dfs_backlinks_task + blRows * P.dfs_backlinks_row));
  if (scope.has("technical")) add("dataforseo", "build", `Lighthouse audits of ${lighthouse} template pages`, lighthouse, "audits", lighthouse * P.dfs_lighthouse, "PageSpeed Insights (free) is used first; this is the fallback volume.");
  if (scope.has("ai")) add("dataforseo", "build", `AI-engine answers: ${prompts} prompts × ${engines} engines × ${runs} runs`, prompts * engines * runs, "answers", prompts * engines * runs * P.dfs_ai_response, "Repeated because AI answers vary from run to run; results are reported as rates with the sample size.");
  if (scope.has("local")) add("dataforseo", "build", `Local pack results: ${cities} location${cities === 1 ? "" : "s"} × ${localKeywords} keywords`, cities * localKeywords, "SERPs", cities * localKeywords * P.dfs_local);

  // ── Ahrefs (plan units, not dollars)
  const ahrefsReq = (1 + listed) * (scope.has("backlinks") ? 5 : 2);
  const ahrefsUnits = process.env.CGM_AHREFS === "on" ? ahrefsReq * (deep ? 3000 : 1000) : 0;
  if (ahrefsUnits > 0) add("ahrefs", "build", `Domain Rating, referring domains, backlinks and top pages for the brand and ${listed} listed competitors (${ahrefsReq} requests)`, ahrefsUnits, "API units", 0, "Ahrefs bills API units from the plan, not dollars. Shown beside DataForSEO's figures, never averaged with them.");

  // ── Apify
  add("apify", "build", `Crawl of ${listed + discovered} competitor sites (${crawlPages} pages each)`, (listed + discovered) * crawlPages, "pages", (listed + discovered) * crawlPages * P.apify_crawl_page);
  if (scope.has("ai")) add("apify", "build", `AI answer engines read directly: ${prompts} prompts × 2 engines`, prompts * 2, "answers", prompts * 2 * P.apify_ai_answer);
  if (scope.has("local")) add("apify", "build", `Maps listings and reviews: ${cities} location${cities === 1 ? "" : "s"} × ${1 + listed} businesses`, cities * (1 + listed), "listings", cities * (1 + listed) * P.apify_place);

  // ── Monthly, only once the campaign is set live
  add("dataforseo", "monthly", `Weekly position check of the ${tracked.toLocaleString("en-IN")} tracked keywords`, Math.round(tracked * 4.33), "SERPs", tracked * 4.33 * P.dfs_serp_live, "Search Console positions are refreshed daily at no cost; this is the neutral third-party check.");
  // Per-location checks (keywords/geo.ts checkGeoRanks): every country after the first, and each city (6, or 15 at deep depth) with "keyword in city".
  const g = geoOf({ geography: c.geography, languages: "" });
  const extraGeos = g.countries.length - 1 + Math.min(g.cities.length, deep ? 15 : 6), perGeo = deep ? 100 : 25;
  if (extraGeos > 0) add("dataforseo", "monthly", `Daily position check by location: up to ${perGeo} priority keywords in each of ${extraGeos} further location${extraGeos === 1 ? "" : "s"}`, Math.round(perGeo * extraGeos * 30.4), "SERPs", perGeo * extraGeos * 30.4 * P.dfs_serp_live, "The first country reuses the main position check at no extra cost; a city is checked with “keyword in city”. Search Console figures by location are free.");
  if (scope.has("ai")) add("dataforseo", "monthly", `Weekly AI-visibility probe (${prompts} prompts × ${engines} engines × ${runs} runs)`, Math.round(prompts * engines * runs * 4.33), "answers", prompts * engines * runs * 4.33 * P.dfs_ai_response);

  const sum = (when: "build" | "monthly", p?: string) => round(L.filter((l) => l.when === when && (!p || l.provider === p)).reduce((t, l) => t + l.usd, 0));
  const units = (p: string) => L.filter((l) => l.when === "build" && l.provider === p).reduce((t, l) => t + l.units, 0);
  return {
    lines: L,
    total_usd: sum("build"),
    monthly_usd: sum("monthly"),
    ahrefs_units: ahrefsUnits,
    by_provider: { dataforseo: { usd: sum("build", "dataforseo"), units: units("dataforseo") }, ahrefs: { usd: 0, units: ahrefsUnits }, apify: { usd: sum("build", "apify"), units: units("apify") } },
    basis: `Estimate, not a measurement: assumed list prices × the number of calls a ${deep ? "deep" : "standard"} build makes for ${tracked.toLocaleString("en-IN")} tracked keywords and ${listed} listed competitor${listed === 1 ? "" : "s"}. Model (LLM) cost is not included here. The actual cost of every call is recorded as it is made, and a call already cached for this brand is not paid for again.`,
    assumptions: [
      `DataForSEO: $${P.dfs_serp_live} per live search result page; $${P.dfs_labs_task} per Labs task + $${P.dfs_labs_row} per returned row; $${P.dfs_backlinks_task} per backlinks task + $${P.dfs_backlinks_row} per row; $${P.dfs_lighthouse} per Lighthouse audit; $${P.dfs_ai_response} per AI answer.`,
      `Apify: about $${P.apify_crawl_page} per crawled page, $${P.apify_ai_answer} per AI answer and $${P.apify_place} per maps listing — Apify bills compute time, so this varies with the site.`,
      "Ahrefs: counted in API units (about one unit per returned row), which come out of the plan's allowance rather than a dollar balance.",
      `Depth “${deep ? "deep" : "standard"}” sets the caps: ${rankedRows.toLocaleString("en-IN")} ranked keywords per domain, ${serpKeywords} live SERPs, ${prompts} AI prompts, ${crawlPages} pages per competitor site, ${discovered} competitors discovered from the search results.`,
      "Monthly figures apply only after “Go live”; until then nothing paid is refreshed.",
    ],
    inputs: { depth: deep ? "deep" : "standard", tracked_keywords: tracked, competitors: listed, discovered_competitors: discovered, seeds, locations: cities, scope: [...scope] },
  };
}

export async function estimateBuildCost(tenantId: string, campaignId: string): Promise<BuildEstimate> {
  const c = await getCampaign(tenantId, campaignId);
  const cached = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from api_cache where tenant_id = $1 and fetched_at > now() - interval '7 days'`, [tenantId])).catch(() => null);
  return { ...estimateUnits(c), cached_calls: cached?.n ?? 0 };
}
