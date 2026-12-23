import type { AdRow, CommentRow, PostRow, SeoRow, SerpRow } from "./store";
import type { Entity } from "./util";

/**
 * Actor / API answers → store rows. Pure functions, written defensively: every field is read from several possible
 * names and anything unreadable is left empty (never guessed).
 *
 * UNVERIFIED AGAINST A LIVE RUN. The field names follow the actors' public READMEs and input schemas read on
 * 26 Nov 2026 (automation-lab/facebook-ads-library, silva95gustavo/google-ads-scraper, apify/facebook-posts-scraper,
 * apify/facebook-comments-scraper, and the fallbacks apify/facebook-ads-scraper, scrapesage/google-ads-transparency-scraper).
 * No actor was run while this was written. `normalisedShare` is the after-the-fact canary that catches a shape change.
 */
type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (...vs: unknown[]): string => { for (const v of vs) { if (typeof v === "string" && v.trim()) return v.trim(); if (typeof v === "number" && Number.isFinite(v)) return String(v); } return ""; };
const num = (...vs: unknown[]): number | null => { for (const v of vs) { if (typeof v === "number" && Number.isFinite(v)) return v; if (typeof v === "string" && v.trim() && Number.isFinite(Number(v.replace(/,/g, "")))) return Number(v.replace(/,/g, "")); } return null; };
const strs = (v: unknown): string[] => arr(v).map((x) => (typeof x === "string" ? x : str(rec(x).url, rec(x).original_image_url, rec(x).video_hd_url, rec(x).video_sd_url, rec(x).name))).filter(Boolean);

/** Any date-ish value → YYYY-MM-DD, or null. Unix seconds and milliseconds are both understood. */
export function day(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) { const d = new Date(v < 1e11 ? v * 1000 : v); return isNaN(+d) ? null : d.toISOString().slice(0, 10); }
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    if (/^\d{9,13}$/.test(v)) return day(Number(v));
    const d = new Date(v);
    return isNaN(+d) ? null : d.toISOString().slice(0, 10);
  }
  return null;
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const sld = (domain: string) => norm(domain.split(".").slice(0, -1).join(".") || domain).replace(/^www/, "");

/**
 * Which of the audit's brands an item belongs to. A keyword search of an ad library also returns dealers, resellers
 * and publishers that merely mention the name — an item is kept only when its advertiser page or its landing domain
 * matches one brand, and unambiguously.
 */
export function matchEntity(item: { names: string[]; urls: string[] }, entities: Entity[]): Entity | null {
  let best: Entity | null = null, bestScore = 0, tie = false;
  const names = item.names.map(norm).filter(Boolean);
  const urls = item.urls.map((u) => u.toLowerCase());
  for (const e of entities) {
    let s = 0;
    const full = norm(e.name), first = norm(e.name.split(/\s+/)[0] ?? ""), dom = e.domain ? sld(e.domain) : "";
    if (e.domain && urls.some((u) => u.includes(e.domain))) s = Math.max(s, 3);
    if (full && names.some((n) => n.includes(full) || (n.length >= 4 && full.includes(n)))) s = Math.max(s, 2);
    if (dom && dom.length >= 4 && names.some((n) => n.includes(dom))) s = Math.max(s, 2);
    if (first.length >= 4 && names.some((n) => n.startsWith(first))) s = Math.max(s, 1);
    if (s > bestScore) { best = e; bestScore = s; tie = false; } else if (s && s === bestScore) tie = true;
  }
  return bestScore > 0 && !tie ? best : null;
}

/**
 * A competitor named in the brief can be a MODEL, not an advertiser ("TVS Ronin", "Honda 350"): its ads run from the
 * maker's page beside every other model. The words of the competitor's name that the advertiser's own name does not
 * carry are the model words, and an ad from that advertiser belongs to this competitor only if its copy or landing
 * address mentions them. "Royal Enfield" on the page "Royal Enfield" → nothing to check; "TVS Ronin" on
 * "TVS Motor Company" → ["ronin"]. A page that carries none of the name is simply called something else → [].
 */
