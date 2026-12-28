/**
 * Shared vocabulary of the measurement layer (client + server safe: no imports from server code).
 * One definition of a period, a funnel stage, a lens and a narrative theme — every module uses these.
 */

export type Period = { from: string; to: string };                    // inclusive ISO dates
export type CompareMode = "prev" | "yoy" | "none";
export type Basis = "observed" | "estimated" | "assumed";

/** A figure with how it was obtained. `value: null` = could not be measured; say why in `note`. */
export type Measured = { value: number | null; basis: Basis; note?: string; low?: number | null; high?: number | null };
/** A figure against its comparison period. `change` is a fraction (0.12 = +12%); null when either side is missing or the base is zero. */
export type Delta = { now: number | null; before: number | null; change: number | null };

export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s).getTime());
export const addDays = (s: string, n: number) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
export const daysIn = (p: Period) => Math.round((parse(p.to).getTime() - parse(p.from).getTime()) / 86400000) + 1;

/** The period a period is compared with: the same number of days just before it, or the same dates a year earlier. */
export function comparePeriod(p: Period, mode: CompareMode): Period | null {
  if (mode === "none") return null;
  if (mode === "yoy") {
    const f = parse(p.from), t = parse(p.to);
    f.setFullYear(f.getFullYear() - 1); t.setFullYear(t.getFullYear() - 1);
    return { from: iso(f), to: iso(t) };
  }
  const n = daysIn(p);
  return { from: addDays(p.from, -n), to: addDays(p.from, -1) };
}

export const delta = (now: number | null | undefined, before: number | null | undefined): Delta => {
  const a = now ?? null, b = before ?? null;
  return { now: a, before: b, change: a != null && b != null && b !== 0 ? (a - b) / Math.abs(b) : null };
};
/** A ratio that is null — never 0 — when it cannot be computed. */
export const ratio = (num: number | null | undefined, den: number | null | undefined): number | null =>
  num != null && den != null && den !== 0 && isFinite(num) && isFinite(den) ? num / den : null;

export const PERIOD_PRESETS = [
  { key: "brief", label: "Campaign window" },
  { key: "7d", label: "Last 7 days" },
  { key: "28d", label: "Last 28 days" },
  { key: "90d", label: "Last 90 days" },
  { key: "mtd", label: "This month" },
  { key: "lm", label: "Last month" },
  { key: "qtd", label: "This quarter" },
  { key: "custom", label: "Custom dates" },
] as const;
export type PresetKey = (typeof PERIOD_PRESETS)[number]["key"];

