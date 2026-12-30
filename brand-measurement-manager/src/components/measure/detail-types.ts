// What a headline card shows when it is opened (client + server safe: types and keys only).
import type { Period } from "@/lib/measure";
import type { NumUnit } from "@/lib/utils";

export type DetailUnit = NumUnit | "secs";
/** One line of a breakdown. `now: null` = not measured for this row, never zero. `text` replaces the figure for a row that is not a number. */
export type DetailRow = { label: string; sub?: string; now: number | null; before?: number | null; text?: string };
export type DetailTable = { title: string; note?: string; unit: DetailUnit; good: "up" | "down" | "none"; rows: DetailRow[]; more?: number };
export type DetailPoint = { date: string; now: number | null; prev?: number | null };
export type CardDetail = {
  key: string; how: string; currency: string; href: string; period: Period; compare: Period | null;
  series: { title: string; unit: DetailUnit; points: DetailPoint[] } | null;
  tables: DetailTable[]; gaps: string[];
};

/** Every card that opens, as "<module>.<figure>": the only values the API accepts. The Overview's tiles use the same keys. */
export const DETAIL_KEYS = {
  perf: ["spend", "impressions", "clicks", "ctr", "conversions", "cpa", "roas", "reach"],
  funnel: ["reach", "available", "fill", "frequency", "cpr", "unplanned"],
  narratives: ["in_play", "working", "best_lift", "fatiguing"],
  site: ["sessions", "users", "engaged", "key", "returning", "pps", "engagement_time"],
  segments: ["segments", "high_intent_share", "cold_share", "key_event_rate", "best_segment_rate", "stability"],
  brand: ["brand_connect", "reach", "recall", "engagement", "loyalty", "intent", "advocacy"],
  seo: ["nb_clicks", "impr", "page1", "org_key", "media", "ref_domains"],
} as const;
export type DetailGroup = keyof typeof DETAIL_KEYS;
export function detailKey(k: string | null): { group: DetailGroup; name: string } | null {
  const [group, name, extra] = (k ?? "").split(".");
  if (extra !== undefined || !Object.prototype.hasOwnProperty.call(DETAIL_KEYS, group)) return null;
  return (DETAIL_KEYS[group as DetailGroup] as readonly string[]).includes(name) ? { group: group as DetailGroup, name } : null;
}
