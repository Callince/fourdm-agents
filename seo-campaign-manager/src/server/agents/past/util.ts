import type { AgentCtx } from "../types";

/** Small readers / formatters shared by the four first-party agents (brand, past, objective, sales). */
export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
export const strs = (v: unknown, max = 12, each = 700): string[] =>
  (Array.isArray(v) ? v : []).map((x) => (typeof x === "string" ? x.trim().slice(0, each) : "")).filter(Boolean).slice(0, max);

const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
export const int = (v: unknown): string => (num(v) == null ? "—" : nf.format(Math.round(num(v)!)));
export const dec = (v: unknown, d = 1): string => (num(v) == null ? "—" : num(v)!.toFixed(d));
export const pc = (v: unknown, d = 1): string => (num(v) == null ? "—" : `${(num(v)! * 100).toFixed(d)}%`);
export const spc = (v: unknown, d = 0): string => (num(v) == null ? "—" : `${num(v)! > 0 ? "+" : ""}${(num(v)! * 100).toFixed(d)}%`);
export const secs = (v: unknown): string => (num(v) == null ? "—" : `${Math.round(num(v)!)}s`);
/** Words in a markdown document: tokens that carry a letter or digit (table rules and pipes are not words). */
export const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

// ───────────── grounding guard for model prose ─────────────
const UNIT: Record<string, number> = { crore: 1e7, crores: 1e7, cr: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, k: 1e3, mn: 1e6, million: 1e6 };
const NUM_RE = /(₹|rs\.?\s?|inr\s?|\$|£|€)?\s?(\d[\d,]*(?:\.\d+)?)\s?(crores?|cr|lakhs?|lacs?|million|mn|k)?(?![a-z])\s?(%|x\b)?/gi;
type Tok = { value: number; decimals: number; money: boolean; pct: boolean; scaled: boolean; mult: number };
function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(NUM_RE)) {
    const raw = m[2].replace(/,/g, "");
    const v = parseFloat(raw);
    if (!Number.isFinite(v)) continue;
    const unit = (m[3] ?? "").toLowerCase();
    out.push({ value: v * (UNIT[unit] ?? 1), decimals: (raw.split(".")[1] ?? "").length, money: !!m[1], pct: m[4] === "%", scaled: !!unit, mult: UNIT[unit] ?? 1 });
  }
  return out;
}
/**
 * Honesty guard: prose written by the model may only quote figures that appear in the tables it was given (allowing
 * for rounding). Small bare integers (counts, "top 3", months) and years are exempt.
 */
export function grounded(text: string, facts: number[]): boolean {
  for (const t of tokens(text)) {
    if (!t.money && !t.pct && !t.scaled && Number.isInteger(t.value) && (t.value <= 100 || (t.value >= 1990 && t.value <= 2100))) continue;
    const tol = (p: number) => Math.max(Math.abs(p) * 0.015, 0.5 * Math.pow(10, -t.decimals) * t.mult) + 1e-9;
    if (!facts.some((p) => Math.abs(p - t.value) <= tol(p))) return false;
  }
  return true;
}
export const factsOf = (prompt: string): number[] => tokens(prompt).map((t) => t.value);
export function keepGrounded(ctx: Pick<AgentCtx, "log">, items: string[], facts: number[], what: string): string[] {
  const ok = items.filter((s) => grounded(s, facts));
  if (ok.length < items.length) ctx.log(`Dropped ${items.length - ok.length} model ${what} that quoted figures not in the computed data.`);
  return ok;
}
export function groundedText(ctx: Pick<AgentCtx, "log">, text: string, facts: number[], what: string): string {
  if (!text) return "";
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z₹"'“(])/);
  const ok = parts.filter((s) => grounded(s, facts));
  if (ok.length < parts.length) ctx.log(`Dropped ${parts.length - ok.length} model sentence(s) in ${what} that quoted figures not in the computed data.`);
  return ok.join(" ");
}

export const RULES =
  "Rules: use ONLY the figures in the tables supplied and quote them exactly as printed; do not compute new figures (no sums, differences, ratios or percentages of your own). " +
  "If something is not in the data write 'not available'. Name pages, queries and clusters exactly as they appear. No preamble, no filler, no emojis. Reply with one JSON object and nothing else.";
