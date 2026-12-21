// Shapes of the brand connect score (client + server safe: types only). bmm.brandscore returns the core of it.
import type { Basis, Period } from "@/lib/measure";

export type Signal = {
  key: string; label: string; value: number | null; display: string; format: string; basis: Basis; note: string;
  score: number | null; anchor_score: number | null; history_score: number | null; windows: number; blend: string | null;
  anchor: { low: number; high: number; low_display: string; high_display: string };
};
export type Pillar = { key: string; label: string; weight: number; score: number | null; available: boolean; reason: string | null; coverage: number | null; basis: Basis; signals: Signal[] };
export type Side = { from: string; to: string; days: number; score: number | null; low: number | null; high: number | null; coverage: number; band: string | null; pillars: Pillar[] };
export type Moved = { delta: number; steps: { pillar: string; label: string; contribution: number; score_now: number; score_before: number }[]; other: number; other_note: string };
export type FivePoints = { pillar: string; pillar_label: string; signal: string | null; label: string | null; from?: string; to?: string; need: string | null; real: { value: number; display: string } | null; note?: string };
export type HistoryPoint = { from: string; to: string; score: number | null; coverage: number; band: string | null; pillars: Record<string, number | null> };
export type BrandCore = {
  period: Side; compare: Side | null; change: { delta: number; real: boolean | null; note: string } | null; moved: Moved | null;
  weakest: { key: string; label: string; score: number } | null; strongest: { key: string; label: string; score: number } | null;
  five_points: FivePoints[]; anchors: { pillar: string; key: string; label: string; low: number; high: number; low_display: string; high_display: string }[];
  history: HistoryPoint[] | null; data: { from: string | null; to: string | null; days: number };
  formula: string[]; method: string; not: string[]; gaps: string[]; min_windows: number;
};
export type BrandScore = BrandCore & {
  campaign: { id: string; name: string; brand: string; is_demo: boolean }; scope: { period: Period; compare: Period | null };
  sources: { search: string; returning: string; reach: string; intent: string };
};
export type BrandHistory = { grain: "weekly" | "monthly"; window: string; points: HistoryPoint[]; note: string; gaps: string[] };
