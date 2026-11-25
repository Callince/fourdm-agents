import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import type { LLMResult, TaskKey } from "../llm";
import type { ScopeKey } from "@/lib/seo";

export const AGENT_ORDER = [
  "brand", "past", "objective", "competitors", "algorithms", "keywords", "analyser", "backlinks", "ai", "local", "sales", "onpage", "technical",
  "architecture", "serp", "eeat", "media", "international", "forecast", "architect", "tracking", "auditor",
] as const;
export type AgentKey = (typeof AGENT_ORDER)[number];

type Meta = { label: string; blurb: string; engine: string; task: TaskKey; deps: AgentKey[]; /** runs only when one of these scope items is selected */ scope?: ScopeKey[]; group: "Understand" | "Strategy" | "Channels" | "Site" | "Plan & track" };

export const AGENT_META: Record<AgentKey, Meta> = {
  brand: { group: "Understand", label: "Brand & category", blurb: "The brand, its category, who leads it in organic search, what works, and how large the organic universe is.", engine: "Scrapy + Selenium + DataForSEO/Ahrefs → OpenRouter", task: "brand", deps: [] },
  past: { group: "Understand", label: "Past organic performance", blurb: "Search Console and GA4: traffic, clusters, keywords, audience flow, favourite spots, sessions — computed in pandas.", engine: "Windsor (GSC + GA4) + pandas → Anthropic", task: "past", deps: ["brand"] },
  objective: { group: "Understand", label: "Objective", blurb: "The stated objective turned into measurable monthly targets, tested against the baseline and the period.", engine: "pandas → Anthropic", task: "objective", deps: ["brand", "past"] },
  competitors: { group: "Understand", label: "Competitive intelligence", blurb: "Share of voice, clusters and keywords each competitor owns, and the gaps of each one.", engine: "DataForSEO + Ahrefs + Scrapy/Selenium/Apify + pandas → OpenRouter", task: "competitors", deps: ["brand", "past", "objective"] },
  algorithms: { group: "Understand", label: "Algorithm intelligence", blurb: "Google, Bing, Yahoo, Yandex and Baidu: what each rewards, every update tracked, and directives for the other agents.", engine: "Scrapy (official sources) → OpenRouter", task: "algorithms", deps: [] },
  keywords: { group: "Strategy", label: "Keyword selection", blurb: "The keyword portfolio by cluster and type that can meet the objective inside the period.", engine: "DataForSEO + Ahrefs + scikit-learn + pandas → Anthropic", task: "keywords", deps: ["brand", "past", "objective", "competitors", "algorithms"] },
  analyser: { group: "Strategy", label: "Keyword analyser", blurb: "Every owned keyword classed Winning, Lost, Retention or AI — with the reason, the fix and the strategy.", engine: "pandas → Anthropic", task: "analyser", deps: ["past", "competitors", "algorithms", "keywords", "technical", "backlinks", "ai"] },
  backlinks: { group: "Channels", label: "Backlinks & authority", blurb: "The brand's and competitors' link profiles, the target link list, and the plan to raise authority.", engine: "Ahrefs + DataForSEO + pandas → OpenRouter", task: "backlinks", deps: ["brand", "competitors", "algorithms"], scope: ["backlinks"] },
  ai: { group: "Channels", label: "AI visibility", blurb: "AI overviews, citations and mentions across ChatGPT, Claude, Perplexity, Gemini and Copilot — and how to scale them.", engine: "DataForSEO AI + Ahrefs Brand Radar + probes → OpenRouter", task: "ai", deps: ["brand", "competitors", "algorithms", "keywords"], scope: ["ai"] },
  local: { group: "Channels", label: "Location SEO", blurb: "Location scorecard against competitors and the category, and the plan to build it.", engine: "DataForSEO local + Apify maps + pandas → OpenRouter", task: "local", deps: ["brand", "competitors", "algorithms", "keywords"], scope: ["local"] },
  sales: { group: "Strategy", label: "SEO to Sales", blurb: "How organic traffic turned into conversions and sales, with the reasoning — the SEO to Conversion table.", engine: "GA4 + GSC + pandas → Anthropic", task: "sales", deps: ["past", "objective", "keywords"] },
  onpage: { group: "Site", label: "On-page content", blurb: "Content, metadata, alt text and every other form of content: audit, briefs and the content work plan.", engine: "Scrapy + Selenium + pandas → OpenRouter", task: "onpage", deps: ["past", "competitors", "algorithms", "keywords", "analyser", "technical"], scope: ["onpage"] },
  technical: { group: "Site", label: "Technical SEO", blurb: "Live technical health, schema, JavaScript, code, templates and platform — where we win, where we lack, and the fix.", engine: "Scrapy + Selenium + Lighthouse + pandas → OpenRouter", task: "technical", deps: ["algorithms"], scope: ["technical"] },
  architecture: { group: "Site", label: "Architecture & internal links", blurb: "Site structure, cannibalisation, topic hubs and the internal link list.", engine: "numpy PageRank over the crawl graph + pandas → OpenRouter", task: "architecture", deps: ["past", "keywords", "technical"] },
  serp: { group: "Strategy", label: "SERP features & intent", blurb: "What each target results page really looks like and the click opportunity left after features.", engine: "DataForSEO SERP + pandas → OpenRouter", task: "serp", deps: ["competitors", "keywords"] },
  eeat: { group: "Channels", label: "E-E-A-T, entity & reputation", blurb: "Trust signals, the brand results page, entity consistency and reviews against competitors.", engine: "Scrapy + Apify reviews → OpenRouter", task: "eeat", deps: ["brand", "competitors", "algorithms"] },
  media: { group: "Channels", label: "Image, video, Discover & news", blurb: "Traffic from search surfaces beyond the ten blue links, and the plan for each.", engine: "GSC search types + DataForSEO YouTube → OpenRouter", task: "media", deps: ["past", "competitors", "keywords"], scope: ["media", "news"] },
  international: { group: "Site", label: "International & multilingual", blurb: "Market structure, hreflang and localised keywords — only when more than one market is in scope.", engine: "crawl + pandas → OpenRouter", task: "international", deps: ["technical"], scope: ["international"] },
  forecast: { group: "Plan & track", label: "Forecast & impact", blurb: "Machine-learning forecast with ranges, and every action ranked by impact for the effort.", engine: "scikit-learn + pandas → OpenRouter", task: "forecast", deps: ["objective", "keywords", "analyser", "backlinks", "ai", "local", "sales", "onpage", "technical", "architecture", "serp", "eeat", "media", "international"] },
  architect: { group: "Plan & track", label: "SEO campaign architect", blurb: "The campaign plan: workstreams, month-wise work plan, owners, KPIs — sized to the team's capacity.", engine: "Anthropic", task: "architect", deps: ["forecast"] },
  tracking: { group: "Plan & track", label: "Live tracking & alerts", blurb: "The live dashboard feed: funnel, keyword status board, share of voice, alerts with reasons.", engine: "pandas → OpenRouter, scheduled", task: "tracking", deps: ["architect"] },
  auditor: { group: "Plan & track", label: "Evidence & accuracy auditor", blurb: "Checks every number and claim in every report against the data before it is trusted.", engine: "code checks → OpenRouter (second lab)", task: "auditor", deps: ["architect", "tracking"] },
};

