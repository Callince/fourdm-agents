import type { ChartSpec } from "@/components/ui/charts";
import type { AssessmentParams, AssessmentResult, Confidence, Fact, FactSource, Kpi } from "./types";
import { nice } from "./stats";

/** Format a fact value exactly the way narratives quote it (the verifier accepts this form). */
export function showValue(value: number | string, unit?: string) {
  if (typeof value === "string") return value;
  const n = value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (unit === "%") return `${n}%`;
  if (unit === "pts") return `${value > 0 ? "+" : ""}${n} pts`;
  if (unit === "₹") return `₹${n}`;
  if (unit === "x") return `${n}×`;
  if (unit === "s") return `${n}s`;
  if (unit) return `${n} ${unit}`;
  return n;
}

export type FactRef = { id: string; ref: string; txt: string; value: number | string };

/** Accumulates one assessment's facts, charts, KPIs and code-written highlights. */
export class Builder {
  facts: Fact[] = [];
  charts: ChartSpec[] = [];
  kpis: Kpi[] = [];
  caveats: string[] = [];
  highlights: string[] = [];
  next: string[] = [];
  state: Record<string, unknown> = {};

  constructor(start = 1) {
    this.n = start;
  }
  private n: number;

  /** Register a fact. Numbers are rounded here so the stored value is the quoted value. */
  f(label: string, value: number | string | null | undefined, unit: string | undefined, source: FactSource): FactRef {
    const v = typeof value === "number" ? nice(value) : value ?? "n/a";
    const id = `F${this.n++}`;
    this.facts.push({ id, label, value: v, ...(unit ? { unit } : {}), source });
    return { id, ref: `[${id}]`, txt: showValue(v, unit), value: v };
  }
  /** "7.6% [F3]" */
  c(r: FactRef) {
    return `${r.txt} ${r.ref}`;
  }
  kpi(label: string, r: FactRef, delta?: number | null, deltaUnit?: "%" | "pts") {
    const fact = this.facts.find((x) => x.id === r.id)!;
    this.kpis.push({ label, value: fact.value, unit: fact.unit, factId: r.id, ...(delta != null && isFinite(delta) ? { delta: nice(delta), deltaUnit } : {}) });
  }
  chart(spec: ChartSpec) {
    this.charts.push(spec);
  }
  say(s: string) {
    this.highlights.push(s);
  }
  build(confidence: Confidence): AssessmentResult {
    return { facts: this.facts, charts: this.charts, kpis: this.kpis, caveats: this.caveats, confidence, highlights: this.highlights, next: this.next, state: this.state };
  }
}

/** Confidence purely from sample size (the floor every assessment starts from). */
export function confFromN(n: number, medium = 300, high = 2000): Confidence {
  return n >= high ? "high" : n >= medium ? "medium" : "low";
}
export function minConf(...cs: Confidence[]): Confidence {
  const order: Confidence[] = ["low", "medium", "high"];
  return order[Math.min(...cs.map((c) => order.indexOf(c)))];
}

export const days = (a: string, b: string) => Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 864e5));
export const hasCompare = (p: AssessmentParams) => !!(p.compareFrom && p.compareTo);
export const dayLabel = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Relative change (in %) — null when the base is zero. */
export const relDelta = (cur: number, prev: number | null | undefined) => (prev ? ((cur - prev) / Math.abs(prev)) * 100 : null);

export const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
