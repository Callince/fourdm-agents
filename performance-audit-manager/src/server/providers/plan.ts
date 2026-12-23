import { COST_CAP_USD, DEPTHS, type Depth } from "@/lib/audit";

/**
 * The cost governor's plan (document section 12). Before a run starts it prices the plan — Apify events × caps,
 * DataForSEO tasks and items, and the model steps — and, if the estimate is above the cap, drops optional items in a
 * FIXED order: comment text → Facebook posts → the number of creatives the vision model sees → the number of written
 * forensics → Opus falls back to Sonnet. It never drops first-party indices, the funnel, the competitor ad pull or the
 * QA gate. Pure function: no I/O, so the estimate shown before the run is the plan the run then follows.
 */
export const UNIT = {
  meta_ad: 0.00039, meta_run: 0.005,        // Apify automation-lab/facebook-ads-library (Store listing, 26 Nov 2026)
  google_ad: 0.0013,                        // Apify silva95gustavo/google-ads-scraper
  fb_post: 0.0025,                          // Apify apify/facebook-posts-scraper
  fb_comment: 0.0017,                       // Apify apify/facebook-comments-scraper
  dfs_task: 0.012, dfs_item: 0.00012,       // DataForSEO Labs
  vision_each: 0.002,                       // vision model on one creative
  forensic_each: 0.018,                     // Sonnet write-up of one flagged campaign
  tagging: { lite: 0.01, standard: 0.04, deep: 0.06 },
  summary_plan_sonnet: { lite: 0.22, standard: 0.3, deep: 0.3 },
  summary_only_sonnet: 0.1, plan_opus: 0.29,
  verifier: { lite: 0.01, standard: 0.02, deep: 0.03 },
  dfs: { lite: 0.07, standard: 0.29, deep: 0.36 },
} as const;

export type RunCaps = {
  depth: Depth;
  competitors: number; meta_ads_each: number; google_ads_each: number; fb_posts_each: number; comments: number;
  vision_creatives: number; forensic_writeups: number; planner: "sonnet" | "opus";
  /** USD allowance for DataForSEO in this run. */
  dfs_usd: number;
};
export type PlanLine = { key: string; provider: "apify" | "dataforseo" | "anthropic" | "openrouter"; what: string; units: string; usd: number; optional: boolean; cached?: boolean };
export type RunPlan = { depth: Depth; cap_usd: number; caps: RunCaps; lines: PlanLine[]; total_usd: number; dropped: string[]; fits: boolean; basis: string };

/** How many of the named competitors already sit fresh in the shared cache, per pull kind (those lines cost nothing). */
export type CacheState = Partial<Record<"meta_ads" | "google_ads" | "fb_posts" | "fb_comments" | "seo", number>> & { /** the brand's own footprint is fresh in the cache */ brand?: boolean };
/** The brand's own library footprint is pulled with small fixed caps (not in the document's table; adds about $0.05 to a run). */
export const BRAND_META_ADS = 500, BRAND_GOOGLE_ADS = 200;
/**
 * Meta is read as one keyword search and then the brand's Pages in full (up to three, a full Page once more split by
 * media type). The allowance prices three reads of `meta_ads_each` per brand — an upper bound: most Pages hold fewer
 * ads than the limit and the reader charges per ad returned.
 */
export const META_READS = 3;

const r4 = (n: number) => Math.round(n * 10000) / 10000;

