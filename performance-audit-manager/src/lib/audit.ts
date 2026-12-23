/** Shared audit constants (client + server). No server-only imports here. */

export const OBJECTIVES = [
  { key: "leads", label: "Leads", what: "Enquiries, form fills, calls, test rides, WhatsApp chats" },
  { key: "sales", label: "Sales", what: "Online orders and revenue" },
  { key: "awareness", label: "Awareness", what: "Reach, frequency, video views and brand search" },
  { key: "app_installs", label: "App installs", what: "Installs and in-app events" },
] as const;
export type ObjectiveType = (typeof OBJECTIVES)[number]["key"];

/** Run depths (document section 12). What changes with depth is how many competitors are pulled and how much model judgement is bought; every first-party index runs at every depth. */
/**
 * `meta_ads_each` / `google_ads_each` are the ads read per SEARCH or per advertiser PAGE (the Meta reader stops at 500).
 * A competitor's Meta ads are read as one keyword search plus up to three of its Pages, so the ads stored for one
 * competitor can be several times this figure. `est_usd` is the priced plan for the full number of competitors at
 * list prices, an upper bound: the readers charge per ad actually returned.
 */
export const DEPTHS = {
  lite: { label: "Lite", est_usd: 1.93, competitors: 3, meta_ads_each: 150, google_ads_each: 60, fb_posts_each: 0, comments: 0, vision_creatives: 0, forensic_writeups: 0, planner: "sonnet" as const, what: "Brand + 3 competitors. Every index, the funnel and a summary with the plan." },
  standard: { label: "Standard", est_usd: 5.96, competitors: 5, meta_ads_each: 500, google_ads_each: 200, fb_posts_each: 0, comments: 0, vision_creatives: 20, forensic_writeups: 10, planner: "sonnet" as const, what: "Brand + 5 competitors, creative reading on the top 20 creatives, written forensics on 10 campaigns." },
  deep: { label: "Deep", est_usd: 7.31, competitors: 5, meta_ads_each: 500, google_ads_each: 300, fb_posts_each: 20, comments: 80, vision_creatives: 40, forensic_writeups: 15, planner: "opus" as const, what: "Standard plus competitor Facebook posts, comment sentiment and the plan written by the strongest model." },
} as const;
export type Depth = keyof typeof DEPTHS;
/** Hard ceiling for one audit run, USD (the user can lower it per audit, never raise it above this). */
export const COST_CAP_USD = 8;
/** The ceiling before competitor ad libraries were read Page by Page (28 Nov 2026). An audit saved at exactly this figure was saved at "the maximum". */
export const LEGACY_COST_CAP_USD = 2.5;
/** The cap a run works to: an audit saved at the old maximum runs at today's, so the fuller competitor read is not refused for budget. */
export const effectiveCap = (saved: number | null | undefined) => (saved == null || Math.abs(saved - LEGACY_COST_CAP_USD) < 1e-9 ? COST_CAP_USD : Math.min(COST_CAP_USD, saved));

export const PLATFORMS = [
  { key: "meta", label: "Meta Ads", color: "var(--c1)" },
  { key: "google_ads", label: "Google Ads", color: "var(--c2)" },
  { key: "linkedin", label: "LinkedIn Ads", color: "var(--c3)" },
  { key: "youtube", label: "YouTube", color: "var(--c7)" },
  { key: "organic_social", label: "Organic social", color: "var(--c5)" },
  { key: "search", label: "Organic search", color: "var(--c6)" },
] as const;
export type PlatformKey = (typeof PLATFORMS)[number]["key"];

export const FUNNEL_STAGES = ["awareness", "consideration", "conversion", "retargeting"] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export const VERDICTS = {
  scale: { label: "Scale", color: "var(--c5)", what: "Efficient and not yet saturated — give it more budget" },
  fix: { label: "Fix", color: "var(--c6)", what: "Worth keeping once the named lever is repaired" },
  stop: { label: "Stop", color: "var(--c7)", what: "Costs more than it returns and no single fix closes the gap" },
  insufficient: { label: "Not enough data", color: "var(--c8)", what: "Too little delivery to judge" },
} as const;
export type Verdict = keyof typeof VERDICTS;

/** Intent tiers of on-site sessions (document section 7). Cut-offs come from the brand's own distribution. */
export const TIERS = {
  bounced: { label: "Bounced", color: "var(--c7)", what: "Not an engaged session — a mismatch between the ad and the page, or poor placements" },
  browsing: { label: "Browsing", color: "var(--c6)", what: "Engaged but brief, no key event — interest without intent" },
  evaluating: { label: "Evaluating", color: "var(--c2)", what: "Product, price or spec pages, depth, a return visit — the core retargeting pool" },
  high_intent: { label: "High intent", color: "var(--c5)", what: "A key event: form start, add to cart, call click, dealer locator, WhatsApp" },
} as const;
export type Tier = keyof typeof TIERS;

/** How a figure was obtained. Travels with every value and is shown beside it. */
export type Basis = "observed" | "modelled" | "assumed";
/** Accuracy label on competitor figures (document section 6). */
export type Accuracy = "exact" | "validated" | "range" | "directional" | "not_calibrated";

