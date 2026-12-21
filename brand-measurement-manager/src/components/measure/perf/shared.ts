/**
 * Shared by the performance server modules and the two pages (no React, no server import): the shapes the API returns,
 * the labels of platforms and lens values, and the metric catalogue of the explorer.
 */
import { STAGES, themeOf, type Basis, type Delta, type LensKey, type LensRow, type Period } from "@/lib/measure";

export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", bing: "Microsoft Ads", tiktok: "TikTok Ads", snapchat: "Snapchat Ads", pinterest: "Pinterest Ads", x: "X (Twitter) Ads", reddit: "Reddit Ads", dv360: "Display & Video 360", amazon_ads: "Amazon Ads", youtube: "YouTube" };
export const PLATFORM_COLOR: Record<string, string> = { meta: "var(--c6)", google_ads: "var(--c4)", linkedin: "var(--c3)", bing: "var(--c5)", tiktok: "var(--c2)", snapchat: "var(--c5)", pinterest: "var(--c7)", x: "var(--c1)", reddit: "var(--c7)", dv360: "var(--c4)", amazon_ads: "var(--c5)" };
export const platformLabel = (p: string) => PLATFORM_LABEL[p] ?? (p || "Not set");
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-05-12" → "12 May 2026" (no time-zone arithmetic). */
export const dayLabel = (isoDate: string, year = true) => { const [y, m, d] = isoDate.split("-").map(Number); return `${d} ${MONTHS[(m || 1) - 1]}${year ? ` ${y}` : ""}`; };
const title = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Separator inside the key of the structural lenses: campaign = platform::campaign, adset = platform::campaign::adset, ad = …::ad. */
export const KEY_SEP = "::";
export const campaignKey = (platform: string, campaign: string) => `${platform}${KEY_SEP}${campaign}`;

/** How a lens value is shown. `classified` = narrative_map has rows (theme keys are then NARRATIVE_THEMES keys). */
export function lensLabel(lens: LensKey, key: string, classified = false): string {
  switch (lens) {
    case "platform": return platformLabel(key);
    case "funnel_stage": return STAGES.find((s) => s.key === key)?.label ?? (key ? title(key) : "Not classified");
    case "campaign": case "adset": case "ad": { const parts = key.split(KEY_SEP); return parts[parts.length - 1] || "(no name)"; }
    case "theme": return key ? (classified ? themeOf(key).label : key) : "Not classified";
    case "sub_theme": case "hook": case "offer": return key || "Not classified";
    case "month": { const [y, m] = key.split("-").map(Number); return `${MONTHS[(m || 1) - 1]} ${y}`; }
    case "week": return `Week of ${dayLabel(key, false)}`;
    case "weekday": return WEEKDAYS[Number(key) - 1] ?? key;
    case "campaign_type": case "objective": case "audience_type": case "format": case "device": return key ? title(key) : "Not set";
    default: return key || "Not set";
  }
}
export const TIME_LENSES: LensKey[] = ["month", "week", "weekday"];
/** Lenses for which GA4 behaviour can be attached (GA4 is matched to a platform campaign, never to an ad). */
export const GA4_LENSES: LensKey[] = ["platform", "campaign", "campaign_type", "objective", "funnel_stage", "month", "week", "weekday"];
/** Lenses that read ad_rows (account currency, converted) because fact_daily has no such column. */
export const AD_ROWS_LENSES: LensKey[] = ["medium", "device"];
/** The next sensible lens after drilling into a value. */
export const DRILL_NEXT: Partial<Record<LensKey, LensKey[]>> = {
  platform: ["campaign", "funnel_stage", "medium"], medium: ["campaign", "device"], device: ["platform", "medium"], geo: ["campaign", "audience"],
  campaign_type: ["campaign"], objective: ["campaign"], funnel_stage: ["campaign", "platform"], campaign: ["adset", "ad", "week"], adset: ["ad", "week"], ad: ["week", "medium"],
  audience: ["campaign", "ad"], audience_type: ["audience", "campaign"], theme: ["platform", "ad"], sub_theme: ["ad"], hook: ["ad"], offer: ["ad"], format: ["platform", "ad"],
  month: ["week", "platform"], week: ["weekday", "campaign"], weekday: ["platform"],
};

