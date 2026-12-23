/** Shared content constants (client + server). */

export type ContentKind =
  | "website" | "blog" | "landing" | "cluster" | "meta" | "general" | "linkedin" | "copywriting" | "social" | "calendar" | "authority" | "utility";

/** Which writing agent leads a kind of content. */
export type WriterKey = "writer" | "social" | "copywriter";

export const CONTENT_KINDS: { key: ContentKind; label: string; what: string; writer: WriterKey; unit: string; defaultWords: number; seo: boolean }[] = [
  { key: "website", label: "Website", what: "Page copy for the site: home, product, about us, detail pages and any custom page you add", writer: "writer", unit: "page", defaultWords: 600, seo: true },
  { key: "blog", label: "Blog", what: "Long-form articles built around the keyword plan, with FAQs, metadata and product links", writer: "writer", unit: "article", defaultWords: 1200, seo: true },
  { key: "landing", label: "Landing pages", what: "Single-purpose pages written to one action, with headline, proof and call to action", writer: "writer", unit: "landing page", defaultWords: 700, seo: true },
  { key: "cluster", label: "Cluster blogs", what: "A pillar topic and its supporting articles, interlinked, each owning its own keywords", writer: "writer", unit: "cluster article", defaultWords: 1100, seo: true },
  { key: "meta", label: "Meta data", what: "Meta titles, descriptions, H1s and image alt text for the pages you name", writer: "writer", unit: "metadata set", defaultWords: 120, seo: true },
  { key: "general", label: "General writing", what: "Any prose that is not tied to a page: notes, announcements, emails, descriptions", writer: "writer", unit: "piece", defaultWords: 500, seo: false },
  { key: "linkedin", label: "LinkedIn", what: "LinkedIn posts and articles written for how the LinkedIn feed ranks and reads", writer: "social", unit: "post", defaultWords: 180, seo: false },
  { key: "copywriting", label: "Copywriting", what: "Headlines, taglines, ad copy and campaign lines — several models working as one creative team", writer: "copywriter", unit: "copy set", defaultWords: 120, seo: false },
  { key: "social", label: "Social content", what: "Posts, captions, hooks and hashtags written per platform", writer: "social", unit: "post", defaultWords: 90, seo: false },
  { key: "calendar", label: "Calendar builder", what: "A dated social content calendar: every entry a finished post with platform, format and hook", writer: "social", unit: "calendar post", defaultWords: 90, seo: false },
  { key: "authority", label: "Authority content builder", what: "Thought leadership, guides, opinion and research-led pieces that build expertise and trust", writer: "writer", unit: "authority piece", defaultWords: 1600, seo: true },
  { key: "utility", label: "Small & utility content builder", what: "Short working copy: FAQs, product descriptions, snippets, notifications, button and form text", writer: "writer", unit: "utility set", defaultWords: 150, seo: false },
];
export const KIND_BY_KEY = Object.fromEntries(CONTENT_KINDS.map((k) => [k.key, k])) as Record<ContentKind, (typeof CONTENT_KINDS)[number]>;
export const kindOf = (k: string | null | undefined) => KIND_BY_KEY[(k ?? "blog") as ContentKind] ?? KIND_BY_KEY.blog;

/** Website page types offered under "Website" — the user can add custom ones. */
export const WEBSITE_PAGES = [
  { key: "home", label: "Home page" },
  { key: "product", label: "Product page" },
  { key: "about", label: "About us" },
  { key: "detail", label: "Detail page" },
  { key: "category", label: "Category / collection page" },
  { key: "services", label: "Services page" },
  { key: "contact", label: "Contact page" },
  { key: "faq", label: "FAQ page" },
] as const;

export const SOCIAL_PLATFORMS = [
  { key: "instagram", label: "Instagram" },
  { key: "facebook", label: "Facebook" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "x", label: "X (Twitter)" },
  { key: "youtube", label: "YouTube" },
  { key: "threads", label: "Threads" },
  { key: "pinterest", label: "Pinterest" },
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]["key"];