const NAME_STOP = new Set(["the", "and", "pvt", "ltd", "inc", "india", "motor", "motors", "motorcycle", "motorcycles", "bikes", "company", "official", "limited", "group"]);
export function modelWords(entityName: string, advertiserName: string): string[] {
  const toks = entityName.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !NAME_STOP.has(t));
  const adv = norm(advertiserName);
  if (!toks.length || !adv) return [];
  const missing = toks.filter((t) => !adv.includes(t));
  return missing.length < toks.length ? missing : [];
}
/**
 * Is this advertiser Page the brand's own? Yes when every word of the Page's name (ignoring "India", "Official",
 * "Motor Company" and the like) belongs to the brand's name or its web address. "Royal Enfield India" → yes;
 * "Royal Enfield Pune - Brahma Motors" → no: a dealer.
 */
export function isOwnPage(e: Entity, pageName: string): boolean {
  const words = pageName.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !NAME_STOP.has(t));
  if (!words.length) return false;
  const pool = norm(e.name) + " " + (e.domain ? sld(e.domain) : "");
  return words.every((w) => pool.includes(w));
}
const mentionsAll = (words: string[], ...texts: string[]) => { const t = norm(texts.join(" ")); return words.every((w) => t.includes(w)); };

const META_FORMAT: Record<string, string> = { image: "image", image_and_meme: "image", meme: "image", video: "video", carousel: "carousel", dco: "carousel", dpa: "carousel", multi_images: "carousel", multi_videos: "video", multi_medias: "carousel", event: "image", text: "text" };

/** automation-lab/facebook-ads-library (camelCase) and apify/facebook-ads-scraper (snake_case with a `snapshot`). */
export function metaAd(item: unknown, entities: Entity[], today: string): (AdRow & { page_url: string }) | null {
  const it = rec(item), snap = rec(it.snapshot), body = rec(snap.body);
  const ad_id = str(it.adArchiveId, it.adArchiveID, it.ad_archive_id, it.adId, it.id);
  if (!ad_id) return null;
  const pageName = str(it.pageName, it.page_name, snap.page_name), pageUrl = str(it.pageUrl, it.page_url, snap.page_profile_uri);
  const link = str(it.linkUrl, snap.link_url, it.link_url), caption = str(it.linkCaption, snap.caption);
  const e = matchEntity({ names: [pageName], urls: [link, caption, pageUrl] }, entities);
  if (!e) return null;
  const cards0 = rec(arr(snap.cards)[0]);
  if (!e.is_brand) {
    const words = modelWords(e.name, pageName);
    if (words.length && !mentionsAll(words, str(it.title, snap.title, cards0.title), str(it.bodyText, body.text, it.body, cards0.body), str(it.linkDescription, snap.link_description), link, caption)) return null;
  }
  const details = rec(it.adDetails), advertiser = rec(details.advertiser);
  // Same advertiser name as the brand, or its own site as the landing address → its own page; otherwise a dealer, regional or partner page.
  const own = isOwnPage(e, pageName);
  const active = typeof it.isActive === "boolean" ? it.isActive : typeof it.is_active === "boolean" ? it.is_active : null;
  const first = day(it.startDate ?? it.start_date ?? it.startDateFormatted ?? it.start_date_formatted);
  const end = day(it.endDate ?? it.end_date ?? it.endDateFormatted ?? it.end_date_formatted);
  const fmt = str(it.displayFormat, snap.display_format, it.display_format, it.mediaType).toLowerCase();
  const cards = arr(snap.cards);
  return {
    competitor_key: e.key, competitor: e.name, platform: "meta", ad_id, first_seen: first, last_seen: active === false ? end ?? null : today, active,
    format: META_FORMAT[fmt] ?? (strs(it.videoUrls).length || arr(snap.videos).length ? "video" : cards.length > 1 ? "carousel" : strs(it.imageUrls).length || arr(snap.images).length ? "image" : fmt),
    placements: strs(it.platforms ?? it.publisher_platform ?? it.publisherPlatform).map((p) => p.toLowerCase()),
    headline: str(it.title, snap.title, rec(cards[0]).title), body: str(it.bodyText, body.text, it.body, rec(cards[0]).body, it.linkDescription, snap.link_description),
    cta: str(it.ctaText, snap.cta_text, it.cta_text), landing_url: link, media_urls: [...strs(it.imageUrls), ...strs(snap.images), ...strs(it.videoPreviewUrls), ...strs(it.videoUrls), ...strs(snap.videos)],
    regions: strs(it.reachedCountries ?? it.countries).length ? strs(it.reachedCountries ?? it.countries) : [], page_url: pageUrl,
    raw: {
      page_name: pageName, page_id: str(it.pageId, it.page_id), page_url: pageUrl, page_role: own ? "own" : "other", page_likes: num(it.pageLikeCount, snap.page_like_count), library_url: str(it.adLibraryUrl, it.url),
      collation_count: num(it.collationCount, it.collation_count), collation_id: str(it.collationId, it.collation_id), cards: num(it.cardsCount) ?? cards.length, cta_type: str(it.ctaType, snap.cta_type, it.cta_type),
      instagram: str(advertiser.instagramUsername), instagram_followers: num(advertiser.instagramFollowers), page_alias: str(advertiser.pageAlias),
      targeting: Object.keys(details).length ? { locations: arr(details.targetedLocations).slice(0, 12), gender: str(details.targetedGender), age_min: num(details.targetedAgeMin), age_max: num(details.targetedAgeMax), eu_reach: num(details.euTotalReach) } : null,
    },
  };
}

