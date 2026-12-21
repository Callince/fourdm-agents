/**
 * Shapes of the SEO achievements blocks (client + server safe). They are produced by python/bmm/seowins and
 * assembled by src/server/measure/seo/index.ts; the page and the fact pack read the same objects.
 */
import type { Delta, Period } from "@/lib/measure";

/** A figure against the comparison period and against the pre-campaign baseline. */
export type Two = { vs_compare: Delta; vs_baseline: Delta };
export type Sig = { n_now: number; n_before: number; delta: number | null; low: number | null; high: number | null; significant: boolean | null; verdict: "up" | "down" | "not significant" | "too little data"; note?: string };

export type Visibility = {
  available: boolean; source: "site_totals" | "query_rows" | "none"; source_label: string; source_note: string; split_note: string;
  days: { now: number; expected: number };
  totals: Record<"clicks" | "impressions" | "ctr" | "position", Two> | null;
  brand: (Record<"clicks" | "impressions" | "ctr", Two> & { share_of_clicks: number | null }) | null;
  non_brand: (Record<"clicks" | "impressions" | "ctr", Two> & { share_of_clicks: number | null }) | null;
  reading?: { brand: string; non_brand: string };
  significance: Partial<Record<"clicks" | "impressions" | "non_brand_clicks" | "brand_clicks" | "brand_impressions", Sig>>;
  series: { date: string; clicks: number | null; impressions: number | null; position: number | null; brand_clicks: number | null; non_brand_clicks: number | null; cmp_clicks: number | null; cmp_impressions: number | null; cmp_brand_clicks: number | null; cmp_non_brand_clicks: number | null }[];
  by_device: DimRow[]; by_country: DimRow[]; dims_note?: string;
  yoy: { from: string; to: string; clicks: Delta; impressions: Delta; non_brand_clicks: Delta; brand_clicks: Delta } | null;
  seasonality_note: string; gaps: string[]; method: string;
};
export type DimRow = { key: string; clicks: Delta; impressions: Delta; ctr: number | null; position: number | null };

export type KwRow = {
  keyword: string; cluster: string; kw_type: string; source: string; before: number | null; after: number | null; before_date: string | null; after_date: string | null;
  change: number | null; url: string; volume: number | null; impressions: number | null; clicks: number | null; band_before: string; band_after: string; est_clicks?: number;
};
export type Rankings = {
  available: boolean; tracked: number; implicit: boolean; start_date: string; end_date: string;
  bands: { band: string; label: string; start: number; end: number }[];
  movers: Record<"entered_top3" | "entered_top10" | "new_rankings" | "climbers" | "fell", KwRow[]>;
  counts: Partial<Record<"improved" | "declined" | "unchanged" | "entered_top3" | "entered_top10" | "new_rankings" | "lost_ranking" | "left_top10" | "left_top3", number>>;
  page_one: Delta; top3: Delta; sources: Record<string, number>; no_reading: number;
  clusters: { cluster: string; keywords: number; top10_start: number; top10_end: number; top3_start: number; top3_end: number; avg_start: number | null; avg_end: number | null; won: boolean }[];
  clusters_note?: string;
  est_clicks: { value: number; low: number; high: number; basis: "estimated"; keywords: number; note: string } | null;
  curve: { position: number; ctr: number; ctr_fit: number | null; low: number | null; high: number | null; impressions: number; clicks: number; thin: boolean }[]; curve_note?: string;
  rows: KwRow[]; gaps: string[]; method: string;
};

export type PageRow = { page: string; clicks: Delta; impressions: Delta; gain: number | null; impressions_gain: number | null; position: Delta };
export type Pages = {
  available: boolean; source: string; reference?: string | null; gainers: PageRow[]; by_impressions?: PageRow[];
  new_pages: { page: string; first_click: string; clicks: number; impressions: number }[];
  newly_page_one: { page: string; query: string; position_before: number | null; position_now: number; impressions: number; clicks: number; is_brand: boolean }[]; newly_page_one_total?: number | null;
  pages_with_clicks: Delta; gaps: string[]; method: string;
};

export type MediaValue = {
  value: number | null; low: number | null; high: number | null; basis: "estimated"; currency: string; before: number | null; change: number | null; avg_cpc: number | null;
  non_brand_clicks?: number; clicks_valued?: number;
  coverage: { exact_clicks: number; nearest_clicks: number; cluster_clicks: number; average_clicks: number; tool_clicks: number; unvalued_clicks: number; exact_share: number | null; nearest_share: number | null; average_share: number | null; paid_terms: number } | null;
  top: { query: string; clicks: number; cpc: number; value: number; match: string; matched_term: string }[]; note?: string; gap?: string | null; range_note?: string;
};
export type TrafficValue = {
  available: boolean;
  organic: Record<"sessions" | "engaged_sessions" | "key_events" | "revenue" | "new_users" | "leads" | "engaged_rate" | "key_event_rate", Two> | null;
  share: Record<"sessions" | "key_events" | "new_users", Two> | null;
  series: { date: string; sessions: number; engaged_sessions: number; key_events: number }[];
  significance: Partial<Record<"sessions" | "key_events", Sig>>;
  media_value: MediaValue; gaps: string[]; method: string;
};

