import "server-only";
import { sys } from "../db";
import type { PullKind } from "./util";

/** Writers for the shared market stores. Global tables: written with sys() only, never inside a tenant transaction. */
export type AdRow = {
  competitor_key: string; competitor: string; platform: "meta" | "google"; ad_id: string; first_seen: string | null; last_seen: string | null; active: boolean | null;
  format: string; placements: string[]; headline: string; body: string; cta: string; landing_url: string; media_urls: string[]; regions: string[]; raw?: Record<string, unknown> | null;
};
export type PostRow = { competitor_key: string; competitor: string; platform: "instagram" | "facebook" | "youtube"; post_id: string; date: string | null; post_type: string; text: string; url: string; likes: number | null; comments: number | null; shares: number | null; views: number | null; followers: number | null; raw?: Record<string, unknown> | null };
export type CommentRow = { competitor_key: string; platform: string; post_id: string; comment_id: string; date: string | null; text: string };
export type SeoRow = { competitor_key: string; domain: string; geo: string; month: string; source: string; est_traffic: number | null; keywords: number | null; top3: number | null; top10: number | null };
export type SerpRow = { keyword: string; geo: string; date: string; domain: string; position: number; url: string; volume: number | null };

const chunks = <T,>(rows: T[], n = 1000): T[][] => { const out: T[][] = []; for (let i = 0; i < rows.length; i += n) out.push(rows.slice(i, i + n)); return out; };
const cut = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : "");

export async function upsertAds(rows: AdRow[], source: string, isDemo: boolean): Promise<number> {
  const seen = new Set<string>();
  const clean = rows.filter((r) => r.ad_id && !seen.has(`${r.competitor_key}|${r.platform}|${r.ad_id}`) && seen.add(`${r.competitor_key}|${r.platform}|${r.ad_id}`)).map((r) => ({
    ...r, headline: cut(r.headline, 600), body: cut(r.body, 4000), cta: cut(r.cta, 80), landing_url: cut(r.landing_url, 1000), format: cut(r.format, 40),
    placements: JSON.stringify(r.placements ?? []), media_urls: JSON.stringify((r.media_urls ?? []).slice(0, 4)), regions: JSON.stringify(r.regions ?? []), raw: r.raw ? JSON.stringify(r.raw) : null,
  }));
  for (const part of chunks(clean))
    await sys(
      `insert into market_ads (competitor_key, competitor, platform, ad_id, first_seen, last_seen, active, format, placements, headline, body, cta, landing_url, media_urls, regions, source, is_demo, raw, pulled_at)
       select x.competitor_key, x.competitor, x.platform, x.ad_id, x.first_seen::date, x.last_seen::date, x.active, x.format, x.placements::jsonb, x.headline, x.body, x.cta, x.landing_url, x.media_urls::jsonb, x.regions::jsonb, $2, $3, x.raw::jsonb, now()
         from jsonb_to_recordset($1::jsonb) as x(competitor_key text, competitor text, platform text, ad_id text, first_seen text, last_seen text, active boolean, format text, placements text, headline text, body text, cta text, landing_url text, media_urls text, regions text, raw text)
       on conflict (competitor_key, platform, ad_id) do update set competitor = excluded.competitor, first_seen = least(market_ads.first_seen, excluded.first_seen), last_seen = excluded.last_seen, active = excluded.active,
         format = case when excluded.format <> '' then excluded.format else market_ads.format end, placements = excluded.placements, cta = excluded.cta, landing_url = excluded.landing_url, media_urls = excluded.media_urls,
         regions = excluded.regions, source = excluded.source, raw = excluded.raw, pulled_at = now(),
         -- a creative whose copy changed is tagged again; unchanged copy keeps its tags
         theme = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.theme end,
         offer = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.offer end,
         hook = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.hook end,
         tone = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.tone end,
         tag_method = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.tag_method end,
         tag_confidence = case when market_ads.headline = excluded.headline and market_ads.body = excluded.body then market_ads.tag_confidence end,
         headline = excluded.headline, body = excluded.body
       where market_ads.is_demo = excluded.is_demo`,
      [JSON.stringify(part), source, isDemo]);
  return clean.length;
}

/**
 * Active-only pulls return what is running now. An ad stored as active that a COMPLETE pull (one that did not hit its
 * cap) no longer returns has stopped: it is closed with the date it was last seen. A capped pull proves nothing.
 */
export async function closeMissing(competitorKey: string, platform: "meta" | "google", seenIds: string[], isDemo: boolean) {
  await sys(`update market_ads set active = false, last_seen = coalesce(last_seen, pulled_at::date) where competitor_key = $1 and platform = $2 and is_demo = $4 and active and not (ad_id = any($3::text[]))`, [competitorKey, platform, seenIds, isDemo]);
}

export async function upsertPosts(rows: PostRow[], source: string, isDemo: boolean): Promise<number> {
  const seen = new Set<string>();
  const clean = rows.filter((r) => r.post_id && !seen.has(`${r.competitor_key}|${r.platform}|${r.post_id}`) && seen.add(`${r.competitor_key}|${r.platform}|${r.post_id}`)).map((r) => ({ ...r, text: cut(r.text, 4000), url: cut(r.url, 1000), raw: r.raw ? JSON.stringify(r.raw) : null }));
  for (const part of chunks(clean))
    await sys(
      `insert into market_posts (competitor_key, competitor, platform, post_id, date, post_type, text, url, likes, comments, shares, views, followers, source, is_demo, raw, pulled_at)
       select x.competitor_key, x.competitor, x.platform, x.post_id, x.date::date, x.post_type, x.text, x.url, x.likes, x.comments, x.shares, x.views, x.followers, $2, $3, x.raw::jsonb, now()
         from jsonb_to_recordset($1::jsonb) as x(competitor_key text, competitor text, platform text, post_id text, date text, post_type text, text text, url text, likes float8, comments float8, shares float8, views float8, followers float8, raw text)
       on conflict (competitor_key, platform, post_id) do update set likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, views = excluded.views,
         followers = coalesce(excluded.followers, market_posts.followers), text = excluded.text, url = excluded.url, post_type = excluded.post_type, source = excluded.source, pulled_at = now()
       where market_posts.is_demo = excluded.is_demo`,
      [JSON.stringify(part), source, isDemo]);
  return clean.length;
}

