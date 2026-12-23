import type { Campaign } from "../campaigns";
import type { Geo } from "../geo";
import type { LLMResult, TaskKey } from "../llm";
import type { Block, DisciplineKey } from "@/lib/strategy";
import type { FirstPartySummary } from "../connect/catalog";

export const AGENT_ORDER = [
  "brand", "algorithms", "audit", "competitors", "category",
  "s_brand", "s_technical", "s_seo", "s_social", "s_content", "s_narrative", "s_pr", "s_design", "s_creative", "s_winner",
  "overall",
] as const;
export type AgentKey = (typeof AGENT_ORDER)[number];
export type Group = "Understand" | "Intelligence" | "Strategy builders" | "Final strategy";

type Meta = { label: string; blurb: string; engine: string; task: TaskKey; deps: AgentKey[]; group: Group; /** a strategy builder the brief can leave out */ discipline?: DisciplineKey };

const DATA: AgentKey[] = ["brand", "algorithms", "audit", "competitors", "category"];
const STRATEGIES: AgentKey[] = ["s_technical", "s_seo", "s_social", "s_content", "s_narrative", "s_pr", "s_design", "s_creative"];

export const AGENT_META: Record<AgentKey, Meta> = {
  brand: { group: "Understand", label: "Brand understanding", task: "brand", deps: [],
    blurb: "Everything the brand has on the digital ecosystem: website, every social platform, sales touchpoints and the narratives used so far — one pass per brand.",
    engine: "Scrapy + Selenium + platform-specific Apify crawlers + pandas → model" },
  algorithms: { group: "Intelligence", label: "Algorithm intelligence", task: "algorithms", deps: [],
    blurb: "How every platform of every digital asset ranks and distributes content — kept in the database, refreshed from official sources, reused on every run.",
    engine: "Knowledge base + official feeds (requests) → model (only for new changes)" },
  audit: { group: "Understand", label: "Brand audit", task: "audit", deps: ["brand"],
    blurb: "Every brand asset and communication audited in numbers: social, website, content, paid creatives, PR, listings and reputation — scored per brand.",
    engine: "pandas + numpy scoring → model" },
  competitors: { group: "Intelligence", label: "Competitive track & audit", task: "competitors", deps: ["brand"],
    blurb: "4–5 national, 4–5 local and 4–5 global reference brands: found, verified, crawled and audited the same way as the brand.",
    engine: "Scrapy + Apify + pandas → model" },
  category: { group: "Intelligence", label: "Category tracker", task: "category", deps: ["brand", "competitors"],
    blurb: "Players, the last 2–3 years, the outlook at 3 / 6 / 12 / 18 / 24 months, drivers, the word cloud, winning narratives, audience buckets and what is missing.",
    engine: "Search demand history + news + pandas projections → model" },
  s_brand: { group: "Strategy builders", label: "Brand strategy", task: "s_brand", deps: DATA, discipline: "s_brand",
    blurb: "What the brand has done, its score, hits and misses, audience, narrative, SWOT — then the promise, persona, brand line and positioning.",
    engine: "Shared research dossier → Anthropic" },
  s_technical: { group: "Strategy builders", label: "Technical strategy", task: "s_technical", deps: [...DATA, "s_brand"], discipline: "s_technical",
    blurb: "Technical health of each digital platform, the global and competitor benchmark, the learnings, and the route to supremacy.",
    engine: "Technical checks + PageSpeed + pandas → model" },
  s_seo: { group: "Strategy builders", label: "SEO strategy", task: "s_seo", deps: [...DATA, "s_brand"], discipline: "s_seo",
    blurb: "Search and AI-answer visibility: demand, clusters, on-page, authority and the quarter-wise plan.", engine: "Search data + crawl + pandas → model" },
  s_social: { group: "Strategy builders", label: "Social media strategy", task: "s_social", deps: [...DATA, "s_brand"], discipline: "s_social",
    blurb: "Pre-audit, in-depth audit and the way forward for every platform, against every competitor.", engine: "Apify social data + pandas → model" },
  s_content: { group: "Strategy builders", label: "Content strategy", task: "s_content", deps: [...DATA, "s_brand"], discipline: "s_content",
    blurb: "Pillars, formats, cadence and production units per audience segment and platform.", engine: "Content inventory + pandas → model" },
  s_narrative: { group: "Strategy builders", label: "Narrative strategy", task: "s_narrative", deps: [...DATA, "s_brand"], discipline: "s_narrative",
    blurb: "The story, the vocabulary the brand owns, message hierarchy and how it differs from every competitor.", engine: "Text analytics + word clouds → Anthropic" },
  s_pr: { group: "Strategy builders", label: "PR strategy", task: "s_pr", deps: [...DATA, "s_brand"], discipline: "s_pr",
    blurb: "Earned media, spokespeople, moments, reputation and reviews.", engine: "News coverage + reviews + pandas → model" },
  s_design: { group: "Strategy builders", label: "Design strategy", task: "s_design", deps: [...DATA, "s_brand"], discipline: "s_design",
    blurb: "Visual identity, design system, mood boards and how the look adapts to each channel.", engine: "Site and creative observation → model" },
  s_creative: { group: "Strategy builders", label: "Creative ideas", task: "s_creative", deps: [...DATA, "s_brand", "s_narrative"], discipline: "s_creative",
    blurb: "Campaign ideas: the insight, the execution, the platforms and why only this brand can own each.", engine: "Dossier + narrative → Anthropic" },
  s_winner: { group: "Strategy builders", label: "Brand winner strategies", task: "s_winner", deps: [...DATA, "s_brand", ...STRATEGIES], discipline: "s_winner",
    blurb: "The few decisive plays that make the brand the default choice — with sequence, cost in effort, and proof points.", engine: "All strategy builders → Anthropic" },
  overall: { group: "Final strategy", label: "Overall strategy", task: "overall", deps: [...DATA, "s_brand", ...STRATEGIES, "s_winner"],
    blurb: "One consolidated strategy — per brand and at group level — with the roadmap, measurement framework, risks and what is deliberately left out.",
    engine: "Every agent's output → Anthropic" },
};

