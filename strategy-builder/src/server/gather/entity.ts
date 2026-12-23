import "server-only";
import type { SocialKey } from "@/lib/strategy";
import { SOCIAL_PLATFORMS } from "@/lib/strategy";
import { hostOf } from "../campaigns";
import { pagespeed, ProviderUnavailable } from "../providers";
import { handleOf, runJob, type Job, type JobResult, type Row } from "./apify";
import { windsorOwned, windsorPlatforms } from "./windsor";

/** A brand or a competitor to be read. */
export type Entity = { name: string; url: string; socials: Partial<Record<SocialKey, string>>; marketplaces: string[]; is_brand: boolean; tier?: string; category?: string };
/** How much to read. 0 switches a source off. */
export type Level = { platforms: SocialKey[]; posts: number; ads: number; reviews: number; listings: number; mentions: number; pagespeed: boolean };

export const LEVELS: Record<"brand_standard" | "brand_deep" | "rival_lead" | "rival_light" | "rival_deep", Level> = {
  brand_standard: { platforms: ["instagram", "facebook", "youtube", "linkedin", "x", "tiktok", "pinterest", "threads"], posts: 30, ads: 20, reviews: 40, listings: 20, mentions: 25, pagespeed: true },
  brand_deep: { platforms: ["instagram", "facebook", "youtube", "linkedin", "x", "tiktok", "pinterest", "threads"], posts: 60, ads: 40, reviews: 80, listings: 40, mentions: 50, pagespeed: true },
  rival_lead: { platforms: ["instagram", "facebook", "youtube", "linkedin"], posts: 12, ads: 10, reviews: 0, listings: 0, mentions: 0, pagespeed: true },
  rival_light: { platforms: ["instagram", "youtube"], posts: 12, ads: 0, reviews: 0, listings: 0, mentions: 0, pagespeed: false },
  rival_deep: { platforms: ["instagram", "facebook", "youtube", "linkedin", "x"], posts: 24, ads: 15, reviews: 20, listings: 0, mentions: 0, pagespeed: true },
};

export type Account = { brand: string; platform: SocialKey; is_brand: boolean; url: string; profile: Row; posts: Row[]; note?: string };
export type Gathered = {
  accounts: Account[];
  listings: { brand: string; platform: string; query: string; items: Row[] }[];
  reviews: { brand: string; platform: string; place?: string; rating_overall?: number | null; reviews_total?: number | null; items: Row[] }[];
  ads: { brand: string; platform: string; items: Row[] }[];
  mentions: { brand: string; platform: string; items: Row[] }[];
  pagespeed: { mobile: Record<string, number | null> | null; field: Record<string, number | null> | null; note?: string } | null;
  sources: string[]; gaps: string[]; spend_usd: number; calls: number;
};

const LABEL = Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p.key, p.label])) as Record<SocialKey, string>;

/**
 * Read one brand's public footprint through the platform crawlers. Different platforms are read at the same time
 * (they are different services); nothing here touches the brand's own website — that is the site scan.
 * A source that cannot be read becomes a line in `gaps` with the reason; it is never filled in.
 */
