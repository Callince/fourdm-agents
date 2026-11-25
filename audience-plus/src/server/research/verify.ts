import type { Fact } from "@/server/assessments/types";

/**
 * Checks every number in a narrative against the facts table. The model is told never to
 * compute; anything it writes that isn't a fact (within rounding / % formatting tolerance)
 * is flagged as unverified and shown to the user.
 */

export type Citation =
  | { type: "fact"; id: string; label: string; value: number | string; unit?: string; source: string; count: number }
  | { type: "unverified"; text: string; snippet: string }
  | { type: "unknown_ref"; id: string };

const NUM = /(?<![\w.])([-+−]?)(₹\s?)?(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?\s?(%|pts?\b|points?\b|×|x\b|k\b|K\b|lakh\b|L\b|cr\b|crore\b|M\b)?/g;
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december";

function numbersIn(s: string): number[] {
  const out: number[] = [];
  for (const m of s.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const v = Number(m[0].replace(/,/g, ""));
    if (isFinite(v)) out.push(v);
  }
  return out;
}

export function verifyNarrative(text: string, facts: Fact[], extraAllowed: string[] = []) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const counts = new Map<string, number>();
  const unknown = new Set<string>();
  for (const m of text.matchAll(/\[((?:F\d+\s*,?\s*)+)\]/g)) {
    for (const id of m[1].split(/[\s,]+/).filter(Boolean)) {
      if (byId.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
      else unknown.add(id);
    }
  }

  // Allowed values: numeric facts (value and |value|), numbers inside string facts and fact labels.
  const allowed: number[] = [];
  for (const f of facts) {
    if (typeof f.value === "number") allowed.push(Math.abs(f.value));
    else allowed.push(...numbersIn(f.value));
    allowed.push(...numbersIn(f.label));
  }
  for (const s of extraAllowed) allowed.push(...numbersIn(s));

  // Strip what isn't a claim: fact refs, dates, times, "95% CI", headings' list markers.
  const cleaned = text
    .replace(/\[(?:F\d+\s*,?\s*)+\]/g, " ")
    .replace(new RegExp(`\\b\\d{1,2}\\s+(?:${MONTHS})\\b`, "gi"), " ")
    .replace(new RegExp(`\\b(?:${MONTHS})\\s+\\d{1,2}\\b`, "gi"), " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ")
    .replace(/\b95\s?%\s?(?:CI|confidence|credible|interval)/gi, " ")
    .replace(/^\s*\d+[.)]\s/gm, " ");

  const unverified: { text: string; snippet: string }[] = [];
  let checked = 0;
  for (const m of cleaned.matchAll(NUM)) {
    const [raw, , , intPart, dec = "", unitRaw = ""] = m;
    const unit = unitRaw.toLowerCase();
    let v = Number(intPart.replace(/,/g, "") + dec);
    if (!isFinite(v)) continue;
    const decimals = dec ? dec.length - 1 : 0;
    // Plain small integers ("two regions", "top 3") and years are prose, not claims.
    if (!unit && !dec && v <= 10) continue;
    if (!unit && !dec && v >= 1990 && v <= 2100) continue;
    if (unit === "k") v *= 1e3;
    else if (unit === "lakh" || unit === "l") v *= 1e5;
    else if (unit === "cr" || unit === "crore") v *= 1e7;
    else if (unit === "m") v *= 1e6;
    checked++;
    const scale = unit === "k" ? 1e3 : unit === "lakh" || unit === "l" ? 1e5 : unit === "cr" || unit === "crore" ? 1e7 : unit === "m" ? 1e6 : 1;
    const tol = Math.max(0.5 * 10 ** -decimals * scale, 0);
    const ok = allowed.some((a) => Math.abs(a - v) <= tol + 1e-9 || Math.abs(a - v) <= Math.abs(a) * 0.005 || (unit === "%" && Math.abs(a * 100 - v) <= tol));
    if (!ok) {
      const idx = m.index ?? 0;
      const snippet = cleaned.slice(Math.max(0, idx - 60), idx + raw.length + 40).replace(/\s+/g, " ").trim();
      unverified.push({ text: raw.trim(), snippet });
    }
  }

  const citations: Citation[] = [
    ...[...counts.entries()].map(([id, count]) => {
      const f = byId.get(id)!;
      return { type: "fact" as const, id, label: f.label, value: f.value, unit: f.unit, source: f.source, count };
    }),
    ...unverified.map((u) => ({ type: "unverified" as const, ...u })),
    ...[...unknown].map((id) => ({ type: "unknown_ref" as const, id })),
  ];
  return { citations, checked, unverified: unverified.length, cited: counts.size, unknownRefs: [...unknown] };
}