/** Out of scope for this brief? Only the strategy builders can be left out; the research agents and the overall strategy always run. */
export function inScope(agent: AgentKey, campaign: Pick<Campaign, "disciplines">): boolean {
  const d = AGENT_META[agent].discipline;
  if (!d) return true;
  return !campaign.disciplines?.length || campaign.disciplines.includes(d);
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
  geo: Geo;
  /** Finished upstream agents (may be missing if one failed or was out of scope — handle absence). */
  prior: Prior;
  /** Analyses of the brief documents the user uploaded. */
  documents: { filename: string; analysis: Record<string, unknown> | null; excerpt: string | null }[];
  /** The brand's own connected accounts (GA4, Search Console, ad accounts), pulled before the run; gaps say what is connected but not usable. */
  firstParty?: { summaries: FirstPartySummary[]; gaps: string[] };
  /** Append a line to the live work log shown in the builder. */
  log: (msg: string) => void;
  /** Run a Python command (python/sb). stderr lines go to the work log. */
  py: <T = unknown>(command: string, input: unknown, timeoutMs?: number) => Promise<T>;
  /**
   * Call this agent's model. Returns null when no key is configured or the call fails (the reason is logged) — the
   * agent must then return its code-computed document with mode "rules". `cache` is a long block shared by several
   * agents (the research dossier): it is sent first and marked cacheable, so only the first agent pays for it in full.
   */
  llm: (o: { system: string; prompt: string; json?: boolean; task?: TaskKey; cache?: string; maxTokens?: number }) => Promise<LLMResult | null>;
  signal?: AbortSignal;
};

/** One recommended action. The app only recommends — people carry the strategy out. */
export type Action = {
  id: string; discipline: string; brand: string; title: string; detail: string;
  owner: string; when: string; kpi: string; target: string; priority: 1 | 2 | 3;
};
export type Coverage = { sources: string[]; gaps: string[] };
export type AgentOutput = Record<string, unknown> & { display?: Block[]; coverage?: Coverage; actions?: Action[] };
export type AgentResult = { output: AgentOutput; markdown: string; mode: "llm" | "rules" };
export type AgentModule = { run: (ctx: AgentCtx) => Promise<AgentResult> };
