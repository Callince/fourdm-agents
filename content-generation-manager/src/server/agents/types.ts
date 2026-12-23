import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import type { LLMResult, TaskKey } from "../llm";
import { kindOf, type ContentKind } from "@/lib/content";

export const AGENT_ORDER = [
  "brand", "past", "objective", "algorithms", "keywords", "competitors", "seo", "products", "writer", "social", "copywriter", "humanpro", "grammar", "score",
] as const;
export type AgentKey = (typeof AGENT_ORDER)[number];

type Meta = {
  label: string; blurb: string; engine: string; task: TaskKey; deps: AgentKey[];
  /** runs only for these kinds of content (absent = always) */
  kinds?: ContentKind[];
  group: "Understand" | "Plan" | "Write" | "Refine & gate";
};

const SEO_KINDS: ContentKind[] = ["website", "blog", "landing", "cluster", "meta", "authority"];
const PRODUCT_KINDS: ContentKind[] = ["website", "blog", "landing", "cluster", "authority", "social", "linkedin", "calendar", "copywriting", "utility"];

export const AGENT_META: Record<AgentKey, Meta> = {
  brand: { group: "Understand", label: "Brand & category", blurb: "Crawls the brand's site, classifies what it publishes and how, and reads the category it competes in.", engine: "Scrapy + Selenium (+ Apify fallback) + scikit-learn → OpenRouter", task: "brand", deps: [] },
  past: { group: "Understand", label: "Past content analysis", blurb: "Measures how the brand has written so far and how every competitor writes — depth, voice, topics, freshness — so new content sounds like the brand and goes further than the category.", engine: "Scrapers + Apify + pandas + scikit-learn stylometry → OpenRouter", task: "past", deps: ["brand"] },
  objective: { group: "Understand", label: "Objective", blurb: "Turns the brief into the working objective every later agent writes to: reader, purpose, takeaway, measure of success.", engine: "Brief + upstream findings → Anthropic", task: "objective", deps: ["brand", "past"] },
  algorithms: { group: "Understand", label: "Algorithm intelligence", blurb: "What search engines and each social platform reward today — read from their own sources — as directives for content and SEO.", engine: "Scrapy (official sources) → OpenRouter", task: "algorithms", deps: [] },
  keywords: { group: "Plan", label: "Keyword analyser", blurb: "Reads the uploaded keyword file, groups keywords into primary, secondary and long tail, sets the density of each and where each goes — with no forced fits.", engine: "Document parser + pandas + scikit-learn clustering → OpenRouter", task: "keywords", deps: ["brand", "objective", "algorithms"] },
  competitors: { group: "Plan", label: "Competitive mapping", blurb: "Maps what competitors have published on each planned topic and finds the angle, depth and proof that would beat it.", engine: "Scrapers + DataForSEO SERP + TF-IDF matching → OpenRouter", task: "competitors", deps: ["brand", "past", "objective", "keywords"] },
  seo: { group: "Plan", label: "SEO hygiene check", blurb: "The SEO plan each output must meet: algorithm alignment, E-E-A-T, interlinking, narrative, FAQs, metadata and the scores to aim for.", engine: "python seoplan + crawl graph → OpenRouter", task: "seo", deps: ["algorithms", "keywords", "competitors", "objective"], kinds: SEO_KINDS },
  products: { group: "Plan", label: "Products connect", blurb: "Finds the brand's products on its site and matches the right one to each output, so the product is one click from the content.", engine: "Crawler + TF-IDF matching → OpenRouter", task: "products", deps: ["brand", "keywords", "objective"], kinds: PRODUCT_KINDS },
  writer: { group: "Write", label: "Content writer", blurb: "Writes every output from all the learnings above — each on its own blueprint, to the word count and the keyword plan.", engine: "Anthropic (writes) + python checks (word count, keywords, similarity)", task: "writer", deps: ["brand", "past", "objective", "algorithms", "keywords", "competitors", "seo", "products"], kinds: ["website", "blog", "landing", "cluster", "meta", "general", "authority", "utility"] },
  social: { group: "Write", label: "Social content writer", blurb: "Writes platform-native posts: the platform's algorithm, its style, the category's trends and the brand's own past posts all feed in.", engine: "Scrapers + Apify (past posts, trends) → Anthropic", task: "social", deps: ["brand", "past", "objective", "algorithms", "keywords", "competitors", "products"], kinds: ["linkedin", "social", "calendar"] },
  copywriter: { group: "Write", label: "Copywriter", blurb: "Three models from three labs pitch lines like a creative team; a creative director picks, sharpens and finishes in the regional voice.", engine: "Anthropic + two OpenRouter models → Anthropic (creative director)", task: "copy_director", deps: ["brand", "past", "objective", "algorithms", "keywords", "competitors", "products"], kinds: ["copywriting"] },
  humanpro: { group: "Refine & gate", label: "Human Pro", blurb: "The AI check gate. Code finds every machine tell — words, constructions, rhythm, emoji, CTAs — a second lab reads for what code missed, and the flagged passages are rewritten until the gate passes.", engine: "python aigate + OpenRouter (reader) → Anthropic (rewriter) → OpenRouter (second opinion)", task: "human_rewrite", deps: ["writer", "social", "copywriter", "past", "keywords"] },
  grammar: { group: "Refine & gate", label: "Grammar & spelling", blurb: "LanguageTool, a spell checker and an online dictionary check every output; fixes are applied with the smallest possible edits and re-checked.", engine: "LanguageTool + pyspellchecker + dictionary API → OpenRouter", task: "grammar", deps: ["humanpro"] },
  score: { group: "Refine & gate", label: "Final gate & content score", blurb: "Scores every output — human, SEO, keywords, brief fit, brand voice, originality, grammar — and checks no two outputs read or are built alike. Computed in code, never by a model.", engine: "python score (no model)", task: "score", deps: ["grammar", "keywords", "seo", "past"] },
};

