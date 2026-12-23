import type { Campaign } from "../campaigns";
import { strategyMonths } from "@/lib/strategy";

export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asStr = (v: unknown, max = 600): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
export const asNum = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() && isFinite(Number(v.replace(/[,₹$\s]/g, ""))) ? Number(v.replace(/[,₹$\s]/g, "")) : null);
export const strList = (v: unknown, max = 12, each = 400): string[] => asArr(v).map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? asStr((x as Record<string, unknown>).text ?? (x as Record<string, unknown>).title ?? (x as Record<string, unknown>).name ?? JSON.stringify(x), each) : "")).map((s) => s.trim().slice(0, each)).filter(Boolean).slice(0, max);
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * JSON for a prompt, fitted to a size without ever cutting a structure in half. The value is serialised at full
 * detail first; if that is over `chars`, lists are shortened and long strings trimmed step by step — the least
 * important detail goes first — until it fits. Only if the smallest form is still too large is the text cut, and
 * then at the last complete item.
 */
export function clip(v: unknown, chars = 12000, rows = 40): string {
  const steps: [number, number][] = [[rows, 4000], [rows, 2000], [Math.ceil(rows * 0.7), 1200], [Math.ceil(rows * 0.5), 700], [Math.ceil(rows * 0.3), 400], [6, 240], [4, 160]];
  let s = "";
  for (const [r, str] of steps) {
    const cut = (x: unknown): unknown => {
      if (Array.isArray(x)) return x.slice(0, r).map(cut);
      if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined && y !== null && y !== "").map(([k, y]) => [k, cut(y)]));
      if (typeof x === "string") return x.length > str ? x.slice(0, str) + "…" : x;
      if (typeof x === "number") return Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10000) / 10000;
      return x;
    };
    s = JSON.stringify(cut(v));
    if (s.length <= chars) return s;
  }
  const at = Math.max(s.lastIndexOf("},", chars), s.lastIndexOf('",', chars));
  return `${s.slice(0, at > chars * 0.6 ? at + 1 : chars)} …(shortened to fit)`;
}

/**
 * Split a long text into parts of at most `max` characters, breaking at headings, then paragraphs, then sentences —
 * never mid-sentence. Used when one input is too large for a single model call.
 */
export function chunkText(text: string, max = 24000): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "";
  const push = (piece: string) => {
    if (cur.length + piece.length > max && cur) { out.push(cur.trim()); cur = ""; }
    if (piece.length > max) {
      for (const sent of piece.split(/(?<=[.!?])\s+/)) {
        if (cur.length + sent.length > max && cur) { out.push(cur.trim()); cur = ""; }
        cur += (sent.length > max ? sent.slice(0, max) : sent) + " ";
      }
    } else cur += piece;
  };
  for (const block of text.split(/\n(?=#{1,3} )/)) for (const para of block.split(/(?<=\n\n)/)) push(para);
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Shorten a long markdown document to `max` characters keeping whole sections: every heading stays, long bodies are trimmed. */
export function fitMarkdown(md: string, max: number): string {
  if (md.length <= max) return md;
  const secs = md.split(/\n(?=## )/);
  const per = Math.max(400, Math.floor(max / Math.max(1, secs.length)));
  return secs.map((sec) => {
    if (sec.length <= per) return sec;
    const cutAt = sec.lastIndexOf("\n", per);
    return `${sec.slice(0, cutAt > per * 0.5 ? cutAt : per)}\n…(section shortened)`;
  }).join("\n");
}

export function periodFacts(c: Campaign) {
  const days = c.start_date && c.end_date ? Math.round((+new Date(c.end_date) - +new Date(c.start_date)) / 864e5) + 1 : null;
  return { start: c.start_date, end: c.end_date, months: strategyMonths(c).length || null, days };
}

/** The brief as every agent states it to a model. */
export function briefBlock(c: Campaign) {
  return {
    client: c.brand, kind: c.is_group ? `group of ${c.brands.length} brands — each is analysed as its own brand, then consolidated at group level` : "single brand",
    brands: c.brands.map((b) => ({ name: b.name, website: b.url || "not given", category: b.category || c.category, products: b.products || undefined, notes: b.notes || undefined })),
    category: c.category, geography: c.geography, languages: c.languages || undefined, period: periodFacts(c),
    objective_as_written: c.objective || "not stated", audience_as_described: c.audience || "not stated", positioning_today_as_described: c.positioning || "not stated",
    challenges_as_described: c.challenges || "not stated", budget_as_written: c.budget_text || "not stated",
    competitors: c.competitors.map((x) => ({ name: x.name, tier: x.tier, basis: x.basis, for_brand: x.for_brand || undefined })),
  };
}

/** Next id in an agent's action / evidence list: idGen("T") → "T-001", "T-002", … */
export function idGen(prefix: string) {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(3, "0")}`;
}

export const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };
export function money(n: number | null | undefined, cur = "INR") {
  if (n == null || !isFinite(n)) return "—";
  return `${SYM[cur] ?? cur + " "}${new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 }).format(n)}`;
}
export function mdTable(headers: string[], rows: (string | number | null | undefined)[][]) {
  if (!rows.length) return "";
  const cell = (v: string | number | null | undefined) => (v == null || v === "" ? "—" : String(v).replace(/\|/g, "/").replace(/\n/g, " "));
  return `| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n${rows.map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n")}\n`;
}
export const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

/** House rules prepended to every system prompt. */
export const STYLE =
  "Use ONLY the figures and facts supplied in the input — never invent a number, a follower count, an engagement rate, a market size, a growth rate, a date, an award, a quote or a competitor claim. " +
  "Where something is needed and is not in the input, write [data needed — <the source that would supply it>]. Quote supplied numbers exactly and say what they are (crawl, platform data read through Apify, search-demand estimate, news count, or the brand's own first-party data — GA4, Search Console, ad accounts). " +
  "Where first-party data is supplied, ground the diagnosis and the targets in it: it is what the brand's audience and media actually did, measured, not estimated. " +
  "Third-party search volumes and trend projections are estimates — call them estimates. Be specific to these brands, this category, this geography and this period; no generic marketing advice, no filler. " +
  "Write like an experienced human strategist speaking to a client: plain, direct sentences, varied rhythm, concrete nouns and verbs. Do not use the words or phrases: delve, leverage, landscape, tapestry, elevate, unlock, seamless, robust, game-changer, in today's world, it's not just X it's Y. No em-dash pairs, no rule-of-three lists for effect. British/Indian English.";