export async function gatherEntity(tenantId: string, e: Entity, level: Level, country: string, log: (m: string) => void): Promise<Gathered> {
  const g: Gathered = { accounts: [], listings: [], reviews: [], ads: [], mentions: [], pagespeed: null, sources: [], gaps: [], spend_usd: 0, calls: 0 };
  let apifyDown: string | null = null;
  const seen = (r: JobResult, what: string): boolean => {
    g.calls++;
    g.spend_usd += r.est_usd;
    if (r.ok) {
      g.sources.push(`${e.name} · ${what}${r.cached ? " (from cache)" : ""}`);
      return true;
    }
    // One missing or rejected token explains every failure: say it once.
    if (r.reason === "no_key" || r.reason === "rejected" || r.reason === "no_credit" || r.reason === "off" || r.reason === "demo") {
      if (!apifyDown) { apifyDown = r.error ?? "Apify is not available."; g.gaps.push(`${e.name}: platform data was not read — ${apifyDown}`); }
    } else g.gaps.push(`${e.name} · ${what}: not read — ${r.error ?? "the crawler returned nothing"}`);
    return false;
  };
  const run = (job: Job, vars: Parameters<typeof runJob>[2]) => (apifyDown ? Promise.resolve({ job, actor: "", ok: false, profile: null, items: [], cached: false, est_usd: 0, reason: "skip", error: "" } as JobResult) : runJob(tenantId, job, { country, ...vars }));

  const tasks: Promise<void>[] = [];
  const social = async (platform: SocialKey) => {
    const url = e.socials[platform];
    if (!url) return;
    const handle = handleOf(url);
    const acc: Account = { brand: e.name, platform, is_brand: e.is_brand, url, profile: {}, posts: [] };
    const before = g.gaps.length;
    const add = (r: JobResult) => {
      if (r.profile) acc.profile = { ...r.profile, ...Object.fromEntries(Object.entries(acc.profile).filter(([, v]) => v != null)) };
      const have = new Set(acc.posts.map((p) => String(p.url ?? p.id)));
      for (const it of r.items) if (!have.has(String(it.url ?? it.id))) acc.posts.push(it);
    };
    // The brand's OWN account: Windsor.ai first (connected first-party data), the Apify crawler only as the fallback.
    if (e.is_brand && windsorPlatforms(platform)) {
      const w = await windsorOwned(tenantId, platform, e.name, handle, Math.max(level.posts, 12));
      if (w.ok) {
        acc.profile = w.profile; acc.posts = w.items; acc.note = `via Windsor.ai — ${w.account}`;
        g.sources.push(`${e.name} · ${LABEL[platform]} (${w.items.length} posts) — route: Windsor.ai ${w.account}`);
        log(`${e.name} · ${LABEL[platform]}: route Windsor.ai (${w.account}, ${w.items.length} posts)`);
        g.accounts.push(acc);
        return;
      }
      log(`${e.name} · ${LABEL[platform]}: route Apify (Windsor.ai fallback — ${w.reason})`);
    }
    if (platform === "instagram") {
      const p = await run("instagram_profile", { handle });
      if (p.reason === "skip") return;
      if (seen(p, "Instagram profile")) add(p);
      if (level.posts > 12 && p.ok) { const more = await run("instagram_posts", { handle, limit: level.posts }); if (seen(more, `Instagram posts (${more.items.length})`)) { acc.posts = []; add(more); } }
    } else if (platform === "facebook") {
      const [p, posts] = await Promise.all([run("facebook_page", { url }), level.posts > 12 || e.is_brand ? run("facebook_posts", { url, limit: Math.min(level.posts, 30) }) : Promise.resolve(null)]);
      if (p.reason === "skip") return;
      if (seen(p, "Facebook page")) add(p);
      if (posts && seen(posts, `Facebook posts (${posts.items.length})`)) add(posts);
    } else {
      const job: Job = platform === "youtube" ? "youtube_channel" : platform === "linkedin" ? "linkedin_company_posts" : platform === "x" ? "x_posts" : platform === "tiktok" ? "tiktok_profile" : platform === "pinterest" ? "pinterest_profile" : "threads_profile";
      const r = await run(job, { handle, url, limit: platform === "x" ? Math.min(level.posts * 2, 80) : Math.min(level.posts, platform === "youtube" ? 30 : 40) });
      if (r.reason === "skip") return;
      if (seen(r, `${LABEL[platform]} (${r.items.length} posts)`)) add(r);
      else return;
    }
    if (Object.keys(acc.profile).length || acc.posts.length) g.accounts.push(acc);
    // only when the crawler answered and had nothing — a failed call has already been recorded with its reason
    else if (g.gaps.length === before && !apifyDown) g.gaps.push(`${e.name} · ${LABEL[platform]}: the profile returned no public data.`);
  };
  for (const p of level.platforms) tasks.push(social(p));

  const fb = e.socials.facebook;
  if (level.ads > 0) {
    tasks.push((async () => {
      const url = fb ?? `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=${country.toUpperCase()}&q=${encodeURIComponent(e.name)}&search_type=keyword_unordered`;
      const r = await run("meta_ad_library", { url, limit: level.ads });
      if (r.reason === "skip") return;
      if (seen(r, `Meta Ad Library (${r.items.length} active ads)`)) g.ads.push({ brand: e.name, platform: "Meta Ad Library", items: r.items });
    })());
    const host = hostOf(e.url);
    if (host) tasks.push((async () => {
      const r = await run("google_ads_transparency", { url: host, limit: level.ads });
      if (r.reason === "skip") return;
      if (seen(r, `Google Ads Transparency (${r.items.length} ads)`)) g.ads.push({ brand: e.name, platform: "Google Ads Transparency", items: r.items });
    })());
  }
  if (level.listings > 0) {
    const q = `${e.name} ${e.category ?? ""}`.trim();
    tasks.push((async () => {
      const r = await run("amazon_search", { query: q, limit: level.listings, domain: country.toUpperCase() === "IN" ? "amazon.in" : country.toUpperCase() === "GB" ? "amazon.co.uk" : country.toUpperCase() === "AE" ? "amazon.ae" : "amazon.com" });
      if (r.reason === "skip") return;
      if (seen(r, `Amazon search “${q}” (${r.items.length} results)`)) g.listings.push({ brand: e.name, platform: "Amazon", query: q, items: r.items });
    })());
    if (country.toUpperCase() === "IN") tasks.push((async () => {
      const r = await run("flipkart_search", { query: q, limit: level.listings });
      if (r.reason === "skip") return;
      if (seen(r, `Flipkart search “${q}” (${r.items.length} results)`)) g.listings.push({ brand: e.name, platform: "Flipkart", query: q, items: r.items });
    })());
  }
  if (level.reviews > 0) {
    tasks.push((async () => {
      const r = await run("google_maps_reviews", { query: e.name, limit: level.reviews });
      if (r.reason === "skip") return;
      if (seen(r, `Google Maps reviews (${r.items.length})`) && r.profile) g.reviews.push({ brand: e.name, platform: "Google Maps", place: String(r.profile.name ?? ""), rating_overall: typeof r.profile.rating === "number" ? r.profile.rating : null, reviews_total: typeof r.profile.reviews_count === "number" ? r.profile.reviews_count : null, items: r.items });
    })());
    const host = hostOf(e.url);
    if (host) tasks.push((async () => {
      const r = await run("trustpilot_reviews", { url: host, limit: level.reviews });
      if (r.reason === "skip") return;
      if (r.ok && !r.items.length) return; // most Indian brands are simply not on Trustpilot — not a gap worth a line
      if (seen(r, `Trustpilot reviews (${r.items.length})`)) g.reviews.push({ brand: e.name, platform: "Trustpilot", rating_overall: typeof r.profile?.trust_score === "number" ? r.profile.trust_score : null, reviews_total: typeof r.profile?.total_reviews === "number" ? r.profile.total_reviews : null, items: r.items });
    })());
  }
  if (level.mentions > 0) {
    tasks.push((async () => {
      const r = await run("reddit_search", { query: e.name, limit: level.mentions });
      if (r.reason === "skip") return;
      if (seen(r, `Reddit search (${r.items.length} posts)`)) g.mentions.push({ brand: e.name, platform: "Reddit", items: r.items });
    })());
    tasks.push((async () => {
      const r = await run("quora_search", { query: e.name, limit: Math.min(level.mentions, 20) });
      if (r.reason === "skip") return;
      if (seen(r, `Quora search (${r.items.length} questions)`)) g.mentions.push({ brand: e.name, platform: "Quora", items: r.items });
    })());
  }
  if (level.pagespeed && e.url) {
    tasks.push((async () => {
      try {
        const ps = await pagespeed(tenantId, e.url, "mobile");
        g.pagespeed = { mobile: ps.lab, field: ps.field };
        g.sources.push(`${e.name} · PageSpeed Insights (mobile)${ps.cached ? " (from cache)" : ""}`);
      } catch (err) {
        const why = err instanceof ProviderUnavailable ? err.message : (err as Error).message;
        g.pagespeed = { mobile: null, field: null, note: why };
        if (!(err instanceof ProviderUnavailable && (err.reason === "off" || err.reason === "demo"))) g.gaps.push(`${e.name} · page speed: not measured — ${why}`);
      }
    })());
  }
  await Promise.all(tasks);
  if (g.calls) log(`${e.name}: ${g.accounts.length} social account(s), ${g.ads.reduce((s, a) => s + a.items.length, 0)} ads, ${g.listings.reduce((s, a) => s + a.items.length, 0)} marketplace results, ${g.reviews.reduce((s, a) => s + a.items.length, 0)} reviews, ${g.mentions.reduce((s, a) => s + a.items.length, 0)} community posts${g.spend_usd ? ` · about $${g.spend_usd.toFixed(3)} of crawler usage` : ""}`);
  return g;
}

/** Social profile URLs the brief did not give, taken from the links on the brand's own site. */
export function fillSocials(given: Partial<Record<SocialKey, string>>, fromSite: Record<string, string> | null | undefined): Partial<Record<SocialKey, string>> {
  const out: Partial<Record<SocialKey, string>> = { ...given };
  for (const p of SOCIAL_PLATFORMS) {
    const u = fromSite?.[p.key];
    if (!out[p.key] && typeof u === "string" && u && !/\/(share|sharer|intent|login|home)\b/i.test(u)) out[p.key] = u;
  }
  return out;
}