export const COPY_FORMATS = ["Headlines", "Taglines", "Ad copy (search)", "Ad copy (social)", "Email subject lines", "Print / outdoor lines", "Video / radio script", "Product names & descriptors", "Push & SMS"];
export const UTILITY_FORMATS = ["FAQs", "Product descriptions", "Category descriptions", "Snippets & summaries", "Button & form text", "Notifications", "Email & SMS templates", "Image alt text", "Schema-ready Q&A"];
export const AUTHORITY_FORMATS = ["Thought-leadership article", "Definitive guide", "Opinion / point of view", "Research-led report", "Expert Q&A", "Case study", "White paper"];
export const TONES = ["Brand's own voice (learned from past content)", "Warm and conversational", "Expert and plain-spoken", "Witty and playful", "Premium and restrained", "Bold and direct", "Journalistic", "Empathetic and reassuring"];
export const ENGLISH_VARIANTS = [
  { key: "en-IN", label: "Indian English" },
  { key: "en-GB", label: "British English" },
  { key: "en-US", label: "American English" },
  { key: "en-AU", label: "Australian English" },
] as const;

/** Everything about the content that is specific to its kind. Stored as campaigns.content_spec. */
export type ContentSpec = {
  /** What the content is about — the topic, the page, the campaign line. */
  topic?: string;
  /** Website: page type keys from WEBSITE_PAGES. */
  pages?: string[];
  /** Website: page names the user added. */
  custom_pages?: string[];
  /** Social / calendar: platform keys. */
  platforms?: string[];
  /** Copywriting / utility / authority: formats picked. */
  formats?: string[];
  /** Cluster: the pillar topic. */
  pillar?: string;
  /** Meta data: the URLs or page names to write metadata for. */
  meta_pages?: string[];
  /** Calendar: first date and posts per week. */
  calendar_start?: string | null;
  posts_per_week?: number | null;
  audience?: string;
  tone?: string;
  /** A regional voice to write in, e.g. "Chennai Tamil-English", "Mumbai street", "Yorkshire". */
  regional_voice?: string;
  english?: string;
  /** Target length of ONE output, in words. */
  word_count?: number | null;
  call_to_action?: string;
  /** Things the content must say, and things it must never say. */
  must_include?: string[];
  must_avoid?: string[];
  /** The brand's own social handles or profile URLs (used to read past posts). */
  social_handles?: string[];
  /** How long-form content is written: "standard" = the writing model writes each piece whole; "economy" = it plans, a small model writes section by section, and it finishes only what the checks flag. */
  writer_mode?: "standard" | "economy";
};

export type KeywordSeed = { keyword: string; volume?: number | null; type?: "primary" | "secondary" | "long_tail" | null };

/** The pass mark of the AI check gate (0–100, computed in code — never by a model). */
export const HUMAN_PASS = 95;
/** Two outputs more alike than this (0–1) are treated as too similar and one is rebuilt. */
export const SIMILARITY_LIMIT = 0.42;

export const SCORE_PARTS = [
  { key: "human", label: "Human score", what: "The AI check gate: machine vocabulary, sentence constructions, rhythm, paragraph and heading shape, emoji and call-to-action tells", weight: 0.3 },
  { key: "seo", label: "SEO hygiene", what: "Title, description, heading structure, FAQs, internal links, alt text and readability against the SEO plan", weight: 0.2 },
  { key: "keywords", label: "Keyword plan", what: "The keywords matched to this output's own subject, each at its planned density and in its planned places, with no stuffing", weight: 0.15 },
  { key: "brief", label: "Brief fit", what: "Word count, must-include points, banned terms and call to action", weight: 0.1 },
  { key: "voice", label: "Brand voice match", what: "Distance from the brand's own writing of the same kind (its articles for long-form), on the brand's own scale: 85 is as close as the brand's typical page is to itself", weight: 0.1 },
  { key: "originality", label: "Originality", what: "How different the wording, opening and construction are from every other output, the brand's existing pages and competitor pages read", weight: 0.1 },
  { key: "grammar", label: "Grammar & spelling", what: "Issues left after the grammar and dictionary checks", weight: 0.05 },
] as const;
export type ScorePart = (typeof SCORE_PARTS)[number]["key"];

export function scoreColor(v: number | null | undefined) {
  if (v == null) return "var(--muted-foreground)";
  return v >= 90 ? "var(--c5)" : v >= 75 ? "var(--c4)" : "var(--c7)";
}
