/**
 * Search-to-Sale (S2S) shared types. Imported by the server (engine, collector, API) and — type-only —
 * by the flagship page. No runtime code here.
 */

export type Cadence = "weekly" | "daily" | "manual";
export type PositionSource = "auto" | "dataforseo" | "ahrefs" | "none";

/** tenants.settings.s2s */
export type S2SConfig = {
  /** topic → keywords (the first keyword is the topic's head term, used for Google Trends). */
  topics: Record<string, string[]>;
  /** Indian state names matching leads.region / session_rollup.geo_region. */
  regions: string[];
  /** Overrides tenants.domain for rank lookups. */
  domain?: string;
  cadence: Cadence;
  /** SERP cost cap: keywords checked per collection. */
  maxSerpKeywords: number;
  /** Per-state Google Trends series (one explore call per state × 5 keywords). */
  regionalTrends: boolean;
  /** Cap on explore calls per collection. */
  maxTrendsCalls: number;
  positionSource: PositionSource;
  /** Resolved DataForSEO Google Trends location codes per state (cached by the collector). */
  locationCodes?: Record<string, number>;
};

export type EffectiveConfig = S2SConfig & { isDefault: boolean; tenantDomain: string | null; isDemo: boolean; brand: string; timezone: string };

export type Status = "insufficient" | "no_signal" | "emerging" | "significant";
export type Confidence = "low" | "medium" | "high";

export type LagPoint = { lag: number; r: number | null; n: number; lo: number | null; hi: number | null };

export type Needs = { weeks: number; deals: number };

/** One analysed scope (all cells, a region, a topic, or one topic × region cell) for one driver → outcome pair. */
export type ScopeResult = {
  key: string;
  label: string;
  kind: "all" | "region" | "topic" | "cell";
  topic?: string;
  region?: string;
  cells: number;
  weeks: number;
  deals: number;
  status: Status;
  confidence: Confidence;
  index: number | null;
  lag: number | null;
  r: number | null;
  p: number | null;
  /** 95th percentile of the best-lag r under the block-shuffled null — beat this to be significant. */
  threshold: number | null;
  grangerF: number | null;
  grangerP: number | null;
  /** Weekly closed deals across the scope per +10 driver units, `lag` weeks later. */
  effect: number | null;
  effectLo: number | null;
  effectHi: number | null;
  lags: LagPoint[];
  needs?: Needs;
  components?: { strength: number; significance: number; coverage: number };
};

export type RegionRow = ScopeResult & { organicSessions: number; searchDeals: number; yield: number | null; leads: number };
export type TopicRow = ScopeResult & { organicSessions: number; searchDeals: number; yield: number | null; leads: number; keywords: string[] };

export type ChainStep = { key: "visibility" | "research" | "intent" | "lead" | "deal"; label: string; value: number | null; unit: string; note: string };
export type Hop = { from: string; to: string; medianDays: number | null; p25Days: number | null; p75Days: number | null; n: number; seriesLag: number | null; r: number | null; p: number | null; status: Status | null };

export type SeriesScope = { x: (number | null)[]; xfp: (number | null)[]; y: (number | null)[]; yLead: (number | null)[] };

export type SourceInfo = { key: string; label: string; rows: number; weeks: number; lastFetched: string | null; demo?: boolean; active: boolean };

export type Maturity = {
  level: "early" | "developing" | "mature";
  progress: number;
  weeks: number;
  weeksTarget: number;
  deals: number;
  dealsTarget: number;
  outcomes: number;
  leads: number;
  leadsAwaitingOutcome: number;
  attributedShare: number | null;
  marketWeeks: number;
  unlocks: string[];
};

export type S2SPayload = {
  version: 1;
  computedAt: string;
  asOfWeek: string;
  driver: "market" | "first_party";
  driverLabel: string;
  driverUnit: string;
  demo: boolean;
  headline: {
    index: number | null;
    lag: number | null;
    yield: number | null;
    r: number | null;
    p: number | null;
    status: Status;
    confidence: Confidence;
    sentence: string;
    scopeKey: string;
    effect: number | null;
    effectLo: number | null;
    effectHi: number | null;
  };
  definition: { index: string; lag: string; yield: string; method: string; constants: Record<string, number> };
  overall: ScopeResult;
  alt: { firstParty: ScopeResult | null; byLeadWeek: ScopeResult | null };
  chain: { steps: ChainStep[]; hops: Hop[] };
  regions: RegionRow[];
  topics: TopicRow[];
  cells: ScopeResult[];
  series: { weeks: string[]; scopes: Record<string, SeriesScope> };
  maturity: Maturity;
  sources: SourceInfo[];
  caveats: string[];
  config: { topics: Record<string, string[]>; regions: string[]; cadence: Cadence; isDefault: boolean };
  lastCollection: CollectionInfo | null;
  timing: { ms: number; permutations: number; bootstraps: number };
};

export type CollectionInfo = { id: string; at: string; finishedAt: string | null; status: string; costUsd: number; notes: Record<string, unknown> };

export type CollectPlan = {
  calls: { provider: "dataforseo" | "ahrefs"; endpoint: string; purpose: string; count: number; unitCostUsd: number; costUsd: number }[];
  estCostUsd: number;
  ahrefsUnits: number;
  missing: string[];
  sources: string[];
  backfillWeeks: number;
  keywords: number;
  regions: number;
};
