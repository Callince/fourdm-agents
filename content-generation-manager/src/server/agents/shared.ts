import type { Campaign } from "../campaigns";
import { kindOf } from "@/lib/content";
import type { AgentCtx, AgentKey } from "./types";

export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const asStr = (v: unknown, max = 600): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
export const asNum = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() && isFinite(Number(v.replace(/[,\s]/g, ""))) ? Number(v.replace(/[,\s]/g, "")) : null);
export const strList = (v: unknown, max = 12, each = 400): string[] => asArr(v).map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? asStr((x as Record<string, unknown>).text ?? (x as Record<string, unknown>).title ?? (x as Record<string, unknown>).name ?? JSON.stringify(x), each) : "")).map((s) => s.trim().slice(0, each)).filter(Boolean).slice(0, max);
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const objList = (v: unknown, max = 200): Record<string, unknown>[] => asArr(v).filter((x) => x && typeof x === "object" && !Array.isArray(x)).slice(0, max) as Record<string, unknown>[];

/** JSON for a prompt, hard-capped: arrays are cut to `rows` items and the string to `chars`. */
export function clip(v: unknown, chars = 12000, rows = 40): string {
  const cut = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.slice(0, rows).map(cut);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, y]) => [k, cut(y)]));
    if (typeof x === "string") return x.length > 900 ? x.slice(0, 900) + "…" : x;
    if (typeof x === "number") return Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 1000) / 1000;
    return x;
  };
  const s = (JSON.stringify(cut(v)) ?? "null");
  return s.length > chars ? s.slice(0, chars) + "…(truncated)" : s;
}

/** The brief as every agent's prompt carries it. */
export function briefBlock(c: Campaign) {
  const k = kindOf(c.content_kind);
  const s = c.content_spec ?? {};
  return {
    brand: c.brand, category: c.category, brand_url: c.brand_url, geography: c.geography, languages: c.languages,
    kind_of_content: k.label, what_that_means: k.what, outputs_required: c.outputs_count, words_per_output: s.word_count ?? k.defaultWords,
    topic: s.topic || undefined, pages: [...(s.pages ?? []), ...(s.custom_pages ?? [])].length ? [...(s.pages ?? []), ...(s.custom_pages ?? [])] : undefined,
    platforms: s.platforms?.length ? s.platforms : undefined, formats: s.formats?.length ? s.formats : undefined, pillar: s.pillar || undefined,
    metadata_for_pages: s.meta_pages?.length ? s.meta_pages : undefined, audience: s.audience || undefined, tone: s.tone || undefined,
    regional_voice: s.regional_voice || undefined, english: s.english || undefined, call_to_action: s.call_to_action || undefined,
    must_include: s.must_include?.length ? s.must_include : undefined, must_never_say: s.must_avoid?.length ? s.must_avoid : undefined,
    objective_as_written: c.objective, competitors: c.competitors.map((x) => x.name), brand_terms: c.brand_terms,
  };
}

export function idGen(prefix: string) {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(3, "0")}`;
}

export function mdTable(headers: string[], rows: (string | number | null | undefined)[][]) {
  if (!rows.length) return "";
  const cell = (v: string | number | null | undefined) => (v == null || v === "" ? "—" : String(v).replace(/\|/g, "/").replace(/\n/g, " "));
  return `| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n${rows.map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n")}\n`;
}
export const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
export const num = (v: unknown, d = 0) => (typeof v === "number" && isFinite(v) ? v.toLocaleString("en-IN", { maximumFractionDigits: d }) : "—");

export const STYLE =
  "You are a senior content strategist briefing a team of writers. Use ONLY the figures and facts supplied — never invent a number, a statistic, a quote, a product or a fact; where something is not in the input say it is not available. " +
  "Quote supplied numbers exactly and say where each came from (the site crawl, Search Console, GA4, the uploaded file, the search results). " +
  "Be specific to this brand, category, audience and kind of content; no generic advice, no filler. Write plainly, the way an experienced editor talks. ";

/** Prior agent output by key, or {} when it did not run. */
export const prior = (ctx: AgentCtx, k: AgentKey) => obj(ctx.prior[k]?.output);

/** Like pool, but the first item runs alone: it writes the provider's prompt cache that the others then read at a tenth of the price. */
export async function warmPool<T, R>(items: T[], size: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  if (items.length < 3) return pool(items, 1, fn);
  const first = await fn(items[0], 0);
  return [first, ...(await pool(items.slice(1), size, (it, i) => fn(it, i + 1)))];
}

/** Run async work over items, `size` at a time, keeping order. */
export async function pool<T, R>(items: T[], size: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export const wordCount = (s: string) => (s.replace(/[#*_>`|\[\]()-]/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/** A model call that must answer in JSON. Null when no model answered (the reason is already in the work log). */
export async function askJson(ctx: AgentCtx, o: { system: string; prompt: string; task?: import("../llm").TaskKey; maxTokens?: number; cache?: boolean }): Promise<Record<string, unknown> | null> {
  const r = await ctx.llm({ ...o, json: true });
  if (!r) return null;
  if (r.json && typeof r.json === "object") return Array.isArray(r.json) ? { items: r.json } : (r.json as Record<string, unknown>);
  try {
    const m = r.text.match(/\{[\s\S]*\}/);
    return m ? obj(JSON.parse(m[0])) : null;
  } catch {
    return null;
  }
}

/** A Python step the agent can live without: a failure is logged and returns null. A stop still stops. */
export async function tryPy<T = Record<string, unknown>>(ctx: AgentCtx, command: string, input: unknown, timeoutMs?: number): Promise<T | null> {
  try {
    return await ctx.py<T>(command, input, timeoutMs);
  } catch (e) {
    if (ctx.stopped() || (e as Error).name === "Stopped" || /Stopped by the user/.test((e as Error).message)) throw e;
    ctx.log(`${command} could not finish: ${(e as Error).message.slice(0, 300)}`);
    return null;
  }
}

export const hostOf = (url: string) => {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
export const absUrl = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

/** Language tag the grammar tools take, from the brief's English variant. */
export const englishOf = (c: Campaign) => c.content_spec?.english || (/india/i.test(c.geography) ? "en-IN" : /united states|usa|\bus\b/i.test(c.geography) ? "en-US" : "en-GB");

/** Words the gate and the spell checker must never flag: the brand, its terms, competitors' names. */
export const allowList = (c: Campaign, extra: string[] = []) =>
  [...new Set([c.brand, ...c.brand_terms, ...c.competitors.map((x) => x.name), ...(c.content_spec?.must_include ?? []), ...extra].map((s) => s.trim()).filter(Boolean))].slice(0, 300);
