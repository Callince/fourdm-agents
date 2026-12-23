import "server-only";
import { tx } from "../db";
import type { AgentCtx } from "../agents/types";

/** Helpers shared by the past / budget / benchmarks agents (slice S2). */

export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const str = (v: unknown, max = 1200): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const strs = (v: unknown, maxItems = 12, maxLen = 600): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, maxLen)).slice(0, maxItems) : [];

const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
/** Money for documents: ₹12.4 lakh / ₹1.25 crore for INR, grouped digits otherwise. null → "—". */
export function cash(v: unknown, currency = "INR"): string {
  const n = num(v);
  if (n == null) return "—";
  const s = SYM[currency] ?? `${currency} `;
  const a = Math.abs(n);
  if (currency === "INR") {
    if (a >= 1e7) return `${s}${(n / 1e7).toFixed(2)} crore`;
    if (a >= 1e5) return `${s}${(n / 1e5).toFixed(2)} lakh`;
    return `${s}${new Intl.NumberFormat("en-IN", { maximumFractionDigits: a >= 100 ? 0 : 2, minimumFractionDigits: a >= 100 ? 0 : 2 }).format(n)}`;
  }
  return `${s}${new Intl.NumberFormat("en", { maximumFractionDigits: a >= 100 ? 0 : 2, minimumFractionDigits: a >= 100 ? 0 : 2 }).format(n)}`;
}
export const int = (v: unknown): string => (num(v) == null ? "—" : new Intl.NumberFormat("en-IN").format(Math.round(num(v)!)));
export const pc = (v: unknown, d = 1): string => (num(v) == null ? "—" : `${(num(v)! * 100).toFixed(d)}%`);
export const x2 = (v: unknown): string => (num(v) == null ? "—" : `${num(v)!.toFixed(2)}x`);

/** GitHub-flavoured markdown table. Cells are escaped; an empty body returns "". */
export function mdTable(head: string[], rows: (string | number | null | undefined)[][]): string {
  if (!rows.length) return "";
  const esc = (c: unknown) => String(c ?? "—").replace(/\|/g, "\\|").replace(/\n/g, " ");
  return [`| ${head.map(esc).join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`)].join("\n");
}
export const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

const COLS = ["platform", "medium", "campaign", "campaign_objective", "adset", "audience", "ad", "narrative", "date", "spend", "impressions", "reach", "clicks", "clicks_all", "leads", "conversions", "revenue", "video_views"] as const;

/**
 * The brand's stored ad history as a columnar payload for pandas. Summed in SQL to one line per
 * platform · medium · campaign · ad set · ad · day (lossless for every calculation the engine does).
 * Demo rows are only ever read for a demo campaign.
 */
export async function readAdRows(tenantId: string, isDemo: boolean): Promise<{ columns: string[]; data: unknown[][]; sources: { source: string; rows: number }[] }> {
  return tx([tenantId], async (q) => {
    const filter = isDemo ? "" : `and source <> 'demo'`;
    const sources = await q.q<{ source: string; rows: number }>(`select source, count(*)::int rows from ad_rows where tenant_id = $1 ${filter} group by 1 order by 2 desc`, [tenantId]);
    const rows = await q.q<Record<(typeof COLS)[number], unknown>>(
      `select platform, medium, campaign, campaign_objective, adset, audience, ad, narrative, to_char(date,'YYYY-MM-DD') date,
              sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(reach)::float8 reach, sum(clicks)::float8 clicks, sum(greatest(clicks_all, clicks))::float8 clicks_all, sum(leads)::float8 leads,
              sum(conversions)::float8 conversions, sum(revenue)::float8 revenue, sum(video_views)::float8 video_views
       from ad_rows where tenant_id = $1 ${filter} and date >= current_date - interval '24 months'
       group by 1,2,3,4,5,6,7,8,9`, [tenantId]);
    return { columns: [...COLS], data: rows.map((r) => COLS.map((c) => r[c])), sources };
  });
}

// ───────────── grounding guard for model prose ─────────────
const UNIT: Record<string, number> = { crore: 1e7, crores: 1e7, cr: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, k: 1e3, m: 1e6, mn: 1e6, million: 1e6 };
const NUM_RE = /(₹|rs\.?\s?|inr\s?|\$|£|€)?\s?(\d[\d,]*(?:\.\d+)?)\s?(crores?|cr|lakhs?|lacs?|million|mn|k|l|m)?(?![a-z])\s?(%|x\b)?/gi;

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
 * Honesty guard: a sentence written by the model may only quote figures that appear in the facts it was given
 * (allowing for rounding). Small bare integers (counts, days, "top 3") and years are exempt. Returns true when every
 * figure in `text` is traceable to `facts`.
 */
export function grounded(text: string, facts: number[]): boolean {
  for (const t of tokens(text)) {
    if (!t.money && !t.pct && !t.scaled && Number.isInteger(t.value) && (t.value <= 100 || (t.value >= 1990 && t.value <= 2100))) continue;
    const tol = (p: number) => Math.max(Math.abs(p) * 0.015, 0.5 * Math.pow(10, -t.decimals) * t.mult) + 1e-9;
    if (!facts.some((p) => Math.abs(p - t.value) <= tol(p))) return false;
  }
  return true;
}
/** Every figure in the prompt (tables are pre-formatted, so "1.23%" and "₹4.31 lakh" are compared like-for-like). */
export const factsOf = (prompt: string): number[] => tokens(prompt).map((t) => t.value);

/** Keep only grounded strings; log how many were dropped. */
export function keepGrounded(ctx: Pick<AgentCtx, "log">, items: string[], facts: number[], what: string): string[] {
  const ok = items.filter((s) => grounded(s, facts));
  if (ok.length < items.length) ctx.log(`Dropped ${items.length - ok.length} model ${what} that quoted figures not in the computed data.`);
  return ok;
}
export function groundedText(ctx: Pick<AgentCtx, "log">, text: string, facts: number[], what: string): string {
  if (!text) return "";
  // sentence-level: keep the grounded sentences so one bad figure does not cost the whole paragraph
  const parts = text.split(/(?<=[.!?])\s+(?=[A-Z₹"'(])/);
  const ok = parts.filter((s) => grounded(s, facts));
  if (ok.length < parts.length) ctx.log(`Dropped ${parts.length - ok.length} model sentence(s) in ${what} that quoted figures not in the computed data.`);
  return ok.join(" ");
}

export const SYSTEM_RULES = `Rules you must follow:
- Use ONLY the figures in the tables supplied. Quote them exactly as given. Do not compute new figures (no sums, differences, ratios or percentages of your own).
- If something is not in the data write "not available" — never guess, never use outside benchmarks.
- British/Indian English. No filler, no preamble, no hedging boilerplate, no emojis. Every sentence must carry a fact or a decision.
- Name campaigns, ad sets, audiences and narratives exactly as they appear in the tables.`;

export function briefHeader(c: AgentCtx["campaign"]): string {
  return [
    `Brand: ${c.brand} · Category: ${c.category || "not stated"} · Geography: ${c.geography || "not stated"}`,
    `New campaign period: ${c.start_date ?? "?"} to ${c.end_date ?? "?"} · Budget: ${cash(c.budget?.total, c.budget?.currency)} (${c.budget?.currency ?? "INR"})`,
    `Objective (as written in the brief): ${c.objective || "not stated"}`,
    `Mediums chosen: ${(c.mediums ?? []).map((m) => `${m.platform} · ${m.sub}`).join("; ") || "none"}`,
  ].join("\n");
}
