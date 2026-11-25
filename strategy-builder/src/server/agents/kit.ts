import type { Block } from "@/lib/strategy";
import { asArr, asNum, asStr, mdTable, obj } from "./shared";

/** What the Python site scan returns (the parts agents read). */
export type Scan = {
  brand: string; url: string; pages_crawled: number; method?: string; seconds?: number; tier?: string;
  home?: { title?: string; meta_description?: string; h1?: string[] } | null;
  site?: { cms?: { name: string; pages: number }[]; social?: Record<string, string>; top_ctas?: unknown[]; schema_types?: unknown[]; prices?: unknown[]; price_band?: unknown[]; languages?: string[]; words_total?: number; key_pages?: Record<string, { url: string; title: string }[]>; tracking?: string[]; ad_platforms_tagged?: string[]; forms?: Record<string, unknown> };
  products?: unknown[];
  content?: { by_kind: { kind: string; pages: number; words: number; avg_words: number }[]; pages: number; words: number; blog_pages: number; blog_titles: string[]; longest: unknown[] };
  narrative?: { top_terms: { text: string; weight: number; count: number }[]; headline_terms: { text: string; weight: number }[]; headlines: string[]; meta_descriptions: string[]; claims: string[]; ctas: { text: string; pages: number }[]; tone: { tone: string; hits: number; per_1000_words: number }[]; readability: { avg_sentence_words: number | null; long_word_share: number | null }; words_analysed: number };
  tech?: { score: number | null; checks: { area: string; check: string; status: string; value: unknown; note: string }[]; areas?: { area: string; pass: number; warn: number; fail: number }[]; basis?: string; note?: string };
  text_pack?: string; corpus?: string; sources?: { url: string; title: string }[];
  coverage?: { sources: string[]; gaps: string[]; notes: string[] };
  learnt?: { host?: string; throttled?: boolean; needed_browser?: boolean; read?: boolean };
};
export type SocialAccount = {
  brand: string; platform: string; is_brand: boolean; url: string; handle: string; followers: number | null; posts_sampled: number; posts_per_week: number | null;
  avg_interactions: number | null; median_interactions: number | null; engagement_rate: number | null; avg_views: number | null; caption_words: number | null; last_post?: string | null; days_since_last_post?: number | null;
  formats: { format: string; posts: number; share: number | null; avg_interactions: number | null; avg_views: number | null }[];
  top_posts: { url: string; text: string; date: string | null; interactions: number; type: string; views: number | null }[]; weakest_posts?: { text: string; interactions: number; type: string }[];
  hashtags: { tag: string; posts: number }[]; themes: { text: string; weight: number }[]; best_days: { day: string; posts: number; avg_interactions: number | null }[];
  best_hours: { slot: string; posts: number; avg_interactions: number | null }[]; monthly: { month: string; posts: number; interactions: number | null }[]; sample_captions?: string[]; bio?: string; span_days?: number | null;
};
export type SocialOut = { accounts: SocialAccount[]; league: Record<string, unknown>[]; brands: { brand: string; is_brand: boolean; platforms_read: number; followers_total: number | null; posts_sampled: number; avg_engagement_rate: number | null; posts_per_week_all: number | null }[]; platforms: string[] };
export type MarketOut = { listings: Record<string, unknown>[]; reviews: Record<string, unknown>[]; ads: Record<string, unknown>[]; mentions: Record<string, unknown>[] };

export const nf = (n: unknown, d = 0): string => { const v = asNum(n); return v == null ? "—" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: d }).format(v); };
export const short = (n: unknown): string => { const v = asNum(n); return v == null ? "—" : new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(v); };
export const pc = (n: unknown, d = 1): string => { const v = asNum(n); return v == null ? "—" : `${(v * 100).toFixed(d)}%`; };
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** The scan without its bulk — what is stored on the agent's output. */
export function slimScan(s: Scan): Scan {
  return { ...s, text_pack: (s.text_pack ?? "").slice(0, 6000), corpus: (s.corpus ?? "").slice(0, 24000), narrative: s.narrative ? { ...s.narrative, headlines: s.narrative.headlines.slice(0, 30), top_terms: s.narrative.top_terms.slice(0, 50) } : s.narrative };
}

export const kpi = (label: string, value: string, sub?: string, tone?: "good" | "warn" | "bad" | "info") => ({ label, value, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}) });

export function techBlocks(name: string, s: Scan): Block[] {
  const t = s.tech;
  if (!t?.checks?.length) return [];
  const bad = t.checks.filter((c) => c.status === "fail" || c.status === "warn");
  return [{ type: "table", title: `${name} — technical checks that did not pass (${bad.length} of ${t.checks.length})`, note: t.basis, columns: ["Area", "Check", "Result", "Measured", "Why it matters"],
    rows: bad.map((c) => [c.area, c.check, c.status === "fail" ? "Fail" : "Warning", String(c.value ?? "—"), c.note || ""]) }];
}

