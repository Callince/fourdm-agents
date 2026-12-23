import type { Campaign } from "../campaigns";
import { monthsOf, windowDays } from "@/lib/audit";

export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asStr = (v: unknown, max = 600): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
export const asNum = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() && isFinite(Number(v.replace(/[,₹$\s]/g, ""))) ? Number(v.replace(/[,₹$\s]/g, "")) : null);
export const strList = (v: unknown, max = 12, each = 400): string[] => asArr(v).map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? asStr((x as Record<string, unknown>).text ?? (x as Record<string, unknown>).title ?? (x as Record<string, unknown>).name ?? JSON.stringify(x), each) : "")).map((s) => s.trim().slice(0, each)).filter(Boolean).slice(0, max);
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** JSON for a prompt, hard-capped: arrays are cut to `rows` items and the string to `chars`. */
export function clip(v: unknown, chars = 12000, rows = 40): string {
  const cut = (x: unknown, depth: number): unknown => {
    if (Array.isArray(x)) return x.slice(0, rows).map((y) => cut(y, depth + 1));
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, cut(y, depth + 1)]));
    if (typeof x === "string") return x.length > 700 ? x.slice(0, 700) + "…" : x;
    if (typeof x === "number") return Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 1000) / 1000;
    return x;
  };
  const s = JSON.stringify(cut(v, 0));
  return s.length > chars ? s.slice(0, chars) + "…(truncated)" : s;
}

export function periodFacts(c: Campaign) {
  const days = windowDays(c);
  return { start: c.start_date, end: c.end_date, days, weeks: days ? Math.round((days / 7) * 10) / 10 : null, months: monthsOf(c.start_date, c.end_date) };
}

export function briefBlock(c: Campaign) {
  return {
    brand: c.brand, category: c.category, brand_url: c.brand_url, landing_pages: c.landing_urls, geography: c.geography, languages: c.languages,
    audit_window: periodFacts(c), objective_type: c.objective_type, objective_as_written: c.objective, kpis_promised_to_the_client: c.kpis_promised, audit_question: c.audit_question,
    planned_spend: c.budget, business_value: c.business_value, competitors: c.competitors.map((x) => x.name), brand_terms: c.brand_terms,
    platforms_in_scope: c.platforms, next_campaign: c.next_campaign, naming_convention_hint: c.naming_hint, depth: c.depth,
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

export const STYLE =
  "Write as a senior performance-marketing auditor briefing a client team. You never do arithmetic and never write a figure from memory: every number you use must be one of the supplied cells, written as its token {{cell_id}} exactly as given — the app prints the value. " +
  "Where something is not in the input write 'not available'. Modelled figures are ranges and must be called modelled. " +
  "Be specific to this brand, category, geography and window; no generic advice, no filler, no exclamation marks. Say what the data cannot tell us. The app only recommends: every action is for a person to carry out in the ad account. Indian English.";
