// Shapes of the website-movement and audience modules (client + server safe: types only).
import type { Delta } from "@/lib/measure";

/** A rate with its Wilson interval. `value` is null — and `quoted` false — under the minimum sample (385 sessions). */
export type Rate = { value: number | null; low: number | null; high: number | null; n: number; k: number; quoted: boolean; note: string };
/** A difference of two proportions. verdict "thin" = too little data on one side; "same" = not significant. */
export type Sig = { delta: number | null; low: number | null; high: number | null; p: number | null; significant: boolean; verdict: "above" | "below" | "same" | "thin" };
/** rate ÷ site rate × 100 (100 = the site average). */
export type Idx = { value: number | null; low: number | null; high: number | null; quoted: boolean; n: number };

// ───────────── flow ─────────────
export type FlowNode = { id: string; name: string; depth: number; sessions: number; conversions: number; kind: "page" | "other" | "exit" };
export type FlowLink = { source: number; target: number; value: number; conversions: number };
export type FlowEntry = {
  page: string; sessions: number; share: number | null; exit_rate: Rate; exit_vs_site: Sig; conversions: number; key_rate: Rate; key_vs_site: Sig;
  top_next: string | null; top_next_share: number | null;
};
export type FlowView = {
  nodes: FlowNode[]; links: FlowLink[];
  steps: { depth: number; sessions: number; exits: number; onward: number; exit_rate: Rate; of_entries: number | null }[];
  entries: FlowEntry[];
  exits: { page: string; exits: number; share: number | null; exit_rate: Rate; through: number }[];
  before_key_event: { path: string[]; conversions: number; share: number | null }[];
  loops: { sessions: number; share: number | null };
  totals: { entries: number; exits: number; conversions: number; links: number; beyond: number; entry_exit_rate: Rate; key_rate: Rate };
};
export type FlowResult = {
  source: "bigquery" | "reconstructed" | "mixed" | null; exact: boolean;
  page: FlowView | null; type: FlowView | null;
  compare: { entries: Delta; conversions: Delta; entry_exit_rate: Delta; key_rate: Delta } | null;
  typed_pages: number; top_n: number; max_depth: number; method: string; gaps: string[];
  /** rows that only partly overlap the period were scaled by the days they share with it */
  prorated: boolean; span: { from: string; to: string } | null;
  filters: { channels: string[]; campaigns: { campaign: string; channel: string }[] }; channel: string; campaign: string;
};

// ───────────── behaviour ─────────────
export type ProfileRow = {
  key: string; label: string; sessions: number; share: number | null; engaged_rate: Rate; key_event_rate: Rate;
  engagement_time: number | null; pages_per_session: number | null; key_events: number;
  engaged_vs_site: Sig; key_vs_site: Sig; engaged_index: Idx; key_index: Idx;
  sessions_change?: number | null; engaged_rate_before?: number | null; key_event_rate_before?: number | null; page_type?: string;
};
export type BehaviourTotals = { sessions: Delta; users: Delta; engaged_rate: Delta; engagement_time: Delta; pages_per_session: Delta; key_event_rate: Delta; key_events: Delta };
export type BehaviourResult = {
  totals: BehaviourTotals; users_note: string; min_sessions: number; returning_share: Delta;
  by_channel: ProfileRow[]; by_device: ProfileRow[]; by_landing_type: ProfileRow[]; by_new_returning: ProfileRow[]; landings: ProfileRow[];
  heatmap: { available: boolean; cells: { row: string; col: string; value: number; engaged_rate: number | null }[]; note: string; days: number };
  site: { now: Record<string, number>; before: Record<string, number> | null };
  method: string; gaps: string[];
};

export type FunnelStep = {
  key: string; label: string; now: number | null; before: number | null; change: number | null; basis: "observed" | "estimated"; note: string;
  low: number | null; high: number | null; of_sessions: number | null; of_previous: number | null; drop: number | null;
};
export type SiteFunnelResult = {
  steps: FunnelStep[];
  by_channel: { channel: string; sessions: number; engaged: number; reached: number | null; started: number | null; key_events: number; engaged_rate: Rate; reached_rate: Rate | null; started_rate: Rate | null; key_event_rate: Rate }[];
  start_events: string[]; method: string; gaps: string[];
  paid: PaidVsOrganic;
};
export type PaidVsOrganic = {
  groups: ProfileRow[];
  contrasts: { against: string; label: string; engaged_rate: Sig; key_event_rate: Sig; engagement_time: Delta; pages_per_session: Delta }[];
  campaigns: (ProfileRow & { platform: string; campaign: string; match: string; engaged_vs_base?: Sig; key_vs_base?: Sig })[];
  baseline?: string | null; method: string; gaps: string[];
};

