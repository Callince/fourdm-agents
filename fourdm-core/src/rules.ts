/**
 * The factory's shared rules (step 0.6): one set of campaign verdict names and cut-offs, and one list of named
 * share-of-voice measures. Plain data and pure functions — safe to import in the browser as well as on the server.
 *
 * The Python analysis (campaign-manager `pcm/past/analyze.py` RULES) carries the same cut-offs; the rules test checks
 * that the two stay equal.
 */

/* ───────────── campaign verdicts ───────────── */

export type Verdict = "continue" | "fix" | "drop" | "insufficient";

export const VERDICT_RULES = {
  min_spend_share: 0.01,      // an entity needs at least 1% of account spend …
  min_days: 7,                // … and 7 active days …
  min_clicks: 100,            // … and 100 clicks before it gets a verdict
  continue_ratio: 0.85,       // cost per outcome at or below 85% of the benchmark → continue
  drop_ratio: 1.4,            // above 140% of the benchmark → drop
  zero_outcome_multiple: 3.0, // spent 3x the benchmark cost per outcome without one outcome → drop
} as const;
export type VerdictRules = { [K in keyof typeof VERDICT_RULES]: number };

const pc = (r: number) => `${Math.round(r * 100)}%`;
export const VERDICTS: Record<Verdict, { label: string; tone: "success" | "warning" | "danger" | "muted"; color: string; blurb: string }> = {
  continue: { label: "Continue", tone: "success", color: "#10b981", blurb: `At or below ${pc(VERDICT_RULES.continue_ratio)} of the median cost` },
  fix: { label: "Fix", tone: "warning", color: "#f59e0b", blurb: "Inside the band, or fatiguing" },
  drop: { label: "Drop", tone: "danger", color: "#f43f5e", blurb: `Past ${pc(VERDICT_RULES.drop_ratio)} of the median, or spend with no outcome` },
  insufficient: { label: "No verdict", tone: "muted", color: "#94a3b8", blurb: "Too little data, or no like-for-like peers" },
};
export const VERDICT_ORDER: Verdict[] = ["continue", "fix", "drop", "insufficient"];

/** Names older outputs used for the same verdicts. Stored results keep reading correctly. */
const VERDICT_ALIASES: Record<string, Verdict> = { scale: "continue", keep: "continue", stop: "drop", pause: "drop", thin: "insufficient", "no verdict": "insufficient" };
export function normalizeVerdict(v: unknown): Verdict | null {
  const k = String(v ?? "").trim().toLowerCase();
  if (k in VERDICTS) return k as Verdict;
  return VERDICT_ALIASES[k] ?? null;
}

export type VerdictInput = {
  /** Cost per outcome of the entity, or null when it has no outcome. */
  costPerOutcome: number | null;
  /** The benchmark it is judged against (the account's spend-weighted median cost per outcome), or null when there is none. */
  benchmark: number | null;
  spend: number; accountSpend: number; days: number; clicks: number;
  /** Click-through falling while cost per outcome rises: a "continue" becomes a "fix". */
  fatigue?: boolean;
  /** Reach campaigns are not held to the click minimum. */
  awareness?: boolean;
};
/** The verdict on one campaign, ad set or ad, on cost per outcome against the benchmark. */
export function campaignVerdict(i: VerdictInput, rules: VerdictRules = VERDICT_RULES): Verdict {
  if (i.spend < rules.min_spend_share * i.accountSpend || i.days < rules.min_days || (!i.awareness && i.clicks < rules.min_clicks)) return "insufficient";
  if (i.benchmark == null || !(i.benchmark > 0)) return "insufficient";
  if (i.costPerOutcome == null) return i.spend >= rules.zero_outcome_multiple * i.benchmark ? "drop" : "insufficient";
  const ratio = i.costPerOutcome / i.benchmark;
  const v: Verdict = ratio <= rules.continue_ratio ? "continue" : ratio > rules.drop_ratio ? "drop" : "fix";
  return v === "continue" && i.fatigue ? "fix" : v;
}

/* ───────────── share of voice ───────────── */

export type SovMeasure = "search" | "ai_answers" | "news" | "creators" | "weighted_mentions";

/**
 * "Share of voice" is not one number: each channel has its own, and each is shown under its own name. Every one of
 * them is the brand's part of a total that it and its named competitors make up together.
 */
export const SOV_MEASURES: Record<SovMeasure, { label: string; short: string; formula: string; basis: "estimated" | "measured" }> = {
  search: {
    label: "Search share of voice", short: "Search",
    formula: "The brand's estimated organic clicks (search volume × click-through rate at its position, summed over the keyword set) ÷ the same total for the brand and its named competitors. The keyword set is stated beside the figure.",
    basis: "estimated",
  },
  ai_answers: {
    label: "AI share of voice", short: "AI answers",
    formula: "The brand's namings ÷ all brand and competitor namings in the same AI answers.",
    basis: "measured",
  },
  news: {
    label: "News share of voice", short: "News",
    formula: "Articles naming the brand ÷ articles naming the brand or a named competitor, in the same period.",
    basis: "measured",
  },
  creators: {
    label: "Creator share of voice", short: "Creators",
    formula: "Impressions of creator posts about the brand ÷ impressions of creator posts about the brand or a named competitor, over 90 days.",
    basis: "estimated",
  },
  weighted_mentions: {
    label: "Weighted mention share", short: "Mentions",
    formula: "Each mention weighted by its reach and the credibility of its source; one narrative's weighted mentions ÷ all weighted mentions. A share between narratives, not between brands.",
    basis: "estimated",
  },
};

/** The two keyword sets the search measure is read over; the scope is always shown with the figure. */
export const SEARCH_SOV_SCOPES = {
  campaign_keywords: "the campaign's keyword set, with the click-through curve measured on the brand's own Search Console data where there is enough of it",
  all_ranked_keywords: "every keyword each site ranks for, as estimated by the rank-data provider",
} as const;

/** Share of a total, or null when there is no total — never 0 for "nothing to compare". */
export function shareOf(brand: number | null | undefined, all: Array<number | null | undefined>): number | null {
  const total = all.reduce<number>((s, v) => s + (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0), 0);
  if (!(total > 0) || typeof brand !== "number" || !Number.isFinite(brand)) return null;
  return Math.max(0, brand) / total;
}
/** Search share of voice from ranking rows: Σ volume × CTR(position) per site ÷ the total over all sites given. */
export function searchShareOfVoice(rows: Array<{ site: string; volume: number; position: number | null }>, ctr: (position: number) => number): Record<string, number | null> {
  const clicks: Record<string, number> = {};
  for (const r of rows) {
    clicks[r.site] ??= 0;
    if (r.position != null && r.position >= 1 && r.volume > 0) clicks[r.site] += r.volume * Math.max(0, ctr(r.position));
  }
  const all = Object.values(clicks);
  return Object.fromEntries(Object.entries(clicks).map(([s, c]) => [s, shareOf(c, all)]));
}