export type Snapshot = { date: string; ref_domains: number | null; backlinks: number | null; domain_rank: number | null };
export type Authority = {
  available: boolean; source?: string; domain?: string; opening?: Snapshot; closing?: Snapshot; ref_domains: Delta; backlinks: Delta; domain_rank?: Delta;
  net: number | null; net_backlinks?: number | null; gained: number | null; lost: number | null; net_delta: Delta; snapshots?: number; rank_note?: string;
  series: (Snapshot & { new: number | null; lost: number | null })[]; gaps: string[]; method: string;
};

export type AiRate = { n: number; mentions: number; cited: number; mention_rate: number | null; citation_rate: number | null; mention_ci: [number | null, number | null]; citation_ci: [number | null, number | null] };
export type AiEngine = AiRate & {
  engine: string; label: string; first: AiRate & { run: string }; last: AiRate & { run: string };
  change_points: number | null; citation_change_points: number | null; p: number | null; verdict: string; citation_verdict?: string;
};
export type AiSlice = { n: number; mentions: number; cited: number; mention_rate: number | null; citation_rate: number | null; mention_ci: [number | null, number | null] };
export type AiShare = { brand_sov: number | null; leader: string | null; leader_is_brand: boolean; shares: { name: string; share: number | null }[] };
export type AiQuestion = AiSlice & { prompt: string; cluster: string; stage: string; engines: { engine: string; label: string; n: number; mentions: number; cited: number }[]; named_instead: { name: string; rate: number | null }[]; cited_url: string; excerpt: string };
export type AiAnswers = {
  available: boolean; engines: AiEngine[]; overall: AiEngine | null; runs: string[]; late?: boolean; first_citations: { engine: string; label: string; date: string }[]; gaps: string[]; method: string;
  sov: (AiShare & { note: string }) | null; by_stage: (AiSlice & { stage: string; questions: number })[]; by_cluster: (AiSlice & AiShare & { cluster: string; key: string; questions: number })[];
  sov_by_engine: (AiShare & { engine: string; label: string })[]; questions: AiQuestion[]; competitors: { name: string; answers: number; mention_rate: number | null }[];
  sources: { domain: string; answers: number; share: number | null; kind: string }[]; own_site_share?: number | null;
  lost_questions: { prompt: string; cluster: string; stage: string; n: number; mention_rate: number | null; named_instead: { name: string; rate: number | null }[] }[];
  sentiment: { sentiment: string; answers: number; share: number | null }[]; run_series: (AiSlice & { run: string })[];
  referrals: { sessions: Delta; key_events: Delta; engines: { engine: string; label: string; sessions: number; engaged_sessions: number; key_events: number; key_event_rate: number | null }[]; note: string } | null;
  readiness: { read_at: string; bots: AiBot[] } | null; questions_asked: number; answers_with_sources: number;
};

export type KwStatus = "won" | "retained" | "lost";
export type KwStatusRow = { keyword: string; cluster: string; kw_type: string; status: KwStatus; tags: string[]; before: number | null; after: number | null; change: number | null; url: string; source: string;
  clicks: number | null; clicks_before: number | null; impressions: number | null; volume: number | null; reason: string; ai: boolean };
export type KeywordStatus = {
  available: boolean; gaps: string[]; method: string; counts: Record<KwStatus | "not_ranking", number>; clicks: { won: number | null; retained: number | null; lost_before: number | null; lost_now: number | null }; clicks_lost: number | null;
  rows: KwStatusRow[]; total: number; by_cluster: { cluster: string; keywords: number; won: number; retained: number; lost: number; clicks: number; clicks_before: number }[]; tags: Record<string, number>;
  tolerance: number; implicit: boolean; start_date: string | null; end_date: string | null;
};
export type NarrKw = { keyword: string; before: number | null; after: number | null; clicks: number | null; clicks_before: number | null; tags: string[] };
export type Narrative = {
  theme: string; kind: string; verdict: "winning" | "emerging" | "holding" | "losing"; keywords: number; clicks: Delta; gain: number | null; share_of_clicks: number | null; won: number; retained: number; lost: number; new: number;
  page_one: Delta; top3: Delta; avg_position: Delta; top_page: string; drivers: NarrKw[]; drags: NarrKw[]; shipped: { title: string; done_on: string | null }[];
  ai: { n: number; questions: number; mention_rate: number | null; citation_rate: number | null; leader: string | null; brand_sov: number | null } | null;
};
export type Narratives = { available: boolean; gaps: string[]; method: string; items: Narrative[]; basis: string; counts: Record<Narrative["verdict"], number> };
export type ScorePillar = { key: string; label: string; weight: number; score: number | null; before: number | null; change: number | null; band: string | null; basis: string; method: string; detail: string; interval: [number, number] | null };
export type Scores = { available: boolean; index: number | null; index_before: number | null; band: string | null; pillars: ScorePillar[]; measured: number; total: number; weight_measured: number; compared: number; gaps: string[]; note: string; method: string };

