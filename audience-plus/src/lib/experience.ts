/**
 * Experience analytics (Audience+ v2 behaviour layer) — shared, client-safe definitions.
 * Server code: src/server/behaviour/**. Method and thresholds: "Audience+ v2 — Behaviour Intelligence
 * Method & Science Spec". Every threshold here is a starting value to calibrate in the pilot.
 */

export type Channel = "paid" | "seo" | "direct" | "other";
export const STUDY_CHANNELS = ["seo", "paid", "direct"] as const;
export type StudyChannel = (typeof STUDY_CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { paid: "Paid", seo: "SEO (organic search)", direct: "Direct", other: "Other" };

export type Breakpoint = "mobile" | "tablet" | "desktop";
export const breakpointOf = (vw: number): Breakpoint => (vw < 768 ? "mobile" : vw < 1024 ? "tablet" : "desktop");

export type PathRule = { pattern: string; template: string };

export type ExperienceSettings = {
  /** share of experience-consented sessions that get a recording (0 = never; spec: 0.10–0.30) */
  replaySample: number;
  /** anonymous aggregate heatmaps without consent — off by default; needs the brand's legal sign-off */
  anonTier: boolean;
  anonTierAcknowledgedBy: string | null;
  /** section ids (data-ap-section) that count as key for reach / EQI; empty = every tagged section */
  keySections: string[];
  /** glob → template, e.g. "/blog/*" → "/blog/[post]"; applied before automatic id templating */
  pathRules: PathRule[];
  /** minimum relative change worth reporting between cohorts (spec default 10%) */
  minEffect: number;
  /** days a recording is kept (spec: 30) */
  replayDays: number;
  /**
   * A path on the brand's own site that rewrites to this app, e.g. "/ap". When set, the snippet is
   * served same-origin, which is the only arrangement that keeps the identity cookie outside
   * Safari's 7-day cap on storage written through a CNAME to a third-party IP. null = use the CNAME
   * (or this app's origin) as before.
   */
  sameOriginPath: string | null;
};

export const EXPERIENCE_DEFAULTS: ExperienceSettings = {
  replaySample: 0.2,
  anonTier: false,
  anonTierAcknowledgedBy: null,
  keySections: [],
  pathRules: [],
  minEffect: 0.1,
  replayDays: 30,
  sameOriginPath: null,
};

export function parseExperienceSettings(raw: unknown): ExperienceSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/i.test(x)).slice(0, max) : []);
  const rules = Array.isArray(o.pathRules)
    ? (o.pathRules as unknown[])
        .filter((r): r is PathRule => !!r && typeof (r as PathRule).pattern === "string" && typeof (r as PathRule).template === "string")
        .filter((r) => /^\/[^?#\s]{0,200}$/.test(r.pattern) && /^\/[^?#\s]{0,200}$/.test(r.template))
        .slice(0, 50)
    : [];
  return {
    replaySample: num(o.replaySample, 0, 0.3, EXPERIENCE_DEFAULTS.replaySample),
    anonTier: o.anonTier === true,
    anonTierAcknowledgedBy: typeof o.anonTierAcknowledgedBy === "string" ? o.anonTierAcknowledgedBy.slice(0, 200) : null,
    keySections: strs(o.keySections, 50),
    pathRules: rules,
    minEffect: num(o.minEffect, 0.01, 1, EXPERIENCE_DEFAULTS.minEffect),
    replayDays: Math.round(num(o.replayDays, 1, 30, EXPERIENCE_DEFAULTS.replayDays)),
    sameOriginPath:
      typeof o.sameOriginPath === "string" && /^\/[a-z0-9][a-z0-9/_-]{0,38}$/i.test(o.sameOriginPath.trim())
        ? o.sameOriginPath.trim()
        : null,
  };
}

// ───────────── science constants (spec §5) ─────────────

export const FRICTION_KINDS = ["rage", "err", "dead", "uturn", "fab"] as const;
export type FrictionKind = (typeof FRICTION_KINDS)[number];
export const FRICTION_LABEL: Record<FrictionKind, string> = {
  rage: "Rage clicks",
  err: "Error clicks",
  dead: "Dead clicks",
  uturn: "U-turns",
  fab: "Form abandon",
};
/** Expert starting weights; refit from the tenant's own conversions once it has 300 in the window. */
export const DEFAULT_FRICTION_WEIGHTS: Record<FrictionKind, number> = { rage: 0.25, err: 0.25, dead: 0.2, uturn: 0.15, fab: 0.15 };
export const REFIT_MIN_CONVERSIONS = 300;

// ── phase 4 gates (spec §5.4, §5.5). Starting values, to calibrate in the pilot. ──
/** Propensity is fit at each prefix length so Audience+ can act early in a session. */
export const PROPENSITY_KS = [10, 20, 40] as const;
export type PropensityK = (typeof PROPENSITY_KS)[number];
/** A model ships only above this AUC on a time-split holdout, and only if it beats the base rate. */
export const PROPENSITY_MIN_AUC = 0.7;
/** Same threshold the friction refit uses: below this there is nothing to learn from. */
export const PROPENSITY_MIN_CONVERSIONS = REFIT_MIN_CONVERSIONS;
/** Share of sessions held back, by time not at random — the holdout is always the recent end. */
export const PROPENSITY_HOLDOUT = 0.3;
/** Adjusted Rand Index against last week's clustering; below this the archetypes are held back. */
export const ARCHETYPE_MIN_ARI = 0.6;
/** DBSCAN's minPts. */
export const ARCHETYPE_MIN_PTS = 15;

/** n = z² p(1−p) / e² at 95% confidence, p = 0.5, e = 0.05 → 384.2, rounded up. */
export const MIN_CELL_SESSIONS = 385;
export const MIN_HEATMAP_CLICKS = 1000;
export const MIN_PATTERN_SESSIONS = 30;
/** Clustering needs a reportable cell before it runs, and a cluster needs enough support to name. */
export const ARCHETYPE_MIN_SESSIONS = MIN_CELL_SESSIONS;
export const ARCHETYPE_MIN_CLUSTER = MIN_PATTERN_SESSIONS;
export const READ_WPM = 200;
export const ENGAGED_EQI = 60;

export type AttentionZone = "seen_read" | "seen_skipped" | "missed_read" | "missed";
export const ZONE_LABEL: Record<AttentionZone, string> = {
  seen_read: "Seen and read",
  seen_skipped: "Seen and skipped",
  missed_read: "Missed, read when reached",
  missed: "Missed",
};
/** Reach ≥ 50% counts as seen; read depth ≥ 0.6 counts as read. Starting values. */
export const ZONE_REACH = 0.5;
export const ZONE_READ = 0.6;
export function zoneOf(reach: number, read: number): AttentionZone {
  const seen = reach >= ZONE_REACH, readOk = read >= ZONE_READ;
  return seen ? (readOk ? "seen_read" : "seen_skipped") : readOk ? "missed_read" : "missed";
}
