/**
 * The number guard (slice E). Every stage runs a model's reply through it before the text is kept.
 *
 *   guardText(text, cells) → { ok, text, problems[] }
 *
 * 1. `{{cell_id}}` tokens are swapped for the registered display string; an unknown token is a problem.
 * 2. Every figure that is left in the text — a number, a currency amount, a percentage, a multiple — must be the
 *    display string of a registered cell. A figure that is not is a problem ("bare figure"): the caller rejects the
 *    field and uses its templated text instead.
 *
 * What is NOT a figure (and so is allowed without a cell):
 *   dates and years (2026-05-01, 12 May 2026, May 2026, 2026), ordinals (1st, 14th), list numbering at the start of a
 *   line (1. / 2) ), anything glued to letters — stage codes, platform and campaign identifiers (S5, GA4, LAL-1pc,
 *   RTG-30d, IN-5Cities) — and whole-number counts of 12 or less written in prose with no unit ("3 campaigns").
 *
 * Pure: no database, no server-only import, so every slice and every test can call it. `python/bmm/qa` holds the same
 * rules for the export gate; change both together.
 */
export type GuardCells = Map<string, { display: string }>;
export type GuardProblem = { kind: "unknown_token" | "bare_figure"; figure: string; sentence: string };
export type GuardResult = { ok: boolean; text: string; problems: GuardProblem[]; /** ids of the cells whose tokens were filled */ used: string[] };
export type GuardOpts = {
  /** Literal strings that may contain digits and are not figures: campaign, ad-set and competitor names, URLs. */
  allow?: string[];
  /** Skip markdown table rows (lines that start with "|") — for tables the code built from computed values. */
  skipTables?: boolean;
};