export type BrandImpact = {
  branded_demand: { impressions: Two; clicks: Two; share_of_clicks: number | null; significance: { impressions?: Sig | null; clicks?: Sig | null }; yoy_clicks?: Delta | null; note: string } | null;
  share_of_search: { available: boolean; basis?: string; months?: string[]; rows: { domain: string; is_brand: boolean; est_traffic: number; share: number }[]; brand_share?: number; note?: string; needs?: string };
  new_users: { organic: Two; share: Two; note: string } | null;
  assisted: { available: boolean; converting_paths?: number; with_organic?: number; share?: number | null; share_ci?: [number | null, number | null]; organic_last?: number; assisted_only?: number; assisted_share?: number | null; note: string };
  halo: { shown: boolean; n_weeks: number; text: string; tested: { lag_weeks: number; r: number; p: number; p_adjusted: number; n: number }[]; best?: { lag_weeks: number; r: number; p: number; p_adjusted: number; n: number } | null; method?: string };
  ai: { available: boolean; n: number | null; mention_rate: number | null; citation_rate: number | null; verdict: string | null; engines: number };
  media_value: Pick<MediaValue, "value" | "low" | "high" | "basis" | "currency" | "before" | "change" | "note">;
  gaps: string[]; method: string;
};

export type WorkRead = {
  id: number | string | null; done_on: string | null; title: string; workstream: string; page: string; keywords: string[]; in_period: boolean;
  status: "read" | "too_little" | "too_recent" | "no_page" | "no_date" | "no_read";
  clicks: Delta | null; site: Delta | null; position: Delta | null;
  prepost: { status?: string; effect?: number | null; ci_low?: number | null; ci_high?: number | null; significant?: boolean | null; control_corr?: number | null; note?: string; unit?: string } | null;
  sentence: string;
};
export type Attribution = { available: boolean; items: WorkRead[]; readable: number; minimum: string; gaps: string[]; method: string };
export type Milestone = { date: string; kind: string; title: string; detail: string; weight: number };
export type Milestones = { available: boolean; items: Milestone[]; gaps: string[]; method: string };

export type SeoBlocks = {
  visibility: Visibility; rankings: Rankings; pages: Pages; traffic_value: TrafficValue; authority: Authority; ai: AiAnswers;
  brand_impact: BrandImpact; attribution: Attribution; milestones: Milestones;
  keyword_status: KeywordStatus; narratives: Narratives; scores: Scores;
};
export const SEO_BLOCKS = ["visibility", "rankings", "pages", "traffic_value", "authority", "ai", "brand_impact", "attribution", "milestones", "keyword_status", "narratives", "scores"] as const;
export type SeoBlockKey = (typeof SEO_BLOCKS)[number];

export type SeoAchievements = SeoBlocks & {
  period: Period; compare: Period | null; compare_mode: string; baseline: Period | null;
  brand: string; currency: string; is_demo: boolean;
  coverage: { gsc_from: string | null; gsc_to: string | null; site_from: string | null; site_to: string | null; ga4_from: string | null; ga4_to: string | null; rank_to: string | null };
  gaps: string[]; grain_note: string;
};

export type SeoSummary = {
  non_brand_clicks: Delta; impressions: Delta; keywords_on_page_one: Delta; organic_key_events: Delta;
  media_value: Delta & { basis: "estimated"; low: number | null; high: number | null; currency: string };
  gaps: string[];
};

export type TrackedKeyword = {
  id: number; keyword: string; cluster: string; kw_type: string; target_url: string; target_position: number | null; volume: number | null; cpc: number | null; difficulty: number | null; origin: string;
  position: number | null; position_date: string | null; position_source: string | null;
};
export type WorkItem = { id: number; done_on: string | null; workstream: string; title: string; detail: string; page: string; keywords: string[]; status: string; origin: string };
export type TrackResult = { keywords: number; gsc_backfilled: number; dataforseo_checked: number; authority: boolean; ai_answers: number; gaps: string[]; cost_usd: number };

export type AiStage = { key: "questions" | "models" | "ask" | "score" | "store" | "access"; label: string; status: "pending" | "running" | "done" | "skipped" | "failed"; detail: string; ms: number | null };
export type AiBot = { bot: string; operator: string; purpose: string; allowed: boolean | null; rule: string };
export type AiRun = {
  id: number; trigger: string; status: "running" | "done" | "partial" | "failed"; stages: AiStage[]; questions: number; answers: number; engines?: { engine: string; answers: number }[];
  cost_usd: number; gaps: string[]; prompts: { prompt: string; cluster: string; stage: string; from: string }[]; readiness: { read_at: string; bots: AiBot[] } | null; started_at: string; finished_at: string | null;
};
