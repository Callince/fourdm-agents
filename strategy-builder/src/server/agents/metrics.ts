import type { Block } from "@/lib/strategy";
import { asArr, asNum, obj } from "./shared";
import { nf, type MarketOut, type Scan, type SocialAccount } from "./kit";

/** The measured facts one brand (or competitor) is scored on. A metric that was not measured is null — never 0. */
export function metricsOf(e: { scan?: Scan | null; accounts: SocialAccount[]; market?: MarketOut | null; pagespeed?: { mobile: Record<string, number | null> | null } | null; news_items?: number | null }): Record<string, number | null> {
  const acc = e.accounts.filter((a) => a.followers != null || a.posts_sampled > 0);
  const mean = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  const sum = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) : null; };
  const min = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x)); return v.length ? Math.min(...v) : null; };
  const m = e.market;
  const reviews = asArr(m?.reviews).map(obj);
  const best = reviews.filter((r) => asNum(r.rating_overall) != null).sort((a, b) => (asNum(b.reviews_total) ?? 0) - (asNum(a.reviews_total) ?? 0))[0];
  const listings = asArr(m?.listings).map(obj);
  const read = !!e.scan?.pages_crawled;
  return {
    tech_score: read ? e.scan!.tech?.score ?? null : null, pagespeed_mobile: e.pagespeed?.mobile?.performance ?? null,
    site_words: read ? e.scan!.site?.words_total ?? e.scan!.content?.words ?? null : null, blog_pages: read ? e.scan!.content?.blog_pages ?? null : null, pages_crawled: read ? e.scan!.pages_crawled : null,
    followers_total: sum(acc.map((a) => a.followers)), platforms_active: acc.length ? acc.filter((a) => a.posts_sampled > 0 || (a.followers ?? 0) > 0).length : null,
    engagement_rate: mean(acc.map((a) => a.engagement_rate)), median_interactions: mean(acc.map((a) => a.median_interactions)),
    posts_per_week: sum(acc.map((a) => a.posts_per_week)), days_since_last_post: min(acc.map((a) => a.days_since_last_post)),
    rating: best ? asNum(best.rating_overall) : null, ratings_count: best ? asNum(best.reviews_total) : null,
    marketplace_share: mean(listings.map((l) => asNum(l.share_of_results))), marketplace_rating: mean(listings.map((l) => asNum(l.rating_weighted))),
    ads_live: m ? sum(asArr(m.ads).map((a) => asNum(obj(a).ads_read))) : null, news_items: e.news_items ?? null,
  };
}

export type Scored = { name: string; is_brand: boolean; tier?: string | null; score: number | null; coverage: number; rank?: number; of?: number; strongest: string[]; weakest: string[];
  dimensions: { dimension: string; weight: number; score: number | null; metrics: { metric: string; value: number; score: number; basis: string }[] }[] };
export type ScoreOut = { entities: Scored[]; method: string };

export function scoreBlocks(title: string, s: Scored, note: string): Block[] {
  return [{ type: "score", title, score: s.score, note: `${note} Measured on ${Math.round(s.coverage * 100)}% of the score's weight${s.rank ? `; rank ${s.rank} of ${s.of} brands compared` : ""}.`,
    parts: s.dimensions.map((d) => ({ label: d.dimension, score: d.score, note: d.metrics.map((m) => `${m.metric.replace(/_/g, " ")} ${nf(m.value, m.value < 1 ? 4 : m.value < 10 ? 2 : 0)}`).join(" · ") || "not measured" })) }];
}
