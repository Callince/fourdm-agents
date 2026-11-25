/**
 * Shared types for the sentiment module (server + UI). No runtime imports — safe for client components.
 */

export const MENTION_SOURCES = ["dataforseo_content", "apify_news", "apify_reviews", "csv", "manual", "demo"] as const;
export type MentionSource = (typeof MENTION_SOURCES)[number];
export type Label = "positive" | "neutral" | "negative";

export type SentimentConfig = {
  brandTerms: string[];
  competitorTerms: string[];
  excludeTerms: string[];
  sources: { dataforseo: boolean; apifyNews: boolean; apifyReviews: boolean };
  apify: { newsActor: string; reviewsActor: string; reviewsQuery?: string; maxItems: number };
  /** Country filter for DataForSEO Content Analysis (ISO-2). */
  country: string;
};

export type SourceStatus = {
  source: MentionSource;
  label: string;
  enabled: boolean;
  configured: boolean;
  hint?: string;
  days: number;
  mentions: number;
  first: string | null;
  last: string | null;
  lastRun: { at: string; status: string; costUsd: number; rows: number; error: string | null } | null;
  costUsd30d: number;
};

export type ConfigPayload = {
  config: SentimentConfig;
  isDefault: boolean;
  brand: string;
  sources: SourceStatus[];
  daily: { date: string; mentions: number; net: number | null }[];
  demo: boolean;
};

export type Maturity = {
  level: "none" | "insufficient" | "early" | "established" | "mature";
  mode: "weekly" | "rolling" | "none";
  overlapDays: number;
  overlapWeeks: number;
  mentionDays: number;
  demandDays: number;
  medianWeeklyMentions: number;
  notes: string[];
};

export type LagBar = { lag: number; r: number | null; p: number | null; band: number | null; n: number };

export type Effect = {
  lagWeeks: number;
  beta: number;
  /** % change in the dealer-locator rate for a −10-point move in net sentiment. */
  pctPer10Down: number;
  ci: [number, number] | null;
};

export type Driver = { key: "net" | "negShare" | "volume"; label: string; bestLag: number; r: number | null; p: number | null; n: number };

export type Spike = {
  kind: "negative" | "positive";
  start: string;
  end: string;
  peak: string;
  z: number;
  mentions: number;
  net: number | null;
  baselineMentions: number;
  themes: string[];
  samples: { text: string; title: string | null; url: string | null; domain: string | null; sentiment: Label; source: string }[];
  study: { week: number; rate: number | null; relPct: number | null; lo: number | null; hi: number | null; placeboLo: number | null; placeboHi: number | null }[] | null;
  baselineRate: number | null;
  minRelPct: number | null;
  studyNote?: string;
};

export type RegionRow = {
  region: string;
  scope: "regional" | "national";
  sessions: number;
  rate: number;
  r: number | null;
  p: number | null;
  lag: number;
  n: number;
  mentions: number;
};

export type WeekPoint = {
  week: string;
  label: string;
  mentions: number;
  net: number | null;
  negShare: number | null;
  rate: number | null;
  sessions: number;
  leadsRate: number | null;
};

export type SentimentReport = {
  computedAt: string;
  brand: string;
  brandTerms: string[];
  demo: boolean;
  sourcesUsed: MentionSource[];
  coverage: { source: MentionSource; days: number; mentions: number; first: string | null; last: string | null }[];
  maturity: Maturity;
  deseasonalized: { applied: boolean; source: string | null };
  headline: { text: string; lagWeeks: number; r: number; p: number; effectPct: number | null; confidence: "low" | "medium" | "high" } | null;
  weekly: WeekPoint[];
  overlay: { label: string; sentiment: number | null; demand: number | null }[];
  lags: LagBar[];
  best: { lag: number; r: number | null; p: number | null; pPerLag: number | null; n: number } | null;
  granger: { lag: number; F: number; p: number | null; pPerm: number; n: number; parametricValid: boolean } | null;
  effect: Effect | null;
  drivers: Driver[];
  leads: { lag: number; r: number | null; p: number | null; n: number } | null;
  spikes: Spike[];
  regional: { scope: "regional" | "national" | "mixed"; note: string; rows: RegionRow[] };
  totals: { mentions: number; net: number | null; negShare: number | null; sessions: number; rate: number | null; perms: number };
  confidence: "low" | "medium" | "high";
  caveats: string[];
};

export type OverviewPayload = {
  ready: boolean;
  demo: boolean;
  net7: number | null;
  netPrev7: number | null;
  mentions7: number;
  spark: number[];
  headline: string | null;
  lagWeeks: number | null;
  p: number | null;
  latestSpike: { kind: "negative" | "positive"; peak: string } | null;
  maturity: Maturity["level"];
};