/** silva95gustavo/google-ads-scraper and scrapesage/google-ads-transparency-scraper. An ad last shown within 3 days counts as running. */
export function googleAd(item: unknown, entities: Entity[], today: string): AdRow | null {
  const it = rec(item);
  const ad_id = str(it.creativeId, it.creative_id, it.adId, it.id);
  if (!ad_id) return null;
  const advertiser = str(it.advertiserName, it.advertiser_name, rec(it.advertiser).name);
  const variations = arr(it.variations ?? it.creativeVariations ?? it.creatives).map(rec);
  const v0 = variations[0] ?? {};
  const landing = str(it.destinationUrl, it.clickUrl, it.landingPage, it.domain, v0.clickUrl, v0.destinationUrl, v0.displayUrl, it.displayUrl);
  const e = matchEntity({ names: [advertiser], urls: [landing, str(it.startUrl), str(it.searchedDomain, it.queryDomain, it.query), str(it.domain)] }, entities);
  if (!e) return null;
  if (!e.is_brand) {
    const words = modelWords(e.name, advertiser);
    if (words.length && !mentionsAll(words, landing, ...variations.flatMap((v) => [str(v.headline, v.title), str(v.description, v.body, v.text), str(v.clickUrl, v.destinationUrl, v.displayUrl)]))) return null;
  }
  const first = day(it.firstShown ?? it.first_shown ?? it.firstShownDate), last = day(it.lastShown ?? it.last_shown ?? it.lastShownDate);
  const regionStats = arr(it.regionStats ?? it.regions ?? it.regionsShown).map(rec);
  const surfaces = new Set<string>();
  for (const r of regionStats) for (const s of arr(r.surfaceServingStats).map(rec)) { const c = str(s.surfaceCode, s.surfaceName).toLowerCase(); if (c) surfaces.add(c); }
  for (const p of strs(it.platforms)) surfaces.add(p.toLowerCase());
  const active = last ? (+new Date(today) - +new Date(last)) / 864e5 <= 3 : null;
  return {
    competitor_key: e.key, competitor: e.name, platform: "google", ad_id, first_seen: first, last_seen: last, active,
    format: str(it.format, it.adFormat, it.creativeFormat).toLowerCase(), placements: [...surfaces],
    headline: str(it.headline, it.title, v0.headline, v0.title), body: str(it.description, it.text, it.body, v0.description, v0.body, it.ocrText),
    cta: str(it.cta, v0.cta), landing_url: landing, media_urls: [str(it.previewUrl), str(it.imageUrl, v0.imageUrl), str(it.videoUrl, v0.videoUrl)].filter(Boolean),
    regions: regionStats.map((r) => str(r.regionCode, r.code)).filter(Boolean).slice(0, 20),
    raw: { advertiser, advertiser_id: str(it.advertiserId, it.advertiser_id), library_url: str(it.adLibraryUrl, it.url), served_days: num(it.numServedDays) },
  };
}