export type MetricKey = keyof Omit<LensRow, "key" | "label">;
export type MetricUnit = "money" | "int" | "pct" | "x";
export const METRICS: { key: MetricKey; label: string; unit: MetricUnit; good: "up" | "down" | "none"; ratio?: boolean }[] = [
  { key: "spend", label: "Spend", unit: "money", good: "none" },
  { key: "spend_share", label: "Share of spend", unit: "pct", good: "none", ratio: true },
  { key: "impressions", label: "Impressions", unit: "int", good: "up" },
  { key: "clicks", label: "Clicks", unit: "int", good: "up" },
  { key: "ctr", label: "CTR", unit: "pct", good: "up", ratio: true },
  { key: "cpm", label: "CPM", unit: "money", good: "down", ratio: true },
  { key: "cpc", label: "CPC", unit: "money", good: "down", ratio: true },
  { key: "conversions", label: "Conversions", unit: "int", good: "up" },
  { key: "cvr", label: "Conversion rate", unit: "pct", good: "up", ratio: true },
  { key: "cpa", label: "Cost per conversion", unit: "money", good: "down", ratio: true },
  { key: "leads", label: "Leads", unit: "int", good: "up" },
  { key: "purchases", label: "Purchases", unit: "int", good: "up" },
  { key: "revenue", label: "Revenue", unit: "money", good: "up" },
  { key: "roas", label: "ROAS", unit: "x", good: "up", ratio: true },
  { key: "link_clicks", label: "Link clicks", unit: "int", good: "up" },
  { key: "video_views", label: "Video views", unit: "int", good: "up" },
  { key: "view_rate", label: "View rate", unit: "pct", good: "up", ratio: true },
  { key: "thruplays", label: "ThruPlays", unit: "int", good: "up" },
  { key: "engagements", label: "Engagements", unit: "int", good: "up" },
  { key: "engagement_rate", label: "Engagement rate", unit: "pct", good: "up", ratio: true },
  { key: "sessions", label: "Sessions (GA4)", unit: "int", good: "up" },
  { key: "engaged_sessions", label: "Engaged sessions (GA4)", unit: "int", good: "up" },
  { key: "key_events", label: "Key events (GA4)", unit: "int", good: "up" },
  { key: "entities", label: "Ads", unit: "int", good: "none" },
  { key: "days", label: "Days live", unit: "int", good: "none" },
];
export const metricOf = (k: string) => METRICS.find((m) => m.key === k) ?? METRICS[0];