/** Resolve a preset to dates. `brief` = the brief's window, cut at yesterday when the campaign is still running. */
export function presetPeriod(key: PresetKey, brief: { start_date: string | null; end_date: string | null }, today = new Date()): Period | null {
  const y = new Date(today); y.setDate(y.getDate() - 1);
  const yd = iso(y);
  switch (key) {
    case "brief": {
      // To today while the brief runs: the five-minute refresh keeps today's figures (still changing) coming in. A brief
      // with no end date is not refreshed (connect/api runsToday), so it ends yesterday as before.
      if (!brief.start_date) return null;
      const td = brief.end_date ? iso(today) : yd;
      const to = brief.end_date && brief.end_date < td ? brief.end_date : td;
      return to >= brief.start_date ? { from: brief.start_date, to } : { from: brief.start_date, to: brief.end_date ?? brief.start_date };
    }
    case "7d": return { from: addDays(yd, -6), to: yd };
    case "28d": return { from: addDays(yd, -27), to: yd };
    case "90d": return { from: addDays(yd, -89), to: yd };
    case "mtd": return { from: iso(new Date(today.getFullYear(), today.getMonth(), 1)), to: yd >= iso(new Date(today.getFullYear(), today.getMonth(), 1)) ? yd : iso(today) };
    case "lm": return { from: iso(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: iso(new Date(today.getFullYear(), today.getMonth(), 0)) };
    case "qtd": { const q = Math.floor(today.getMonth() / 3) * 3; return { from: iso(new Date(today.getFullYear(), q, 1)), to: yd }; }
    default: return null;
  }
}

/**
 * The share of a window's budget that should be spent by `now` (UTC days): the whole days before today, plus the part
 * of today that has passed when today's spend is already stored (the five-minute refresh brings it).
 */
export function expectedShare(w: Period, now: Date, withToday: boolean): number {
  const day = now.toISOString().slice(0, 10);
  if (day < w.from) return 0;
  if (day > w.to) return 1;
  const part = withToday ? (now.getTime() - Date.parse(`${day}T00:00:00Z`)) / 864e5 : 0;
  return (daysIn({ from: w.from, to: day }) - 1 + part) / daysIn(w);
}

/** "Updated 3 min ago": how fresh the brand's data is, for the period bar. */
export function updatedLabel(at: string, now = Date.now()): string {
  const min = Math.floor((now - Date.parse(at)) / 60e3);
  if (min < 1) return "Updated just now";
  if (min < 60) return `Updated ${min} min ago`;
  if (min < 24 * 60) return `Updated ${Math.floor(min / 60)} h ago`;
  return `Updated on ${new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
}

// ───────────── Funnel ─────────────
/** dim_entity.funnel_stage values, with the plain names shown to a brand team. */
export const STAGES = [
  { key: "awareness", short: "TOFU", label: "Awareness", blurb: "People who saw the brand", color: "var(--c1)" },
  { key: "consideration", short: "MOFU", label: "Consideration", blurb: "People who engaged or came to the site", color: "var(--c3)" },
  { key: "conversion", short: "BOFU", label: "Conversion", blurb: "People who enquired or bought", color: "var(--c5)" },
  { key: "retargeting", short: "RET", label: "Retargeting", blurb: "People brought back after a first touch", color: "var(--c4)" },
] as const;
export type StageKey = (typeof STAGES)[number]["key"];
export const stageOf = (k: string) => STAGES.find((s) => s.key === k) ?? null;

// ───────────── Lenses (ways to group paid delivery) ─────────────
/** `col` is the SQL expression over fact_daily f ⨝ dim_entity e (ad level) ⨝ narrative_map n. `from: "ad_rows"` lenses read ad_rows instead (account currency). */
export const LENSES = [
  { key: "platform", label: "Platform", group: "Where" },
  { key: "medium", label: "Medium / placement", group: "Where" },
  { key: "device", label: "Device", group: "Where" },
  { key: "geo", label: "Geography", group: "Where" },
  { key: "campaign", label: "Campaign", group: "Structure" },
  { key: "campaign_type", label: "Campaign type", group: "Structure" },
  { key: "objective", label: "Objective", group: "Structure" },
  { key: "funnel_stage", label: "Funnel stage", group: "Structure" },
  { key: "adset", label: "Ad set / ad group", group: "Structure" },
  { key: "audience", label: "Audience", group: "Who" },
  { key: "audience_type", label: "Audience type", group: "Who" },
  { key: "theme", label: "Narrative", group: "What was said" },
  { key: "sub_theme", label: "Narrative angle", group: "What was said" },
  { key: "hook", label: "Hook", group: "What was said" },
  { key: "offer", label: "Offer", group: "What was said" },
  { key: "format", label: "Creative format", group: "What was said" },
  { key: "ad", label: "Creative", group: "What was said" },
  { key: "month", label: "Month", group: "When" },
  { key: "week", label: "Week", group: "When" },
  { key: "weekday", label: "Day of week", group: "When" },
] as const;
export type LensKey = (typeof LENSES)[number]["key"];

/** The metrics every lens row carries. Ratios are null when the denominator is zero. */
export type LensRow = {
  key: string; label: string;
  spend: number; impressions: number; clicks: number; link_clicks: number; conversions: number; leads: number; purchases: number; revenue: number;
  video_views: number; thruplays: number; engagements: number;
  sessions: number | null; engaged_sessions: number | null; key_events: number | null;       // GA4, where the campaign could be matched
  ctr: number | null; cpm: number | null; cpc: number | null; cvr: number | null; cpa: number | null; roas: number | null;
  engagement_rate: number | null; view_rate: number | null; spend_share: number | null;
  entities: number; days: number;
};

// ───────────── Narratives ─────────────
export const NARRATIVE_THEMES = [
  { key: "price_value", label: "Price & value", color: "var(--c4)" },
  { key: "offer_urgency", label: "Offer & urgency", color: "var(--c7)" },
  { key: "product_feature", label: "Product & features", color: "var(--c6)" },
  { key: "performance_quality", label: "Performance & quality", color: "var(--c1)" },
  { key: "trust_proof", label: "Trust & proof", color: "var(--c5)" },
  { key: "emotion_story", label: "Emotion & story", color: "var(--c2)" },
  { key: "lifestyle_identity", label: "Lifestyle & identity", color: "var(--c3)" },
  { key: "problem_solution", label: "Problem → solution", color: "var(--c8)" },
  { key: "innovation_new", label: "New & innovative", color: "var(--c6)" },
  { key: "sustainability_purpose", label: "Purpose & sustainability", color: "var(--c5)" },
  { key: "convenience_service", label: "Convenience & service", color: "var(--c3)" },
  { key: "community_social", label: "Community & social proof", color: "var(--c2)" },
  { key: "education_howto", label: "Education & how-to", color: "var(--c1)" },
  { key: "brand_legacy", label: "Brand & legacy", color: "var(--c4)" },
  { key: "other", label: "Unclassified", color: "var(--muted-foreground)" },
] as const;
export type ThemeKey = (typeof NARRATIVE_THEMES)[number]["key"];
export const themeOf = (k: string) => NARRATIVE_THEMES.find((t) => t.key === k) ?? NARRATIVE_THEMES[NARRATIVE_THEMES.length - 1];

/** Is a narrative working on a platform? Decided in Python against the platform's own average, with an interval. */
export const VERDICTS = {
  working: { label: "Working", badge: "success" },
  mixed: { label: "Mixed", badge: "warning" },
  not_working: { label: "Not working", badge: "danger" },
  thin: { label: "Too little data", badge: "muted" },
} as const;
export type VerdictKey = keyof typeof VERDICTS;

// ───────────── Brand connect score ─────────────
export const BRAND_PILLARS = [
  { key: "reach", label: "Reach", weight: 0.15, blurb: "How much of the planned audience the brand has reached" },
  { key: "recall", label: "Recall", weight: 0.2, blurb: "People who look for the brand by name: branded search and direct visits" },
  { key: "engagement", label: "Engagement", weight: 0.2, blurb: "How deeply visitors engage once they arrive" },
  { key: "loyalty", label: "Loyalty", weight: 0.15, blurb: "People who come back" },
  { key: "intent", label: "Intent", weight: 0.2, blurb: "Visitors who take a step towards buying" },
  { key: "advocacy", label: "Advocacy", weight: 0.1, blurb: "People who interact with and follow the brand on social" },
] as const;
export type PillarKey = (typeof BRAND_PILLARS)[number]["key"];
/** How to read a 0–100 score. */
export const SCORE_BANDS = [
  { min: 80, label: "Strong connect", tone: "success", read: "The audience knows the brand, returns to it and acts. Protect it and scale reach." },
  { min: 60, label: "Building", tone: "info", read: "A healthy base with one or two weak pillars. Fix the weakest pillar before adding spend." },
  { min: 40, label: "Shallow", tone: "warning", read: "People see the brand but do not yet seek it out or return. Nurture before you widen." },
  { min: 0, label: "Weak", tone: "danger", read: "Reach is not turning into recall or intent. Revisit the message and the audience." },
] as const;
export const bandOf = (score: number | null) => (score == null ? null : SCORE_BANDS.find((b) => score >= b.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]);

// ───────────── Insight council ─────────────
export const COUNCIL_SECTIONS = [
  { key: "overview", label: "Whole picture" },
  { key: "performance", label: "Campaigns & spend" },
  { key: "funnel", label: "Funnel fill" },
  { key: "narratives", label: "Narratives" },
  { key: "website", label: "Website movement" },
  { key: "audience", label: "Audience" },
  { key: "brand", label: "Brand connect" },
  { key: "seo", label: "SEO achievements" },
] as const;
export type CouncilSection = (typeof COUNCIL_SECTIONS)[number]["key"] | "custom";

/** One fact an analyst may cite. `display` is exactly what is printed; models refer to it as {{id}} and never write a number themselves. */
export type Fact = { id: string; label: string; display: string; value?: number | null; unit?: string; basis?: Basis; source?: string; group?: string };
export type CouncilFinding = {
  title: string; body: string; evidence: string[];
  /** How many analysts raised this point, out of how many answered. */
  agree: number; of: number; dissent?: string;
  confidence: "high" | "medium" | "low"; kind: "win" | "risk" | "opportunity" | "learning"; action: string; horizon: "now" | "next" | "later";
};
export type CouncilRun = {
  id: string; section: CouncilSection; from: string; to: string; question: string; mode: "council" | "rules";
  facts: Fact[];
  panel: { seat: string; provider: string; model: string; ok: boolean; ms: number; cost_usd: number | null; findings: number; error?: string }[];
  synthesis: { headline: string; summary_md: string; findings: CouncilFinding[]; decisions: string[]; watchouts: string[] } | null;
  verification: { checked: number; rejected: { finding: string; reason: string }[]; by: { provider: string; model: string } | null } | null;
  cost_usd: number | null; ms: number | null; created_at: string;
};

// ───────────── Funnel fill (shared shape: the funnel slice computes it, the brand score and the overview read it) ─────────────
export type SegmentFill = {
  id: string; name: string; funnel_stage: string; platform: string;
  available: Measured;                 // total audience that exists in the segment
  planned_reach: number | null;
  reached: Measured;                   // unique people reached in the period (de-duplicated only as far as the platform reports it)
  fill: number | null;                 // reached ÷ available (0–1+); null when either is unknown
  vs_plan: number | null;              // reached ÷ planned_reach
  frequency: number | null; spend: number; impressions: number; clicks: number; conversions: number;
  cost_per_1000_reached: number | null;
  matched_entities: number;            // campaigns / ad sets that deliver to this segment
  note: string;
};
export type StageFill = {
  stage: string; label: string;
  available: number | null; reached: Measured; fill: number | null;
  engaged: Measured; converted: Measured;      // people who went on to engage / convert from this stage
  spend: number; segments: number;
};
export type FunnelFill = {
  period: Period;
  total: { available: number | null; reached: Measured; fill: number | null; spend: number };
  top_of_funnel: { reach: Measured; impressions: number; frequency: number | null; available: number | null; fill: number | null };
  stages: StageFill[];
  segments: SegmentFill[];
  unplanned: { spend: number; impressions: number; entities: number };   // delivery that matches no planned segment
  gaps: string[];                      // what could not be measured, and why
};

/** What every module hands the insight council: the facts it may cite and what the numbers alone say. */
export type FactPack = { facts: Fact[]; rules: { headline: string; findings: Omit<CouncilFinding, "agree" | "of">[] }; allow?: string[]; gaps: string[] };
