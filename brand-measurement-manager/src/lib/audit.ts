/** Shared brief constants (client + server): objectives, run depths and the cost cap, platforms, funnel stages. No server-only imports here. */

export const OBJECTIVES = [
  { key: "leads", label: "Leads", what: "Enquiries, form fills, calls, test rides, WhatsApp chats" },
  { key: "sales", label: "Sales", what: "Online orders and revenue" },
  { key: "awareness", label: "Awareness", what: "Reach, frequency, video views and brand search" },
  { key: "app_installs", label: "App installs", what: "Installs and in-app events" },
] as const;
export type ObjectiveType = (typeof OBJECTIVES)[number]["key"];

/**
 * Run depths. A data refresh (brief → ingest → features) reads first-party data at every depth; what a depth changes
 * today is the model allowance for campaign names the parser is unsure of. The remaining fields are the allowances
 * (`ctx.caps`) a measurement module may honour when it buys public data or model judgement: competitors read, ads per
 * competitor, posts, comments, vision readings, written analyses and the planner model.
 * `est_usd` is the priced plan of one data refresh at list prices (src/server/providers/plan.ts), an upper bound.
 */
export const DEPTHS = {
  lite: { label: "Lite", est_usd: 0.04, competitors: 3, meta_ads_each: 150, google_ads_each: 60, fb_posts_each: 0, comments: 0, vision_creatives: 0, forensic_writeups: 0, planner: "sonnet" as const, what: "The brief reading and the full first-party data layer, with the smallest model allowance for campaign names." },
  standard: { label: "Standard", est_usd: 0.07, competitors: 5, meta_ads_each: 500, google_ads_each: 200, fb_posts_each: 0, comments: 0, vision_creatives: 20, forensic_writeups: 10, planner: "sonnet" as const, what: "The same data layer with a larger model allowance for names the parser is unsure of." },
  deep: { label: "Deep", est_usd: 0.09, competitors: 5, meta_ads_each: 500, google_ads_each: 300, fb_posts_each: 20, comments: 80, vision_creatives: 40, forensic_writeups: 15, planner: "opus" as const, what: "The same data layer with the largest model allowance; modules that honour depth read the most." },
} as const;
export type Depth = keyof typeof DEPTHS;
/** Hard ceiling for one run, USD (the user can lower it per brief, never raise it above this). */
export const COST_CAP_USD = 8;
/** An earlier ceiling. A brief saved at exactly this figure was saved at "the maximum". */
export const LEGACY_COST_CAP_USD = 2.5;
/** The cap a run works to: a brief saved at the old maximum runs at today's. */
export const effectiveCap = (saved: number | null | undefined) => (saved == null || Math.abs(saved - LEGACY_COST_CAP_USD) < 1e-9 ? COST_CAP_USD : Math.min(COST_CAP_USD, saved));

export const PLATFORMS = [
  { key: "meta", label: "Meta Ads", color: "var(--c1)" },
  { key: "google_ads", label: "Google Ads", color: "var(--c2)" },
  { key: "linkedin", label: "LinkedIn Ads", color: "var(--c3)" },
  { key: "tiktok", label: "TikTok Ads", color: "var(--c1)" },
  { key: "bing", label: "Microsoft Ads (Bing)", color: "var(--c2)" },
  { key: "snapchat", label: "Snapchat Ads", color: "var(--c3)" },
  { key: "pinterest", label: "Pinterest Ads", color: "var(--c4)" },
  { key: "x", label: "X (Twitter) Ads", color: "var(--c5)" },
  { key: "reddit", label: "Reddit Ads", color: "var(--c6)" },
  { key: "dv360", label: "Display & Video 360", color: "var(--c7)" },
  { key: "amazon_ads", label: "Amazon Ads", color: "var(--c1)" },
  { key: "youtube", label: "YouTube", color: "var(--c7)" },
  { key: "organic_social", label: "Organic social", color: "var(--c5)" },
  { key: "search", label: "Organic search", color: "var(--c6)" },
] as const;
export type PlatformKey = (typeof PLATFORMS)[number]["key"];

export const FUNNEL_STAGES = ["awareness", "consideration", "conversion", "retargeting"] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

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