// ───────────── API shapes ─────────────
export type LensResult = {
  lens: LensKey; rows: LensRow[]; total: LensRow;
  by2?: { lens: LensKey; keys: string[]; labels: Record<string, string>; cells: Record<string, Record<string, LensRow>> };
  gaps: string[]; currency: string;
  coverage: { first: string | null; last: string | null; days_with_data: number };
  /** Rows left out by `limit` (the total still covers them). */
  more: number;
  /** Where the rows were read: fact_daily (brief currency) or ad_rows (account currency, converted). */
  source: "fact_daily" | "ad_rows";
  period: Period;
};
export type Kpi = Delta & { basis?: Basis; note?: string; low?: number | null; high?: number | null };
export type KpiKey = "spend" | "impressions" | "reach" | "clicks" | "ctr" | "cpm" | "cpc" | "conversions" | "cpa" | "revenue" | "roas" | "sessions" | "engaged_rate";
export type DeltaRow = LensRow & { d: { spend: Delta; cpa: Delta; ctr: Delta; conversions: Delta } };
export type CampaignRow = DeltaRow & {
  platform: string; campaign: string; campaign_type: string; objective: string; funnel_stage: string; audience_type: string; geo: string; mediums: string[];
  first_date: string | null; last_date: string | null;        // first and last day with delivery in everything stored
  started: boolean; ended: boolean; active: boolean;
};
export type DayPoint = { date: string; spend: number | null; impressions: number | null; clicks: number | null; conversions: number | null };
export type TrendMetric = {
  metric: string; label: string; direction: "up" | "down" | "flat" | "thin"; change: number | null; slope: number | null; slope_low: number | null; slope_high: number | null; n: number;
  anomalies: { date: string; value: number; expected: number; size: number; z: number; direction: "high" | "low" }[];
};
export type Trend = { metrics: TrendMetric[]; method: string; min_days: number };
export type Concentration = { n: number; top: { key: string; label: string; share: number }[]; top1_share: number | null; top3_share: number | null; top5_share: number | null; hhi: number | null; effective_n: number | null; level: "concentrated" | "moderate" | "spread" | "thin"; method: string };
export type Pacing = { planned: number | null; spent: number; pct: number | null; expected_pct: number | null; window: Period | null; through: string | null; note: string };
export type PerfSummary = {
  currency: string; period: Period; compare: Period | null;
  kpis: Record<KpiKey, Kpi>;
  pacing: Pacing;
  platforms: DeltaRow[]; mediums: LensRow[];
  stage_split: { stages: string[]; rows: { platform: string; label: string; total: number; by: Record<string, number> }[] };
  campaigns_run: { count: number; active_now: number; started_in_period: number; ended_in_period: number };
  daily: DayPoint[]; compare_daily: DayPoint[];
  top_campaigns: CampaignRow[]; campaigns: CampaignRow[];
  movers: { spend: { key: string; label: string; platform: string; delta: Delta; diff: number }[]; cpa: { key: string; label: string; platform: string; delta: Delta; diff: number }[] };
  trend: Trend | null; concentration: Concentration | null;
  coverage: { first: string | null; last: string | null; days_with_data: number };
  method: string; gaps: string[];
};
export type SigRow = {
  key: string; label: string; value: number | null; rest_value: number | null; diff: number | null; rel_diff: number | null; low: number | null; high: number | null;
  significant: boolean | null; sample_ok: boolean; verdict: "better" | "worse" | "same" | "thin"; sample: string;
};
export type Significance = { metric: "ctr" | "cvr" | "cpa"; rows: SigRow[]; method: string; minimums: Record<string, number>; note?: string };
export const SIG_BADGE: Record<SigRow["verdict"], { label: string; badge: "success" | "danger" | "muted" | "outline" }> = {
  better: { label: "Significantly better", badge: "success" }, worse: { label: "Significantly worse", badge: "danger" },
  same: { label: "No real difference", badge: "outline" }, thin: { label: "Too little data", badge: "muted" },
};
export type ReachRow = { level: string; campaign: string; adset: string; period_start: string; period_end: string; reach: number | null; frequency: number | null; impressions: number | null };
export type CampaignDetail = {
  platform: string; campaign: string; currency: string; found: boolean;
  attributes: { campaign_type: string; objective: string; funnel_stage: string; audience: string; audience_type: string; geo: string; theme: string; parse_method: string; first_date: string | null; last_date: string | null } | null;
  total: LensRow; delta: Record<"spend" | "impressions" | "clicks" | "ctr" | "conversions" | "cpa" | "cpm", Delta>;
  daily: DayPoint[];
  adsets: (LensRow & { audience: string; audience_type: string })[];
  ads: (LensRow & { adset: string; ad: string; narrative: string; format: string; creative_url: string; landing_url: string; theme: string; theme_label: string })[];
  audience_line: string;
  mediums: LensRow[];
  reach: { measured: Kpi; rows: ReachRow[] };
  ga4: { matched: boolean; ga4_campaigns: { name: string; match: string }[]; sessions: number | null; engaged_sessions: number | null; engaged_rate: number | null; key_events: number | null; users: number | null; avg_engagement_seconds: number | null;
         landing_pages: { landing_page: string; sessions: number; engaged_rate: number | null; key_events: number; key_event_rate: number | null }[] };
  gaps: string[];
};