/** The measurement index catalogue (document section 4). `pillar` feeds the headline score. */
export const INDEX_CATALOGUE = [
  { key: "mei", label: "Media Efficiency Index", pillar: "efficiency", data: "Ads", tells: "Whether the money bought media at a fair price" },
  { key: "cpa_decomp", label: "CPA decomposition", pillar: "efficiency", data: "Ads", tells: "Why cost per result moved: CPM, CTR or conversion rate" },
  { key: "csi", label: "Click-to-Session Integrity", pillar: "traffic_quality", data: "Ads + GA4", tells: "Accidental clicks, bots, broken tagging" },
  { key: "ids", label: "Intent Depth Score", pillar: "traffic_quality", data: "GA4", tells: "How serious the traffic was" },
  { key: "funnel_leak", label: "Funnel Leakage Index", pillar: "funnel", data: "Ads + GA4", tells: "Where the funnel breaks" },
  { key: "fatigue", label: "Creative Fatigue Index", pillar: "creative", data: "Ads", tells: "When a creative wore out" },
  { key: "freq_sat", label: "Frequency Saturation Point", pillar: "reach", data: "Meta", tells: "Where reach stopped being worth buying" },
  { key: "learning", label: "Learning Health", pillar: "setup", data: "Meta", tells: "Whether the account was too fragmented to optimise" },
  { key: "fragmentation", label: "Fragmentation Index", pillar: "setup", data: "Meta, Google", tells: "Over-splitting of budget" },
  { key: "search_waste", label: "Search Waste %", pillar: "search", data: "Google Ads", tells: "Money lost on bad queries" },
  { key: "is_loss", label: "Impression Share Loss", pillar: "search", data: "Google Ads", tells: "Whether to raise budget or fix quality" },
  { key: "qs_mix", label: "Quality Score Mix", pillar: "search", data: "Google Ads", tells: "Ad and landing-page relevance" },
  { key: "pacing", label: "Budget Pacing Index", pillar: "setup", data: "Ads + plan", tells: "Delivery discipline" },
  { key: "hhi", label: "Spend Concentration (HHI)", pillar: "setup", data: "Ads", tells: "Over-reliance on one campaign" },
  { key: "brand_lift", label: "Brand Search Lift", pillar: "reach", data: "Search Console", tells: "Whether awareness spend moved demand" },
  { key: "lqi", label: "Lead Quality Index", pillar: "lead_quality", data: "CRM / lead sheet", tells: "Whether cheap leads were real" },
  { key: "ad_sov", label: "Ad Share of Voice", pillar: "competitive", data: "Ad libraries", tells: "Paid presence against competitors" },
  { key: "search_sov", label: "Search Share of Voice", pillar: "competitive", data: "DataForSEO", tells: "Organic search presence" },
  { key: "social_sov", label: "Social Share of Voice", pillar: "competitive", data: "Public posts + own accounts", tells: "Organic social presence" },
  { key: "algo_align", label: "Algorithm Alignment Score", pillar: "setup", data: "Rule base + ads", tells: "Whether the setup worked with the platform or against it" },
  { key: "lp_health", label: "Landing Page Health", pillar: "funnel", data: "PageSpeed", tells: "Whether the page cost conversions" },
] as const;
export type IndexKey = (typeof INDEX_CATALOGUE)[number]["key"];
export const PILLARS = ["efficiency", "traffic_quality", "funnel", "creative", "reach", "setup", "search", "lead_quality", "competitive"] as const;
export type Pillar = (typeof PILLARS)[number];
export const PILLAR_LABEL: Record<Pillar, string> = { efficiency: "Media efficiency", traffic_quality: "Traffic quality", funnel: "Funnel", creative: "Creative", reach: "Reach & demand", setup: "Account setup", search: "Paid search", lead_quality: "Lead quality", competitive: "Competitive presence" };
/** Headline score weights by objective (document section 4). Each row sums to 1; a pillar with no data is left out and the rest re-weighted. */
export const PILLAR_WEIGHTS: Record<ObjectiveType, Record<Pillar, number>> = {
  leads: { efficiency: 0.22, traffic_quality: 0.12, funnel: 0.14, creative: 0.08, reach: 0.04, setup: 0.1, search: 0.08, lead_quality: 0.18, competitive: 0.04 },
  sales: { efficiency: 0.26, traffic_quality: 0.12, funnel: 0.18, creative: 0.08, reach: 0.04, setup: 0.1, search: 0.1, lead_quality: 0.06, competitive: 0.06 },
  awareness: { efficiency: 0.14, traffic_quality: 0.08, funnel: 0.06, creative: 0.16, reach: 0.28, setup: 0.1, search: 0.04, lead_quality: 0.02, competitive: 0.12 },
  app_installs: { efficiency: 0.26, traffic_quality: 0.1, funnel: 0.18, creative: 0.12, reach: 0.06, setup: 0.12, search: 0.06, lead_quality: 0.04, competitive: 0.06 },
};

export function windowDays(c: { start_date: string | null; end_date: string | null }): number | null {
  if (!c.start_date || !c.end_date) return null;
  return Math.round((+new Date(c.end_date + "T00:00:00Z") - +new Date(c.start_date + "T00:00:00Z")) / 864e5) + 1;
}
export function monthsOf(start: string | null, end: string | null): string[] {
  if (!start || !end) return [];
  const out: string[] = [];
  const s = new Date(start + "T00:00:00Z"), e = new Date(end + "T00:00:00Z");
  for (let d = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1)); d <= e && out.length < 60; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  return out;
}
/** Kept under its old name for the shared foundation. */
export const campaignMonths = (c: { start_date: string | null; end_date: string | null }) => monthsOf(c.start_date, c.end_date);