/** Out of scope for this brief? (An agent with no `scope` always runs. An empty brief scope means the core scope.) */
export function inScope(agent: AgentKey, campaign: Pick<Campaign, "scope">): boolean {
  const need = AGENT_META[agent].scope;
  if (!need) return true;
  const have = campaign.scope?.length ? campaign.scope : ["onpage", "technical", "backlinks", "ai"];
  return need.some((s) => have.includes(s));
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

export type AgentCtx = {
  tenantId: string;
  campaign: Campaign;
  /** Countries, cities, DataForSEO location code and the search engines that matter for this geography. */
  geo: Geo;
  /** Finished upstream agents (may be missing if one failed or was out of scope — handle absence). */
  prior: Prior;
  /** Analyses of the brief documents the user uploaded ({filename, analysis}). */
  documents: { filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }[];
  /** Stored path of the optional sales / enquiry sheet (.xlsx/.csv), or null. */
  salesSheet: { filename: string; path: string } | null;
  /** Append a line to the live work log shown in the builder. */
  log: (msg: string) => void;
  /** Run a Python command (python/scm). stderr lines go to the work log. */
  py: <T = unknown>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  /** Run a tenant-scoped query and write the rows to a temp CSV; returns its path (pass it to Python, which deletes it). */
  csv: (sql: string, params?: unknown[]) => Promise<{ path: string; rows: number }>;
  /**
   * Call this agent's model. Returns null when no key is configured or the call fails (the reason is
   * logged) — the agent must then return its code-computed document with mode "rules".
   */
  llm: (o: { system: string; prompt: string; json?: boolean; task?: TaskKey }) => Promise<LLMResult | null>;
};

/** One recommended change. The app only recommends — a person makes the change from the change document. */
export type Action = {
  id: string;                       // unique within the agent, e.g. "T-014"
  title: string;                    // imperative, specific
  detail: string;                   // what is wrong / the opportunity, with the figures
  how_to: string;                   // exact steps, code or copy for the person implementing it
  workstream: "technical" | "content" | "architecture" | "authority" | "ai" | "local" | "conversion" | "tracking";
  owner: "developer" | "writer" | "seo" | "pr" | "designer";
  page?: string;                    // URL or template it applies to
  cluster?: string;
  keywords?: string[];
  effort_hours: number | null;
  impact: { metric: string; value: number | null; low?: number | null; high?: number | null; basis: "observed" | "estimated" | "assumed" } | null;
  priority: 1 | 2 | 3 | 4;          // 1 = do first
  journey_stage?: "awareness" | "consideration" | "decision" | "local action" | "retention";
  evidence_ids: string[];
};
/** A pointer to the stored row / crawl record / document a claim rests on. */
export type Evidence = { id: string; kind: "gsc" | "ga4" | "crawl" | "serp" | "keyword" | "backlink" | "ai" | "local" | "doc" | "web" | "model" | "computed"; ref: string; note: string };

export type AgentResult = { output: Record<string, unknown>; markdown: string; mode: "llm" | "rules" };
export type AgentModule = { run: (ctx: AgentCtx) => Promise<AgentResult> };
