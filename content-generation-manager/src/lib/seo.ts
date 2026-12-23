/** Shared SEO constants (client + server). */

export type ScopeKey = "onpage" | "technical" | "backlinks" | "ai" | "local" | "programmatic" | "international" | "media" | "news" | "ecommerce" | "appstore";

export const SCOPE_CATALOG: { key: ScopeKey; label: string; what: string; core: boolean }[] = [
  { key: "onpage", label: "On-page content", what: "Page content, metadata, alt text, content briefs and calendar", core: true },
  { key: "technical", label: "Technical SEO", what: "Crawling, indexing, speed, JavaScript, schema, templates and platform", core: true },
  { key: "backlinks", label: "Backlinks & authority", what: "Link profile, competitor links, target link list and authority plan", core: true },
  { key: "ai", label: "AI visibility", what: "AI overviews, citations and mentions across ChatGPT, Claude, Perplexity, Gemini, Copilot", core: true },
  { key: "local", label: "Location SEO", what: "Local pack, maps, Business Profile, reviews, citations and location pages", core: false },
  { key: "programmatic", label: "Programmatic SEO", what: "Templated pages at scale for repeating keyword patterns", core: false },
  { key: "international", label: "International / multilingual", what: "Market structure, hreflang and localised keywords", core: false },
  { key: "media", label: "Image & video SEO", what: "Image search, YouTube and video results", core: false },
  { key: "news", label: "News & Discover", what: "Google Discover and news surfaces", core: false },
  { key: "ecommerce", label: "E-commerce product SEO", what: "Product and category pages, product schema, merchant listings", core: false },
  { key: "appstore", label: "App store presence", what: "App pack results and store listing visibility", core: false },
];
export const CORE_SCOPE: ScopeKey[] = SCOPE_CATALOG.filter((s) => s.core).map((s) => s.key);

export const KEYWORD_TYPES = [
  { key: "category", label: "Large / category-level", role: "Long-term authority and scale; slow to win" },
  { key: "secondary", label: "Secondary", role: "Steady traffic; builds topical depth" },
  { key: "long_tail", label: "Long tail", role: "Fast wins and high conversion" },
  { key: "ai", label: "AI-based", role: "Citations and mentions in AI answers" },
  { key: "location", label: "Location-based", role: "Local pack and location pages" },
  { key: "citation", label: "Citation", role: "Trust, local consistency and AI mentions" },
  { key: "meta", label: "Meta-level", role: "CTR and relevance on the page" },
  { key: "programmatic", label: "Programmatic", role: "Scale through templated pages" },
  { key: "brand", label: "Brand & defensive", role: "Protect existing traffic" },
  { key: "striking", label: "Striking distance", role: "Quickest gains within the period" },
] as const;
export type KeywordType = (typeof KEYWORD_TYPES)[number]["key"];

/** Keyword analyser statuses. `ai` can sit alongside one of the other three. */
export const KW_STATUS = {
  winning: { label: "Keyword Winning", color: "var(--c5)", what: "At the top position, in the top 3, or moving towards the top" },
  lost: { label: "Keyword Lost", color: "var(--c7)", what: "Dropped in position, or fell out of the top 10 / top 20 / the index" },
  retention: { label: "Keyword Retention", color: "var(--c6)", what: "Holding its position within one place" },
  ai: { label: "Keyword AI", color: "var(--c1)", what: "Earned an AI overview citation, an AI answer citation or AI content naming the brand" },
} as const;
export type KwStatus = keyof typeof KW_STATUS;

/** Comparison windows offered as tabs everywhere a ranking movement is shown. */
export const WINDOWS = [30, 60] as const;
export type WindowDays = (typeof WINDOWS)[number];

export const WORKSTREAMS = ["technical", "content", "architecture", "authority", "ai", "local", "conversion", "tracking"] as const;
export type Workstream = (typeof WORKSTREAMS)[number];

export const CMS_OPTIONS = ["WordPress", "Shopify", "Magento / Adobe Commerce", "Wix", "Squarespace", "Webflow", "Drupal", "Custom-built", "Headless (Next.js / Nuxt / other)", "Other / not sure"];

export function campaignMonths(c: { start_date: string | null; end_date: string | null }): string[] {
  if (!c.start_date || !c.end_date) return [];
  const out: string[] = [];
  const s = new Date(c.start_date + "T00:00:00Z"), e = new Date(c.end_date + "T00:00:00Z");
  for (let d = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1)); d <= e && out.length < 60; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  return out;
}