const MASK = "\u0001";
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATE_RES = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{4}-\d{2}\b(?!-)/g,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?(?:\\s*[–-]\\s*\\d{1,2}(?:st|nd|rd|th)?)?\\s+${MONTH}\\b\\.?(?:,?\\s+\\d{4})?`, "gi"),
  new RegExp(`\\b${MONTH}\\b\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,\\s*\\d{4}|\\s+\\d{4})?(?![\\d,.%])`, "gi"),
  new RegExp(`\\b${MONTH}\\b\\.?,?\\s+\\d{4}\\b`, "gi"),
  /\bFY\s?\d{2,4}(?:[-–]\d{2,4})?\b/gi,
];
const CUR = "(?:₹|\\$|€|£|Rs\\.?|INR|USD|EUR|GBP|AED)";
const UNIT = "(?:%|x|k|K|L|Cr|M|bn|lakhs?|crores?|pts?|points?|pp|days?)";
/** currency? sign? number unit? — the number must not be glued to a word on its left. */
const FIG = new RegExp(`(?<![\\w.${MASK}])(${CUR}\\s?)?([+\\-−])?(\\d+(?:,\\d+)*(?:\\.\\d+)?)(\\s?${UNIT}(?![A-Za-z]))?`, "g");

const norm = (s: string) => s.replace(/\s+/g, "").replace(/−/g, "-").replace(/^(Rs\.?|INR)/i, "₹").replace(/^USD/i, "$").replace(/^EUR/i, "€").replace(/^GBP/i, "£").toLowerCase();
const isSimple = (d: string) => new RegExp(`^${CUR}?\\s?[+\\-−]?\\d+(?:,\\d+)*(?:\\.\\d+)?\\s?${UNIT}?$`).test(d.trim());

type Index = { simple: Set<string>; composite: string[] };
const cache = new WeakMap<GuardCells, { size: number; index: Index }>();
function indexOf(cells: GuardCells): Index {
  const hit = cache.get(cells);
  if (hit && hit.size === cells.size) return hit.index;
  const simple = new Set<string>(), composite = new Set<string>();
  for (const c of cells.values()) {
    const d = (c?.display ?? "").trim();
    if (!d || !/\d/.test(d)) continue;
    if (isSimple(d)) simple.add(norm(d));
    else composite.add(d);
  }
  const index = { simple, composite: [...composite].sort((a, b) => b.length - a.length) };
  cache.set(cells, { size: cells.size, index });
  return index;
}

/** Replace every occurrence of `lit` that stands on its own (not inside a longer number) with mask characters. */
function maskLiteral(s: string, lit: string): string {
  if (!lit || lit.length < 2) return s;
  let from = 0, out = s;
  for (;;) {
    const i = out.indexOf(lit, from);
    if (i < 0) break;
    const before = out[i - 1] ?? " ", after = out[i + lit.length] ?? " ";
    if (!/[\d]/.test(before) && !/\d/.test(after) && !(/[.,]/.test(after) && /\d/.test(out[i + lit.length + 1] ?? ""))) out = out.slice(0, i) + MASK.repeat(lit.length) + out.slice(i + lit.length);
    from = i + lit.length;
  }
  return out;
}

function sentenceAt(text: string, at: number): string {
  let a = at, b = at;
  while (a > 0 && !/[\n]/.test(text[a - 1]) && !(/[.!?]/.test(text[a - 1]) && /\s/.test(text[a] ?? ""))) a--;
  while (b < text.length && text[b] !== "\n" && !(/[.!?]/.test(text[b]) && /\s|$/.test(text[b + 1] ?? ""))) b++;
  return text.slice(a, Math.min(text.length, b + 1)).trim().slice(0, 400);
}

/** The figures in `scan` (already masked) that match no registered display. `shown` is the same-length text reported back. */
function bareFigures(scan: string, shown: string, idx: Index): GuardProblem[] {
  const problems: GuardProblem[] = [];
  let s = scan.replace(/https?:\/\/\S+/g, (m) => MASK.repeat(m.length));
  for (const lit of idx.composite) if (s.includes(lit)) s = maskLiteral(s, lit);
  for (const re of DATE_RES) s = s.replace(re, (m) => MASK.repeat(m.length));
  s = s.replace(/^(\s*(?:[-*>]\s+)?)(\(?\d{1,3}[.)])(?=\s)/gm, (_m, lead: string, num: string) => lead + MASK.repeat(num.length));   // list numbering
  FIG.lastIndex = 0;
  for (let m = FIG.exec(s); m; m = FIG.exec(s)) {
    const [whole, cur, sign, num, unit] = m;
    const end = m.index + whole.length;
    const next = s[end] ?? "";
    if (!unit && /[A-Za-z_]/.test(next)) continue;                                   // 1st, 30d, 5Cities, 2x2 … an identifier or an ordinal
    if (!unit && next === "-" && /[A-Za-z]/.test(s[end + 1] ?? "")) { if (!cur && !sign) continue; }   // 30-day, 7-day (a named window, not a measured figure)
    const dayCount = !!unit && /^days?$/i.test(unit.trim());
    const plain = !cur && !sign && (!unit || dayCount) && /^\d+$/.test(num);
    if (plain && Number(num) <= 12) continue;                                        // a small count in prose ("3 campaigns", "7 days")
    if (dayCount && !(plain && Number(num) <= 12)) { /* a longer span is a figure: fall through to the register check */ }
    if (plain && !unit && num.length === 4 && Number(num) >= 1990 && Number(num) <= 2099) continue;   // a year
    const full = norm(whole);
    const candidates = [full, full.replace(/^\+/, "")];
    if (unit && /^(pts?|points?|pp|days?)$/i.test(unit.trim())) candidates.push(norm(`${cur ?? ""}${sign ?? ""}${num}`), norm(`${cur ?? ""}${num}`));
    if (candidates.some((c) => idx.simple.has(c))) continue;
    problems.push({ kind: "bare_figure", figure: shown.slice(m.index, end).trim(), sentence: sentenceAt(shown, m.index) });
  }
  return problems;
}

export function guardText(text: string, cells: GuardCells, opts: GuardOpts = {}): GuardResult {
  const src = String(text ?? "");
  const idx = indexOf(cells);
  const problems: GuardProblem[] = [];
  const used: string[] = [];
  let filled = "", scan = "", last = 0;
  const re = /\{\{\s*([^{}]+?)\s*\}\}/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const before = src.slice(last, m.index);
    filled += before; scan += before;
    const id = m[1].trim();
    const c = cells.get(id);
    const rep = c ? c.display : "[figure not available]";
    if (c) used.push(id);
    else problems.push({ kind: "unknown_token", figure: `{{${id}}}`, sentence: sentenceAt(src, m.index) });
    filled += rep; scan += MASK.repeat(rep.length);
    last = m.index + m[0].length;
  }
  filled += src.slice(last); scan += src.slice(last);
  for (const a of opts.allow ?? []) if (a && /\d/.test(a) && scan.includes(a)) scan = scan.split(a).join(MASK.repeat(a.length));
  if (opts.skipTables) scan = scan.replace(/^\s*\|.*$/gm, (m) => MASK.repeat(m.length));
  problems.push(...bareFigures(scan, filled, idx));
  return { ok: problems.length === 0, text: filled, problems, used: [...new Set(used)] };
}

/** Check text whose tokens are ALREADY filled (the final narrative of a report): every figure must be a registered display. */
export function checkFilled(text: string, cells: GuardCells, opts: GuardOpts = {}): GuardProblem[] {
  return guardText(text, cells, opts).problems;
}

/** `Map` for guardText from stored cells or any {cell_id|id, display} rows. */
export function cellMap(rows: { cell_id?: string; id?: string; display: string }[]): GuardCells {
  const m: GuardCells = new Map();
  for (const r of rows) { const id = r.cell_id ?? r.id; if (id) m.set(id, { display: r.display }); }
  return m;
}

/** Use a model-written field only when it passes the guard; otherwise the templated text (also token-filled). */
export function guardedOr(candidate: unknown, fallback: string, cells: GuardCells, opts: GuardOpts = {}): { text: string; from: "model" | "template"; problems: GuardProblem[]; used: string[] } {
  if (typeof candidate === "string" && candidate.trim().length > 20) {
    const g = guardText(candidate.trim(), cells, opts);
    if (g.ok) return { text: g.text, from: "model", problems: [], used: g.used };
    const f = guardText(fallback, cells, opts);
    return { text: f.text, from: "template", problems: g.problems, used: f.used };
  }
  const f = guardText(fallback, cells, opts);
  return { text: f.text, from: "template", problems: [], used: f.used };
}
