import "server-only";
import { dfs, dfsList } from "@/server/providers";

/**
 * The three DataForSEO calls the SEO measurement makes, each through the shared client `dfs()` — so every call is
 * gated (BMM_PROVIDERS=off, demo brand, missing key → ProviderUnavailable), reserved against the cost governor before
 * it is sent, settled with what the service charged, and stored in `api_cache` so the same request is never paid twice.
 * Nothing here talks to the network on its own. Shapes follow the SEO Campaign Manager's calls to the same endpoints.
 */

// ── the site that actually ranks (ported from the SEO Campaign Manager's keywords/store.ts) ──
export const hostOf = (u: string): string => {
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
const ENGINE_HOST = /(^|\.)(google|bing|yahoo|duckduckgo|yandex|baidu)\.[a-z.]{2,6}$|(^|\.)(googleusercontent|gstatic|googleadservices)\.com$/;
export const isEngineHost = (h: string) => !!h && ENGINE_HOST.test(h);
const inner = (u: string): string => {
  try {
    const q = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).searchParams;
    for (const k of ["url", "q", "u", "adurl", "dest"]) {
      const v = q.get(k);
      if (v && /^https?:\/\//i.test(v) && !isEngineHost(hostOf(v))) return v;
    }
  } catch { /* not a URL */ }
  return "";
};
/** A results-page item can carry the search engine's redirect instead of the destination; an unknown site is not a ranking. */
export function rankingHost(url?: string | null, domain?: string | null, breadcrumb?: string | null): string {
  const u = String(url ?? "").trim(), d = hostOf(String(domain ?? "").trim());
  const b = hostOf(String(breadcrumb ?? "").trim().split(/[\s›>]/)[0] ?? "");
  const h = u ? hostOf(u) : "";
  if (h && !isEngineHost(h)) return h;
  if (h && inner(u)) return hostOf(inner(u));
  if (d && !isEngineHost(d)) return d;
  return b && !isEngineHost(b) ? b : "";
}
export function rankingUrl(url?: string | null): string {
  const u = String(url ?? "").trim();
  return !u || !isEngineHost(hostOf(u)) ? u : inner(u) || u;
}
export const sameSite = (host: string, brand: string) => !!host && !!brand && (host === brand || host.endsWith(`.${brand}`));

// ── 1. organic position of the brand's site for one keyword ──
export const SERP_DEPTH = 50;
type SerpItem = { type?: string; rank_group?: number; url?: string; domain?: string; breadcrumb?: string };
/** Pure: the brand's first organic result in a results page → {position, url}; position null = not in the results read. */
export function brandRank(items: SerpItem[] | undefined, brand: string): { position: number | null; url: string } {
  const hit = (items ?? []).find((i) => i.type === "organic" && sameSite(rankingHost(i.url, i.domain, i.breadcrumb), brand));
  return { position: typeof hit?.rank_group === "number" ? hit.rank_group : null, url: rankingUrl(hit?.url) };
}
export async function serpPosition(tenantId: string, keyword: string, geo: { dfs_location_code: number; language_code: string }, brand: string) {
  const r = await dfs<{ items?: SerpItem[] }>(tenantId, "/v3/serp/google/organic/live/regular",
    { keyword, location_code: geo.dfs_location_code, language_code: geo.language_code, device: "mobile", depth: SERP_DEPTH }, { ttlHours: 20 });
  return { ...brandRank(r.result[0]?.items, brand), cached: r.cached, costUsd: r.costUsd ?? 0 };
}

// ── 2. link totals of a domain ──
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Pure: the summary answer → the columns of seo_authority. `rank` is DataForSEO's own 0–1000 measure. */
export function parseSummary(row: Record<string, unknown> | undefined) {
  return { ref_domains: n(row?.referring_domains), backlinks: n(row?.backlinks), domain_rank: n(row?.rank), new_ref_domains: n(row?.new_referring_domains), lost_ref_domains: n(row?.lost_referring_domains) };
}
export async function backlinksSummary(tenantId: string, domain: string) {
  const r = await dfs<Record<string, unknown>>(tenantId, "/v3/backlinks/summary/live", { target: domain, include_subdomains: true, backlinks_status_type: "live" }, { ttlHours: 20 });
  return { ...parseSummary(r.result[0]), cached: r.cached, costUsd: r.costUsd ?? 0 };
}

// ── 3. one AI engine's answer to one buyer question ──
export const AI_ENGINES: { engine: string; slug: string; model: string }[] = [
  { engine: "chatgpt", slug: "chat_gpt", model: process.env.BMM_AI_MODEL_CHATGPT ?? "gpt-4.1-mini" },
  { engine: "claude", slug: "claude", model: process.env.BMM_AI_MODEL_CLAUDE ?? "claude-haiku-4-5" },
  { engine: "gemini", slug: "gemini", model: process.env.BMM_AI_MODEL_GEMINI ?? "gemini-3.8-flash" },
  { engine: "perplexity", slug: "perplexity", model: process.env.BMM_AI_MODEL_PERPLEXITY ?? "sonar" },
];
export type AiEngineDef = (typeof AI_ENGINES)[number];
/** Pick a listed model when the configured one is retired: same family word (flash / mini / haiku / sonar), not a
 *  preview, not "lite"/"nano" unless nothing else; first listed (newest) wins. Ported from the SEO Campaign Manager. Pure. */
export function pickModel(want: string, listed: { model_name?: string; web_search_supported?: boolean }[]): { model: string; swapped: boolean } {
  const names = listed.filter((m) => m.model_name && m.web_search_supported !== false).map((m) => String(m.model_name));
  if (!names.length || names.includes(want)) return { model: want, swapped: false };
  const fam = ["flash", "mini", "haiku", "sonar"].find((f) => want.includes(f));
  const ok = (n: string) => !/preview|-\d{4}-\d{2}-\d{2}$|\d{8}$/.test(n);
  const pool = names.filter(ok);
  const pick = pool.find((n) => fam && n.includes(fam) && !/lite|nano/.test(n)) ?? pool.find((n) => fam && n.includes(fam)) ?? pool[0] ?? names[0];
  return { model: pick, swapped: true };
}
/** Check each engine's model against DataForSEO's free model list, so an engine is never lost to a retired model name. */
export async function resolveModels(tenantId: string, log: (line: string) => void = () => {}): Promise<AiEngineDef[]> {
  const out: AiEngineDef[] = [];
  for (const e of AI_ENGINES) {
    let listed: { model_name?: string; web_search_supported?: boolean }[] = [];
    try { listed = await dfsList(tenantId, `/v3/ai_optimization/${e.slug}/llm_responses/models`); }
    catch (err) { if ((err as { reason?: string }).reason !== "error") throw err; log(`${e.engine}: the model list could not be read; asking ${e.model} as configured.`); }
    const { model, swapped } = pickModel(e.model, listed);
    if (swapped) log(`${e.engine}: ${e.model} is no longer offered by DataForSEO — asking ${model} instead.`);
    out.push({ ...e, model });
  }
  return out;
}
type LlmSection = { text?: string; annotations?: { url?: string }[] };
/** Pure: the llm_responses answer → the text and the URLs it cites. */
export function parseAnswer(result: { items?: { sections?: LlmSection[] }[] }[]): { answer: string; urls: string[] } {
  const sections = (result[0]?.items ?? []).flatMap((it) => it.sections ?? []);
  return { answer: sections.map((s) => String(s.text ?? "").slice(0, 6000)).filter(Boolean).join("\n"), urls: sections.flatMap((s) => (s.annotations ?? []).map((a) => String(a.url ?? ""))).filter(Boolean) };
}
/** `run` makes each probe run a distinct request, so the cache keeps every run instead of returning the first again. */
export async function llmAnswer(tenantId: string, e: { slug: string; model: string }, prompt: string, run: string) {
  const r = await dfs<{ items?: { sections?: LlmSection[] }[] }>(tenantId, `/v3/ai_optimization/${e.slug}/llm_responses/live`,
    { user_prompt: prompt, model_name: e.model, web_search: true, max_output_tokens: 700, tag: `bmm-run-${run}` }, { ttlHours: 24 * 25 });
  return { ...parseAnswer(r.result), cached: r.cached, costUsd: r.costUsd ?? 0 };
}

// ── 4. Google's AI Overview for one buyer question (the box above the results; only the "advanced" results page carries it) ──
export const AI_OVERVIEW = "google_ai_overview";
type AioLink = { url?: string };
type AioItem = { type?: string; title?: string; text?: string; markdown?: string; items?: AioItem[]; references?: AioLink[]; links?: AioLink[] };
/** Pure: a Google results page → its AI Overview's text and the URLs it cites. shown = false when Google showed none. */
export function parseAiOverview(result: { items?: AioItem[] }[]): { shown: boolean; answer: string; urls: string[] } {
  const box = (result[0]?.items ?? []).find((i) => i.type === "ai_overview");
  if (!box) return { shown: false, answer: "", urls: [] };
  const parts = box.items ?? [];
  const text = box.markdown || parts.map((p) => [p.title, p.markdown || p.text].filter(Boolean).join("\n")).filter(Boolean).join("\n");
  const urls = [...(box.references ?? []), ...parts.flatMap((p) => [...(p.references ?? []), ...(p.links ?? [])])].map((l) => String(l.url ?? "")).filter(Boolean);
  return { shown: true, answer: String(text ?? "").slice(0, 6000), urls: [...new Set(urls)] };
}
export async function aiOverview(tenantId: string, prompt: string, geo: { dfs_location_code: number; language_code: string }) {
  const r = await dfs<{ items?: AioItem[] }>(tenantId, "/v3/serp/google/organic/live/advanced",
    { keyword: prompt, location_code: geo.dfs_location_code, language_code: geo.language_code, device: "mobile", depth: 10, load_async_ai_overview: true }, { ttlHours: 20 });
  return { ...parseAiOverview(r.result), cached: r.cached, costUsd: r.costUsd ?? 0 };
}