/** apify/facebook-posts-scraper. The page a post belongs to is known from the start URL it was asked for. */
export function fbPost(item: unknown, byPage: Map<string, Entity>): PostRow | null {
  const it = rec(item);
  const post_id = str(it.postId, it.post_id, it.id);
  const page = str(it.facebookUrl, it.pageUrl, it.inputUrl).toLowerCase().replace(/\/+$/, "");
  const e = byPage.get(page) ?? [...byPage.entries()].find(([u]) => page && (page.startsWith(u) || u.startsWith(page)))?.[1];
  if (!post_id || !e) return null;
  const media = rec(arr(it.media)[0]);
  const isVideo = it.isVideo === true || /video/i.test(str(media.__typename, media.type)) || num(it.viewsCount, it.videoViewCount) != null;
  return {
    competitor_key: e.key, competitor: e.name, platform: "facebook", post_id, date: day(it.time ?? it.timestamp ?? it.date), post_type: isVideo ? "video" : arr(it.media).length ? "image" : str(it.link) ? "link" : "status",
    text: str(it.text, it.message), url: str(it.url, it.topLevelUrl, it.postUrl), likes: num(it.likes, it.likesCount, it.reactionsCount, rec(it.reactions).total), comments: num(it.comments, it.commentsCount), shares: num(it.shares, it.sharesCount),
    views: num(it.viewsCount, it.videoViewCount), followers: num(it.pageFollowers, rec(it.user).followers), raw: null,
  };
}
export function fbComment(item: unknown, byPostUrl: Map<string, { key: string; post_id: string }>): CommentRow | null {
  const it = rec(item);
  const comment_id = str(it.commentId, it.id), text = str(it.text, it.message);
  const url = str(it.facebookUrl, it.postUrl, it.inputUrl).replace(/\?.*$/, "");
  const p = byPostUrl.get(url) ?? [...byPostUrl.entries()].find(([u]) => url && (url.startsWith(u) || u.startsWith(url)))?.[1];
  if (!comment_id || !text || !p) return null;
  return { competitor_key: p.key, platform: "facebook", post_id: p.post_id, comment_id, date: day(it.date ?? it.createdAt ?? it.timestamp), text };
}

/** The after-the-fact canary: the share of returned items that carry an id this code can read. */
export function normalisedShare(items: unknown[], idKeys: string[]): number | null {
  if (!items.length) return null;
  return items.filter((x) => idKeys.some((k) => str(rec(x)[k]))).length / items.length;
}

/** DataForSEO Labs historical_rank_overview → one row per month. */
export function dfsHistory(result: unknown[], e: Entity, geo: string): SeoRow[] {
  const out: SeoRow[] = [];
  for (const r of result.map(rec))
    for (const it of arr(r.items).map(rec)) {
      const y = num(it.year), m = num(it.month), o = rec(rec(it.metrics).organic);
      if (!y || !m) continue;
      const p1 = num(o.pos_1) ?? 0, p23 = num(o.pos_2_3) ?? 0, p410 = num(o.pos_4_10) ?? 0;
      out.push({ competitor_key: e.key, domain: e.domain, geo, month: `${y}-${String(m).padStart(2, "0")}-01`, source: "dataforseo", est_traffic: num(o.etv), keywords: num(o.count), top3: p1 + p23, top10: p1 + p23 + p410 });
    }
  return out;
}
/** DataForSEO Labs ranked_keywords → search-result rows for one domain. */
export function dfsRanked(result: unknown[], e: Entity, geo: string, date: string): SerpRow[] {
  const out: SerpRow[] = [];
  for (const r of result.map(rec))
    for (const it of arr(r.items).map(rec)) {
      const kd = rec(it.keyword_data), serp = rec(rec(it.ranked_serp_element).serp_item);
      const keyword = str(kd.keyword), position = num(serp.rank_absolute, serp.rank_group);
      if (!keyword || position == null) continue;
      out.push({ keyword, geo, date, domain: e.domain, position: Math.round(position), url: str(serp.url), volume: num(rec(kd.keyword_info).search_volume) });
    }
  return out;
}