export function socialBlocks(title: string, accounts: SocialAccount[]): Block[] {
  if (!accounts.length) return [];
  const out: Block[] = [{ type: "table", title, note: "Read through platform-specific crawlers. Engagement rate = median interactions per post ÷ followers. Posts per week is measured over the span the sampled posts cover.",
    columns: ["Brand", "Platform", "Followers", "Posts read", "Posts / week", "Median interactions", "Engagement rate", "Avg views", "Last post"],
    rows: accounts.map((a) => [a.brand, cap(a.platform), nf(a.followers), a.posts_sampled, a.posts_per_week ?? "—", nf(a.median_interactions), pc(a.engagement_rate, 2), a.avg_views == null ? "—" : short(a.avg_views), a.last_post ?? "—"]) }];
  const withF = accounts.filter((a) => a.followers != null);
  if (withF.length > 1) out.push({ type: "chart", title: "Followers by platform", spec: { type: "hbar", data: withF.map((a) => ({ name: `${a.brand} · ${cap(a.platform)}`, followers: a.followers })), x: "name", series: [{ key: "followers", label: "Followers" }] } });
  return out;
}

export function socialMd(accounts: SocialAccount[]): string {
  if (!accounts.length) return "";
  let md = mdTable(["Brand", "Platform", "Followers", "Posts read", "Posts / week", "Median interactions / post", "Engagement rate", "Avg views", "Last post"],
    accounts.map((a) => [a.brand, cap(a.platform), nf(a.followers), a.posts_sampled, a.posts_per_week, nf(a.median_interactions), pc(a.engagement_rate, 2), a.avg_views == null ? null : short(a.avg_views), a.last_post]));
  for (const a of accounts.filter((x) => x.is_brand && x.posts_sampled >= 3)) {
    md += `\n**${a.brand} on ${cap(a.platform)}** — formats: ${a.formats.map((f) => `${f.format} ${pc(f.share, 0)} (avg ${nf(f.avg_interactions)} interactions)`).join("; ") || "—"}.`;
    if (a.themes.length) md += ` Recurring caption themes: ${a.themes.slice(0, 8).map((t) => t.text).join(", ")}.`;
    if (a.top_posts[0]) md += ` Best post read: “${a.top_posts[0].text.slice(0, 140)}” (${nf(a.top_posts[0].interactions)} interactions, ${a.top_posts[0].type}).`;
    md += "\n";
  }
  return md;
}

/** A compact, model-ready view of one social account (no URLs, capped lists). */
export const socialBrief = (a: SocialAccount) => ({
  platform: a.platform, followers: a.followers, posts_read: a.posts_sampled, span_days: a.span_days ?? null, posts_per_week: a.posts_per_week, median_interactions: a.median_interactions,
  engagement_rate: a.engagement_rate, avg_views: a.avg_views, days_since_last_post: a.days_since_last_post ?? null, caption_words_median: a.caption_words,
  formats: a.formats.slice(0, 5), themes: a.themes.slice(0, 12).map((t) => t.text), hashtags: a.hashtags.slice(0, 8).map((h) => h.tag),
  best_days: a.best_days.filter((d) => d.avg_interactions != null).sort((x, y) => (y.avg_interactions ?? 0) - (x.avg_interactions ?? 0)).slice(0, 3),
  top_posts: a.top_posts.slice(0, 4).map((p) => ({ text: p.text.slice(0, 200), type: p.type, interactions: p.interactions, views: p.views })),
  weakest_posts: (a.weakest_posts ?? []).slice(0, 2).map((p) => ({ text: p.text.slice(0, 140), type: p.type, interactions: p.interactions })),
  recent_captions: (a.sample_captions ?? []).slice(0, 5).map((c) => c.slice(0, 200)),
});

/** A compact, model-ready view of a site scan. */
export const scanBrief = (s: Scan, words = 2500) => ({
  website: s.url, pages_read: s.pages_crawled, home_title: s.home?.title, home_description: s.home?.meta_description, home_h1: s.home?.h1,
  platform: s.site?.cms?.[0]?.name ?? null, words_on_site: s.site?.words_total ?? null, content_by_page_type: s.content?.by_kind?.slice(0, 8), blog_pages: s.content?.blog_pages, blog_titles: s.content?.blog_titles?.slice(0, 12),
  products_seen: asArr(s.products).slice(0, 12), prices_seen: asArr(s.site?.price_band).slice(0, 4), calls_to_action: s.narrative?.ctas?.slice(0, 10), headlines: s.narrative?.headlines?.slice(0, 24),
  claims_made: s.narrative?.claims?.slice(0, 14), most_used_terms: s.narrative?.top_terms?.slice(0, 30).map((t) => `${t.text} (${t.count})`), tone_markers_per_1000_words: s.narrative?.tone?.slice(0, 6),
  readability: s.narrative?.readability, structured_data_types: asArr(s.site?.schema_types).slice(0, 10), measurement_tags: s.site?.tracking, ad_platforms_tagged: s.site?.ad_platforms_tagged,
  technical_score: s.tech?.score ?? null, technical_failures: s.tech?.checks?.filter((c) => c.status !== "pass").map((c) => `${c.check}: ${c.status} (${String(c.value ?? "")})`).slice(0, 14),
  site_copy_excerpt: (s.text_pack ?? "").slice(0, words),
});