export async function upsertComments(rows: CommentRow[], isDemo: boolean): Promise<number> {
  const seen = new Set<string>();
  const clean = rows.filter((r) => r.comment_id && r.text && !seen.has(`${r.competitor_key}|${r.platform}|${r.comment_id}`) && seen.add(`${r.competitor_key}|${r.platform}|${r.comment_id}`)).map((r) => ({ ...r, text: cut(r.text, 2000) }));
  for (const part of chunks(clean))
    await sys(
      `insert into market_comments (competitor_key, platform, post_id, comment_id, date, text, is_demo, pulled_at)
       select x.competitor_key, x.platform, x.post_id, x.comment_id, x.date::date, x.text, $2, now()
         from jsonb_to_recordset($1::jsonb) as x(competitor_key text, platform text, post_id text, comment_id text, date text, text text)
       on conflict (competitor_key, platform, comment_id) do nothing`,
      [JSON.stringify(part), isDemo]);
  return clean.length;
}

export async function upsertSeo(rows: SeoRow[], isDemo: boolean): Promise<number> {
  const clean = rows.filter((r) => r.competitor_key && r.month && r.source);
  for (const part of chunks(clean))
    await sys(
      `insert into market_seo (competitor_key, domain, geo, month, source, est_traffic, keywords, top3, top10, is_demo, pulled_at)
       select x.competitor_key, x.domain, x.geo, x.month::date, x.source, x.est_traffic, x.keywords, x.top3, x.top10, $2, now()
         from jsonb_to_recordset($1::jsonb) as x(competitor_key text, domain text, geo text, month text, source text, est_traffic float8, keywords float8, top3 float8, top10 float8)
       on conflict (competitor_key, geo, month, source) do update set domain = excluded.domain, est_traffic = excluded.est_traffic, keywords = excluded.keywords, top3 = excluded.top3, top10 = excluded.top10, pulled_at = now()
       where market_seo.is_demo = excluded.is_demo`,
      [JSON.stringify(part), isDemo]);
  return clean.length;
}

/** market_serp has no natural key: a domain's rows for a geography and day are replaced as a set. */
export async function replaceSerp(rows: SerpRow[], isDemo: boolean): Promise<number> {
  const clean = rows.filter((r) => r.keyword && r.domain && Number.isFinite(r.position));
  const sets = new Map<string, { domains: Set<string>; geo: string; date: string }>();
  for (const r of clean) { const k = `${r.geo}|${r.date}`; if (!sets.has(k)) sets.set(k, { domains: new Set(), geo: r.geo, date: r.date }); sets.get(k)!.domains.add(r.domain); }
  for (const s of sets.values()) await sys(`delete from market_serp where geo = $1 and date = $2::date and domain = any($3::text[]) and is_demo = $4`, [s.geo, s.date, [...s.domains], isDemo]);
  for (const part of chunks(clean))
    await sys(
      `insert into market_serp (keyword, geo, date, domain, position, url, volume, is_demo, pulled_at)
       select x.keyword, x.geo, x.date::date, x.domain, x.position, x.url, x.volume, $2, now()
         from jsonb_to_recordset($1::jsonb) as x(keyword text, geo text, date text, domain text, position int, url text, volume float8)`,
      [JSON.stringify(part), isDemo]);
  return clean.length;
}

export async function recordPull(p: { competitor_key: string; kind: PullKind; geo: string; items: number; cost_usd: number | null; source: string; ok: boolean; note?: string; by_tenant: string | null }) {
  await sys(`insert into market_pulls (competitor_key, kind, geo, items, cost_usd, source, ok, note, by_tenant) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [p.competitor_key, p.kind, p.geo, p.items, p.cost_usd, p.source.slice(0, 200), p.ok, (p.note ?? "").slice(0, 500), p.by_tenant]);
}

/** Write the tagging ladder's result back, so a tagged creative is never tagged (or paid for) twice — for any brand. */
export async function writeAdTags(rows: { id: number; theme: string | null; offer: string | null; hook: string | null; tone: string | null; tag_method: string; tag_confidence: number | null }[]) {
  for (const part of chunks(rows, 1500))
    await sys(
      `update market_ads a set theme = x.theme, offer = x.offer, hook = x.hook, tone = x.tone, tag_method = x.tag_method, tag_confidence = x.tag_confidence
         from jsonb_to_recordset($1::jsonb) as x(id bigint, theme text, offer text, hook text, tone text, tag_method text, tag_confidence float8) where a.id = x.id`,
      [JSON.stringify(part)]);
}
export async function writeCommentSentiment(rows: { id: number; sentiment: number | null; sentiment_method: string }[]) {
  for (const part of chunks(rows, 1500))
    await sys(`update market_comments c set sentiment = x.sentiment, sentiment_method = x.sentiment_method from jsonb_to_recordset($1::jsonb) as x(id bigint, sentiment float8, sentiment_method text) where c.id = x.id`, [JSON.stringify(part)]);
}
