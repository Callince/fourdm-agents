/** Small helpers shared by the Brand and Competitors agents (S1). No I/O here. */

export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : typeof v === "number" && isFinite(v) ? String(v) : "");
export const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
export const strs = (v: unknown, maxItems = 12, maxLen = 400): string[] =>
  Array.isArray(v) ? v.map((x) => str(isRec(x) ? (x.text ?? x.name ?? x.title ?? "") : x, maxLen)).filter(Boolean).slice(0, maxItems) : [];

const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
/** Money for documents. INR uses lakh / crore above 1 lakh. null → "—". */
export function cash(v: unknown, currency = "INR", short = true): string {
  const n = num(v);
  if (n == null) return "—";
  const s = SYM[currency] ?? `${currency} `;
  const a = Math.abs(n);
  if (short && currency === "INR") {
    if (a >= 1e7) return `${s}${(n / 1e7).toFixed(a >= 1e8 ? 1 : 2)} Cr`;
    if (a >= 1e5) return `${s}${(n / 1e5).toFixed(a >= 1e6 ? 1 : 2)} L`;
  } else if (short && a >= 1e6) return `${s}${(n / 1e6).toFixed(2)}M`;
  return `${s}${n.toLocaleString(currency === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: a < 20 ? 2 : 0 })}`;
}
/** A low–high range; never a single figure. */
export const range = (lo: unknown, hi: unknown, currency = "INR") => (num(lo) == null || num(hi) == null ? "—" : `${cash(lo, currency)} – ${cash(hi, currency)}`);
export const int = (v: unknown) => (num(v) == null ? "—" : Math.round(num(v)!).toLocaleString("en-IN"));
export const pc = (v: unknown, d = 0) => (num(v) == null ? "—" : `${(num(v)! * 100).toFixed(d)}%`);

const cell = (v: unknown) => String(v ?? "—").replace(/\|/g, "\\|").replace(/\n+/g, " ").trim() || "—";
export function mdTable(head: string[], rows: unknown[][]): string {
  if (!rows.length) return "";
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}
export const bullets = (items: string[]) => items.filter(Boolean).map((i) => `- ${i}`).join("\n");
export const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Number grounding. A model may only repeat figures it was given. Every number of 2+ digits in `text`
 * must exist in `facts` (the exact payload sent to the model); otherwise the sentence is not trusted.
 */
export function numbersIn(s: string): string[] {
  return (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((x) => x.replace(/,/g, "").replace(/\.0+$/, "")).filter((x) => x.replace(/\D/g, "").length >= 2);
}
export function factSet(payload: unknown): Set<string> {
  const set = new Set<string>();
  const add = (n: number) => {
    if (!isFinite(n)) return;
    for (const v of [n, Math.round(n), Math.round(n * 10) / 10, Math.round(n * 100) / 100, n * 100, Math.round(n * 100), Math.round(n * 1000) / 10, n / 1e5, n / 1e7, n / 1e3, n / 1e6])
      for (const d of [0, 1, 2]) set.add(String(Number(v.toFixed(d))));
  };
  const walk = (v: unknown) => {
    if (typeof v === "number") add(v);
    else if (typeof v === "string") for (const m of numbersIn(v)) { set.add(m); add(Number(m)); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isRec(v)) Object.values(v).forEach(walk);
  };
  walk(payload);
  return set;
}
export function isGrounded(text: string, facts: Set<string>): boolean {
  return numbersIn(text).every((n) => facts.has(n) || facts.has(String(Number(n))));
}
/** Keep only the model-written lines whose figures all exist in the facts. Returns [kept, droppedCount]. */
export function keepGrounded(items: string[], facts: Set<string>): [string[], number] {
  const kept = items.filter((i) => isGrounded(i, facts));
  return [kept, items.length - kept.length];
}

export const STRATEGIST_RULES = [
  "Rules you must follow:",
  "- Use only the facts supplied below. Do not add figures, prices, dates, market sizes or percentages that are not in them.",
  "- If something is not in the facts, write \"not available\" rather than guessing.",
  "- Quote numbers exactly as given. Never round an estimate into a single confident figure: estimated ranges stay ranges.",
  "- British/Indian English. Short, specific sentences. No filler, no hype, no generic marketing advice.",
].join("\n");