// ───────────── who ─────────────
export type DimRow = {
  val: string; sessions: number; share: number | null; users: number; engaged_rate: Rate; key_event_rate: Rate; engaged_index: Idx; key_index: Idx;
  engagement_time: number | null; engaged_sessions: number; key_events: number; share_before: number | null; sessions_change: number | null;
};
export type DimTable = { dim: string; available: boolean; rows: DimRow[]; total_sessions: number; coverage: number | null; share_of: "site" | "dimension"; unknown_sessions: number; values?: number; by_key_index?: string[] };
export type ReachRow = { val: string; ad_share: number | null; ad_impressions: number; spend_share: number | null; visit_share: number | null; engaged_share: number | null; key_share: number | null; index: number | null; gap: number | null; verdict: "over" | "under" | "in_line" | "thin" };
export type ReachTable = { dim: string; rows: ReachRow[]; ad_impressions: number; visitor_sessions: number; platforms: string[] };
export type WhoResult = {
  dims: Record<"age" | "gender" | "country" | "region" | "city" | "language" | "device" | "os" | "browser", DimTable>;
  reached_vs_visited: Partial<Record<"age" | "gender", ReachTable>>;
  site: Record<string, number>; min_sessions: number; aligned: boolean; months: string[]; method: string; gaps: string[];
};
export type AffinityRow = { key: string; views: number; view_share: number | null; time_share: number | null; seconds_per_view: number | null; pages: number; key_events: number; view_share_before: number | null; share_change_pts: number | null };
export type AffinityMatrix = { channels: string[]; keys: string[]; cells: { channel: string; key: string; views: number; share: number | null; index: number | null }[] };
export type InterestsResult = {
  interests: DimTable;
  affinity: { available: boolean; by_topic: AffinityRow[]; by_type: AffinityRow[]; by_intent: AffinityRow[]; channel_type: AffinityMatrix; channel_topic: AffinityMatrix; typed_view_share: number | null; pages_typed: number };
  min_sessions: number; aligned: boolean; method: string; gaps: string[];
};

// ───────────── intent ─────────────
export type TierMix = { sessions: number; counts: Record<string, number>; bounced: number | null; browsing: number | null; evaluating: number | null; high_intent: number | null; ids: number | null; channel?: string; quoted?: boolean };
export type SearchIntent = {
  key: string; label: string; rule: string; clicks: number; impressions: number; ctr: number | null; position: number | null; click_share: number | null; impression_share: number | null; queries: number;
  clicks_before: number | null; impressions_before: number | null; clicks_change: number | null; impressions_change: number | null; click_share_before: number | null;
  top: { query: string; clicks: number; impressions: number; position: number | null }[];
};
export type IntentResult = {
  tiers: { available: boolean; now: TierMix | null; before: TierMix | null; by_channel: TierMix[]; cutoffs: Record<string, { q25: number | null; q75: number | null; n: number; label: string }>; signals_used: string[]; signals_missing: string[]; units: number; method: string };
  actions: { event: string; kind: string; kind_label: string; is_key_event: boolean; count: number; share: number | null; before: number | null; change: number | null; top_page: string | null; top_channel: string | null; top_channel_share: number | null }[];
  search: { available: boolean; intents: SearchIntent[]; total_clicks: number; total_impressions: number; before_clicks: number | null; queries: number; rules: { key: string; label: string; rule: string }[] };
  geo: Record<"city" | "region" | "country", DimTable>;
  min_sessions: number; aligned: boolean; method: string; gaps: string[];
};

// ───────────── the site read ─────────────
export type SitePage = { page_path: string; url: string; status: number | null; title: string; h1: string; word_count: number | null; page_type: string; topic: string; intent: string; has_form: boolean; has_price: boolean; method: string; read_at: string; views?: number | null };
export type CrawlState = {
  job: { id: string; status: "running" | "done" | "failed"; log: string[]; error: string | null; started_at: string; finished_at: string | null } | null;
  result: { pages: number; read: number; path_rules: number; topics: { method: string; k: number; silhouette: number | null }; notes: string[]; gaps: string[] } | null;
  pages: number; read_at: string | null; stale: boolean; reason: string; view_share: number | null; site: string; is_demo: boolean;
};

export type SiteSummary = { sessions: Delta; engaged_rate: Delta; key_event_rate: Delta; returning_share: Delta; pages_per_session: Delta; top_entry: { page: string; sessions: number; share: number | null } | null };

export const TIER_LABEL: Record<string, string> = { bounced: "Bounced", browsing: "Browsing", evaluating: "Evaluating", high_intent: "High intent" };
export const PAGE_TYPE_LABEL: Record<string, string> = {
  home: "Home", category: "Category", product: "Product", article: "Article", pricing: "Pricing & offers", compare: "Compare", locator: "Locator", form: "Form", support: "Support", about: "About", other: "Other",
  "(exit)": "Exit", "other pages": "Other pages",
};
export const INTENT_LABEL: Record<string, string> = { learn: "Learn", compare: "Compare", buy: "Buy", support: "Support", brand: "Brand" };
