/** Shared Strategy Builder constants (client + server). */

export const SOCIAL_PLATFORMS = [
  { key: "instagram", label: "Instagram", placeholder: "instagram.com/brand" },
  { key: "facebook", label: "Facebook", placeholder: "facebook.com/brand" },
  { key: "youtube", label: "YouTube", placeholder: "youtube.com/@brand" },
  { key: "linkedin", label: "LinkedIn", placeholder: "linkedin.com/company/brand" },
  { key: "x", label: "X (Twitter)", placeholder: "x.com/brand" },
  { key: "tiktok", label: "TikTok", placeholder: "tiktok.com/@brand" },
  { key: "pinterest", label: "Pinterest", placeholder: "pinterest.com/brand" },
  { key: "threads", label: "Threads", placeholder: "threads.net/@brand" },
] as const;
export type SocialKey = (typeof SOCIAL_PLATFORMS)[number]["key"];

export const TIERS = [
  { key: "national", label: "National competitors", what: "Top brands in the same category that compete directly across the country" },
  { key: "local", label: "Local / regional competitors", what: "Competitors specific to the cities or regions in the brief" },
  { key: "global", label: "Global reference brands", what: "Globally renowned brands in the category, used as the reference standard" },
] as const;
export type Tier = (typeof TIERS)[number]["key"];

/** The strategy builders. Each follows the same four steps: own health → benchmark → learnings → strategy. */
export const DISCIPLINES = [
  { key: "s_brand", short: "Brand", label: "Brand strategy", what: "Score, hits and misses, audience, narrative so far, SWOT, promise, persona, brand line, positioning", core: true },
  { key: "s_technical", short: "Technical", label: "Technical strategy", what: "Technical health of every digital platform against global and competitor benchmarks, and the route to supremacy", core: true },
  { key: "s_seo", short: "SEO", label: "SEO strategy", what: "Search and AI-answer visibility: clusters, on-page, authority, quarter-wise plan", core: true },
  { key: "s_social", short: "Social", label: "Social media strategy", what: "Platform-wise audit and the plan to outperform each competitor on each platform", core: true },
  { key: "s_content", short: "Content", label: "Content strategy", what: "Pillars, formats, cadence and production per audience segment", core: true },
  { key: "s_narrative", short: "Narrative", label: "Narrative strategy", what: "The story the brand tells, the words it owns, and how it differs from the category", core: true },
  { key: "s_pr", short: "PR", label: "PR strategy", what: "Earned media, spokespeople, moments, reputation and review management", core: true },
  { key: "s_design", short: "Design", label: "Design strategy", what: "Visual identity, design system, mood boards and channel adaptations", core: true },
  { key: "s_creative", short: "Creative ideas", label: "Creative ideas", what: "Campaign ideas with insight, execution and the reason each is ownable", core: true },
  { key: "s_winner", short: "Brand winners", label: "Brand winner strategies", what: "The few decisive plays that make the brand the default choice in its category", core: true },
] as const;
export type DisciplineKey = (typeof DISCIPLINES)[number]["key"];
export const ALL_DISCIPLINES: DisciplineKey[] = DISCIPLINES.map((d) => d.key);

export const MAX_BRANDS = 5;

export type BrandEntry = {
  id: string; name: string; url: string; category: string; products: string;
  socials: Partial<Record<SocialKey, string>>; marketplaces: string[]; notes: string;
  /** "found" = the website was looked up and verified from the name */
  url_basis?: "found" | "not_found"; url_why?: string;
};

export function strategyMonths(c: { start_date: string | null; end_date: string | null }): string[] {
  if (!c.start_date || !c.end_date) return [];
  const out: string[] = [];
  const s = new Date(c.start_date + "T00:00:00Z"), e = new Date(c.end_date + "T00:00:00Z");
  for (let d = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1)); d <= e && out.length < 60; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  return out;
}

/** Display blocks an agent returns in `output.display` — rendered by one shared component. */
export type Block =
  | { type: "kpis"; items: { label: string; value: string; sub?: string; tone?: "good" | "warn" | "bad" | "info" }[] }
  | { type: "chart"; title: string; note?: string; spec: { type: string; data: Record<string, unknown>[]; x?: string; series?: { key: string; label?: string }[]; unit?: string } }
  | { type: "table"; title: string; note?: string; columns: string[]; rows: (string | number | null)[][] }
  | { type: "cloud"; title: string; note?: string; words: { text: string; weight: number }[] }
  | { type: "list"; title: string; items: string[]; tone?: "good" | "warn" | "bad" | "info" }
  | { type: "score"; title: string; score: number | null; note?: string; parts: { label: string; score: number | null; note?: string }[] }
  | { type: "swot"; title: string; s: string[]; w: string[]; o: string[]; t: string[] }
  | { type: "note"; text: string; tone?: "good" | "warn" | "bad" | "info" };