function price(caps: RunCaps, nComp: number, cached: CacheState): PlanLine[] {
  const live = (k: "meta_ads" | "google_ads" | "fb_posts" | "fb_comments" | "seo") => Math.max(0, nComp - (cached[k] ?? 0));
  const L: PlanLine[] = [];
  const meta = live("meta_ads"), goog = live("google_ads"), posts = live("fb_posts"), seo = live("seo");
  L.push({ key: "apify:meta_ads", provider: "apify", what: "Competitor Meta ads (Ad Library)", units: `${meta} competitor(s) × up to ${META_READS} reads of ${caps.meta_ads_each} ads (keyword search + their Pages)`, usd: r4(meta ? meta * caps.meta_ads_each * META_READS * UNIT.meta_ad + 3 * UNIT.meta_run : 0), optional: false, cached: meta === 0 && nComp > 0 });
  L.push({ key: "apify:google_ads", provider: "apify", what: "Competitor Google ads (Transparency Center)", units: `${goog} competitor(s) × ${caps.google_ads_each} ads`, usd: r4(goog * caps.google_ads_each * UNIT.google_ad), optional: false, cached: goog === 0 && nComp > 0 });
  L.push({ key: "apify:brand_footprint", provider: "apify", what: "The brand's own public ad footprint (share of voice, model calibration)", units: `${BRAND_META_ADS} Meta + ${BRAND_GOOGLE_ADS} Google ads`, usd: r4(cached.brand ? 0 : BRAND_META_ADS * META_READS * UNIT.meta_ad + BRAND_GOOGLE_ADS * UNIT.google_ad), optional: false, cached: !!cached.brand });
  if (caps.fb_posts_each > 0) L.push({ key: "apify:fb_posts", provider: "apify", what: "Competitor Facebook page posts", units: `${posts} competitor(s) × ${caps.fb_posts_each} posts`, usd: r4(posts * caps.fb_posts_each * UNIT.fb_post), optional: true });
  if (caps.comments > 0) L.push({ key: "apify:fb_comments", provider: "apify", what: "Comment text for sentiment", units: `${caps.comments} comments`, usd: r4(caps.comments * UNIT.fb_comment), optional: true });
  L.push({ key: "dataforseo", provider: "dataforseo", what: "Search presence (DataForSEO Labs)", units: `brand + ${seo} competitor(s)`, usd: r4(caps.dfs_usd * (nComp ? (seo + 1) / (nComp + 1) : 1)), optional: false });
  L.push({ key: "llm:tagging", provider: "anthropic", what: "Items the local taggers were unsure about (Haiku)", units: "about 10% of items", usd: UNIT.tagging[caps.depth], optional: false });
  if (caps.vision_creatives > 0) L.push({ key: "llm:vision", provider: "openrouter", what: "Vision on the top creatives", units: `${caps.vision_creatives} creatives`, usd: r4(caps.vision_creatives * UNIT.vision_each), optional: true });
  if (caps.forensic_writeups > 0) L.push({ key: "llm:forensics", provider: "anthropic", what: "Written forensics on flagged campaigns (Sonnet)", units: `${caps.forensic_writeups} campaigns`, usd: r4(caps.forensic_writeups * UNIT.forensic_each), optional: true });
  if (caps.planner === "opus") {
    L.push({ key: "llm:summary", provider: "anthropic", what: "Executive summary (Sonnet)", units: "1", usd: UNIT.summary_only_sonnet, optional: false });
    L.push({ key: "llm:plan", provider: "anthropic", what: "Next-campaign plan (Opus)", units: "1", usd: UNIT.plan_opus, optional: true });
  } else L.push({ key: "llm:summary_plan", provider: "anthropic", what: "Executive summary and next-campaign plan (Sonnet)", units: "1", usd: UNIT.summary_plan_sonnet[caps.depth], optional: false });
  L.push({ key: "llm:verifier", provider: "openrouter", what: "Cross-model verifier of the narrative", units: "1", usd: UNIT.verifier[caps.depth], optional: false });
  return L;
}

export function planRun(o: { depth: Depth; capUsd?: number; competitors: number; cached?: CacheState }): RunPlan {
  const d = DEPTHS[o.depth] ?? DEPTHS.standard;
  const cap = Math.min(COST_CAP_USD, Math.max(0.25, o.capUsd ?? COST_CAP_USD));
  const nComp = Math.max(0, Math.min(o.competitors, d.competitors));
  const caps: RunCaps = { depth: o.depth, competitors: nComp, meta_ads_each: d.meta_ads_each, google_ads_each: d.google_ads_each, fb_posts_each: d.fb_posts_each, comments: d.comments,
    vision_creatives: d.vision_creatives, forensic_writeups: d.forensic_writeups, planner: d.planner, dfs_usd: UNIT.dfs[o.depth] };
  const cached = o.cached ?? {};
  const dropped: string[] = [];
  const total = () => price(caps, nComp, cached).reduce((s, l) => s + l.usd, 0);
  // The fixed drop order. Each step is taken only while the plan is still above the cap.
  const steps: [string, () => boolean][] = [
    ["comment text for sentiment", () => (caps.comments > 0 ? ((caps.comments = 0), true) : false)],
    ["competitor Facebook posts", () => (caps.fb_posts_each > 0 ? ((caps.fb_posts_each = 0), true) : false)],
    ["vision on half of the top creatives", () => (caps.vision_creatives > 10 ? ((caps.vision_creatives = Math.floor(caps.vision_creatives / 2)), true) : false)],
    ["vision on creatives", () => (caps.vision_creatives > 0 ? ((caps.vision_creatives = 0), true) : false)],
    ["half of the written forensics", () => (caps.forensic_writeups > 5 ? ((caps.forensic_writeups = Math.ceil(caps.forensic_writeups / 2)), true) : false)],
    ["written forensics (templated verdicts stay)", () => (caps.forensic_writeups > 0 ? ((caps.forensic_writeups = 0), true) : false)],
    ["Opus for the plan (Sonnet writes it)", () => (caps.planner === "opus" ? ((caps.planner = "sonnet"), true) : false)],
  ];
  for (const [what, take] of steps) {
    if (total() <= cap + 1e-9) break;
    if (take()) dropped.push(what);
  }
  const lines = price(caps, nComp, cached);
  const sum = r4(lines.reduce((s, l) => s + l.usd, 0));
  return { depth: o.depth, cap_usd: cap, caps, lines, total_usd: sum, dropped, fits: sum <= cap + 1e-9,
    basis: "Estimated from list prices and the stated volumes; the run meters what each service actually charges. Competitors already fresh in the shared cache cost nothing." };
}

/** Line allowances for the ledger. */
export const lineCaps = (p: RunPlan): Record<string, number> => Object.fromEntries(p.lines.filter((l) => l.usd > 0).map((l) => [l.key, l.usd]));