export const marketBrief = (m: MarketOut | null | undefined) => m ? ({
  marketplaces: m.listings.map((l) => ({ ...l, top_own: asArr(l.top_own).slice(0, 4) })),
  reviews: m.reviews.map((r) => ({ ...r, distribution: undefined })),
  ads: m.ads.map((a) => ({ ...a, landing_pages: asArr(a.landing_pages).slice(0, 3), sample_copies: asArr(a.sample_copies).slice(0, 4) })),
  community: m.mentions.map((x) => ({ ...x, top_threads: asArr(x.top_threads).slice(0, 4).map((t) => ({ title: asStr(obj(t).title, 140), score: obj(t).score, comments: obj(t).comments })) })),
}) : null;

export function marketBlocks(name: string, m: MarketOut | null | undefined): Block[] {
  if (!m) return [];
  const out: Block[] = [];
  if (m.listings.length) out.push({ type: "table", title: `${name} — marketplace search results`, note: "Share of results = results that are the brand's own listings ÷ results read for the search.", columns: ["Marketplace", "Search", "Results read", "Own listings", "Share", "First own position", "Sponsored (own)", "Weighted rating", "Ratings", "Median price"],
    rows: m.listings.map((l) => [asStr(l.platform), asStr(l.query), nf(l.results_read), nf(l.own_listings), pc(l.share_of_results, 0), l.first_own_position == null ? "—" : nf(l.first_own_position), nf(l.own_sponsored), l.rating_weighted == null ? "—" : nf(l.rating_weighted, 2), nf(l.ratings_total), l.price_median == null ? "—" : `${asStr(l.currency)} ${nf(l.price_median)}`]) });
  if (m.reviews.length) out.push({ type: "table", title: `${name} — reviews`, columns: ["Platform", "Listing", "Overall rating", "Total reviews", "Reviews read", "Share ≤2★ in sample", "Praise", "Complaints"],
    rows: m.reviews.map((r) => [asStr(r.platform), asStr(r.place), r.rating_overall == null ? "—" : nf(r.rating_overall, 1), nf(r.reviews_total), nf(r.reviews_sampled), pc(r.negative_share, 0), asArr(r.praise_terms).slice(0, 5).join(", "), asArr(r.complaint_terms).slice(0, 5).join(", ")]) });
  if (m.ads.length) out.push({ type: "table", title: `${name} — paid creatives found in the public ad libraries`, columns: ["Library", "Ads read", "Distinct copies", "Formats", "Calls to action", "Oldest still running", "Themes"],
    rows: m.ads.map((a) => [asStr(a.platform), nf(a.ads_read), nf(a.unique_copies), asArr(a.formats).map((f) => `${asStr(obj(f).format)} ${nf(obj(f).ads)}`).join(", "), asArr(a.ctas).map((f) => asStr(obj(f).cta)).slice(0, 3).join(", "), asStr(a.oldest_running) || "—", asArr(a.themes).slice(0, 6).join(", ")]) });
  if (m.mentions.length) out.push({ type: "table", title: `${name} — community conversations`, note: "Sentiment balance is a word-count signal (positive vs negative words), from −1 to +1 — not a classifier.", columns: ["Platform", "Posts read", "Mention the brand", "Sentiment balance", "Communities", "Themes"],
    rows: m.mentions.map((x) => [asStr(x.platform), nf(x.results_read), nf(x.mentions), x.sentiment_balance == null ? "—" : nf(x.sentiment_balance, 2), asArr(x.communities).map((c) => asStr(obj(c).community)).slice(0, 4).join(", "), asArr(x.themes).slice(0, 6).join(", ")]) });
  return out;
}

export function blocksMd(blocks: Block[]): string {
  let md = "";
  for (const b of blocks) {
    if (b.type === "table" && b.rows.length) md += `\n**${b.title}**\n\n${mdTable(b.columns, b.rows)}${b.note ? `\n_${b.note}_\n` : ""}`;
    if (b.type === "list" && b.items.length) md += `\n**${b.title}**\n\n${b.items.map((i) => `- ${i}`).join("\n")}\n`;
    if (b.type === "cloud" && b.words.length) md += `\n**${b.title}** — ${b.words.slice(0, 30).map((w) => w.text).join(", ")}\n`;
  }
  return md;
}

/** Pull the sentences of a JSON reply out safely. */
export const sList = (v: unknown, max = 10, each = 500): string[] => asArr(v).map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? Object.values(x as Record<string, unknown>).filter((y) => typeof y === "string").join(" — ") : "")).map((s) => s.trim().slice(0, each)).filter(Boolean).slice(0, max);