/** Does this agent apply to the brief's kind of content? */
export function inScope(agent: AgentKey, campaign: Pick<Campaign, "content_kind">): boolean {
  const need = AGENT_META[agent].kinds;
  return !need || need.includes(kindOf(campaign.content_kind).key);
}

/** Every agent that (transitively) reads `agent`, plus `agent` itself, in display order. */
export function downstream(agent: AgentKey): AgentKey[] {
  const set = new Set<AgentKey>([agent]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const k of AGENT_ORDER) if (!set.has(k) && AGENT_META[k].deps.some((d) => set.has(d))) { set.add(k); grew = true; }
  }
  return AGENT_ORDER.filter((k) => set.has(k));
}

export type Prior = Partial<Record<AgentKey, { output: Record<string, unknown>; markdown: string; mode: string | null }>>;

export type Doc = { filename: string; kind: string; analysis: Record<string, unknown> | null; excerpt: string | null; path: string };

export type AgentCtx = {
  tenantId: string;
  campaign: Campaign;
  geo: Geo;
  /** Finished upstream agents (may be missing if one failed or did not apply — handle absence). */
  prior: Prior;
  /** Uploaded documents: kind "brief" | "brand" (analysed by a model) and "keywords" (text only). */
  documents: Doc[];
  /** Folder of this campaign's site cache (crawled pages as JSON) — pass to Python as cache_dir. */
  cacheDir: string;
  /** Append a line to the live work log shown in the builder. */
  log: (msg: string) => void;
  /** Run a Python command (python/cgm). stderr lines go to the work log. */
  py: <T = unknown>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  /** Run a tenant-scoped query and write the rows to a temp CSV; returns its path. */
  csv: (sql: string, params?: unknown[]) => Promise<{ path: string; rows: number }>;
  /**
   * Call a model (this agent's own task unless `task` is given). Returns null when no key is configured or the call
   * fails (the reason is logged) — the agent then falls back to what code alone can produce, and says so.
   */
  llm: (o: { system: string; prompt: string; json?: boolean; task?: TaskKey; maxTokens?: number; /** the system text repeats across calls of this run: cache it */ cache?: boolean }) => Promise<LLMResult | null>;
  /** True once the user stopped the run. */
  stopped: () => boolean;
};

export type Evidence = { id: string; kind: "crawl" | "gsc" | "ga4" | "doc" | "web" | "serp" | "social" | "computed" | "model"; ref: string; note: string };
export type AgentResult = { output: Record<string, unknown>; markdown: string; mode: "llm" | "rules" };
export type AgentModule = { run: (ctx: AgentCtx) => Promise<AgentResult> };
