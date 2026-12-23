import "server-only";
import { sys } from "../db";
import type { Campaign } from "../campaigns";
import { DEPTHS } from "@/lib/audit";
import { BRAND_GOOGLE_ADS, BRAND_META_ADS, type RunCaps } from "../providers/plan";
import { freshPulls } from "./cache";
import { seedDemoFor } from "./demo";
import { procureLive, type ProcureCtx, type Procured, type PullLine } from "./pull";
import { entitiesFor, KIND_LABEL, type Entity, type PullKind } from "./util";

export { cacheState } from "./cache";
export { entitiesFor, categoryKey, KIND_LABEL } from "./util";
export type { Procured, PullLine } from "./pull";

/**
 * The shared market stores as one audit sees them: the brief's competitors (as many as the run's depth allows), the
 * newest ads first and no more per competitor than the run's caps, and only rows of the audit's own kind — a demo
 * audit reads demo rows, a real audit never does.
 */
export type MarketAd = { id: number; competitor_key: string; competitor: string; platform: string; ad_id: string; first_seen: string | null; last_seen: string | null; active: boolean | null; format: string; placements: string[]; headline: string; body: string; cta: string;
  landing_url: string; theme: string | null; offer: string | null; hook: string | null; tone: string | null; tag_method: string | null; tag_confidence: number | null; source: string; pulled_at: string };
export type MarketPost = { competitor_key: string; competitor: string; platform: string; post_id: string; date: string | null; post_type: string; text: string; url: string; likes: number | null; comments: number | null; shares: number | null; views: number | null; followers: number | null; source: string };

type CapsLike = Pick<RunCaps, "competitors" | "meta_ads_each" | "google_ads_each" | "fb_posts_each" | "comments">;
export const capsOf = (c: Campaign, caps?: CapsLike): CapsLike => caps ?? { competitors: Math.min(c.competitors.length, DEPTHS[c.depth].competitors), meta_ads_each: DEPTHS[c.depth].meta_ads_each, google_ads_each: DEPTHS[c.depth].google_ads_each, fb_posts_each: DEPTHS[c.depth].fb_posts_each, comments: DEPTHS[c.depth].comments };

/** The ads of these brands, capped per brand and platform (the brand's own footprint has its own small caps). `$1` keys, `$2` is_demo, `$3` brand key, `$4..$7` caps. */
export const ADS_SQL = (cols: string) => `select ${cols} from (
  select a.*, row_number() over (partition by competitor_key, platform order by active desc nulls last, first_seen desc nulls last, id) rn
    from market_ads a where competitor_key = any($1::text[]) and is_demo = $2) a
  where rn <= case when competitor_key = $3 then (case when platform = 'meta' then $6::int else $7::int end) else (case when platform = 'meta' then $4::int else $5::int end) end`;
export const adsParams = (keys: string[], isDemo: boolean, brandKey: string, caps: CapsLike) => [keys, isDemo, brandKey, // Meta is stored from a keyword search plus up to three Pages (each once more when split by media type): several reads per brand.
  Math.max(1, caps.meta_ads_each) * META_STORED, Math.max(1, caps.google_ads_each), BRAND_META_ADS * META_STORED, BRAND_GOOGLE_ADS];
const META_STORED = 8;
/** Posts from the last six months. Facebook page posts are a Deep-run extra; Instagram and YouTube are free at every depth. `$1` keys, `$2` is_demo, `$3` include Facebook. */
export const POSTS_SQL = (cols: string) => `select ${cols} from market_posts p where competitor_key = any($1::text[]) and is_demo = $2 and (platform <> 'facebook' or $3::boolean) and (date is null or date >= current_date - 200)`;

export async function marketFor(campaign: Campaign, caps?: CapsLike): Promise<{ entities: Entity[]; ads: MarketAd[]; posts: MarketPost[]; seo: Record<string, unknown>[]; serp: Record<string, unknown>[]; comments: Record<string, unknown>[]; pulls: Record<string, unknown>[] }> {
  const cp = capsOf(campaign, caps);
  const { brand, competitors } = entitiesFor(campaign, cp.competitors);
  const entities = [brand, ...competitors], keys = entities.map((e) => e.key), demo = !!campaign.is_demo;
  const domains = entities.map((e) => e.domain).filter(Boolean);
  const [ads, posts, seo, serp, comments, pulls] = await Promise.all([
    sys<MarketAd>(ADS_SQL(`id::int id, competitor_key, competitor, platform, ad_id, to_char(first_seen,'YYYY-MM-DD') first_seen, to_char(last_seen,'YYYY-MM-DD') last_seen, active, format, placements, headline, body, cta, landing_url, theme, offer, hook, tone, tag_method, tag_confidence, source, pulled_at`), adsParams(keys, demo, brand.key, cp)),
    sys<MarketPost>(POSTS_SQL(`competitor_key, competitor, platform, post_id, to_char(date,'YYYY-MM-DD') date, post_type, text, url, likes, comments, shares, views, followers, source`), [keys, demo, cp.fb_posts_each > 0]),
    sys(`select competitor_key, domain, geo, to_char(month,'YYYY-MM-DD') as month, source, est_traffic, keywords, top3, top10 from market_seo where competitor_key = any($1::text[]) and is_demo = $2 order by month`, [keys, demo]),
    sys(`select keyword, geo, to_char(date,'YYYY-MM-DD') date, domain, position, url, volume from market_serp where domain = any($1::text[]) and is_demo = $2 and date = (select max(date) from market_serp where domain = any($1::text[]) and is_demo = $2)`, [domains, demo]),
    cp.comments > 0 ? sys(`select competitor_key, platform, post_id, comment_id, to_char(date,'YYYY-MM-DD') date, text, sentiment, sentiment_method from market_comments where competitor_key = any($1::text[]) and is_demo = $2 order by id limit $3::int`, [keys, demo, Math.max(cp.comments, 1) * 4]) : Promise.resolve([]),
    sys(`select distinct on (competitor_key, kind) competitor_key, kind, pulled_at, items, cost_usd, source, ok, note from market_pulls where competitor_key = any($1::text[]) and (source like 'demo%') = $2 order by competitor_key, kind, pulled_at desc`, [keys, demo]),
  ]);
  return { entities, ads, posts, seo, serp, comments, pulls };
}

/** S3: fill the shared stores for this audit. A real brand goes to the providers; the demo brand reads the demo world. */
export async function procure(c: ProcureCtx): Promise<Procured> {
  if (!c.campaign.is_demo) return procureLive(c);
  const { brand, competitors } = entitiesFor(c.campaign, c.caps.competitors);
  const all = [brand, ...competitors], keys = all.map((e) => e.key);
  let fresh = await freshPulls(keys, true);
  const missing = all.filter((e) => !fresh.get("meta_ads")?.has(e.key) || !fresh.get("google_ads")?.has(e.key) || !fresh.get("seo")?.has(e.key));
  const pulledNow = new Set<string>();
  if (missing.length) {
    c.log(`Demo brand: no provider is called. ${missing.length} brand(s) are not fresh in the demo store — building them from the demo world (pam.demomarket).`);
    await seedDemoFor(c.campaign, c.log);
    for (const e of missing) pulledNow.add(e.key);
    fresh = await freshPulls(keys, true);
  } else c.log("Demo brand: no provider is called. Every competitor is fresh in the shared demo store (7-day cache) — nothing is pulled again.");
  const kinds: PullKind[] = ["meta_ads", "google_ads", "ig_posts", "youtube", ...(c.caps.fb_posts_each > 0 ? (["fb_posts"] as PullKind[]) : []), ...(c.caps.comments > 0 ? (["fb_comments"] as PullKind[]) : []), "seo"];
  const out: Procured = { pulls: [], brand_footprint: { meta_ads: 0, google_ads: 0, source: "demo world" }, cache_hits: 0, partial: false, canary: { ok: true, note: "Not run for the demo brand — no actor is called." }, seo: { domains: 0, source: "demo world (three synthetic sources)" }, serp: { keywords: 0, date: null }, gaps: [], sources: ["Demo world (pam.demomarket) — synthetic competitor ads, posts, comments and search presence, flagged is_demo"] };
  for (const e of competitors)
    for (const kind of kinds) {
      const f = fresh.get(kind)?.get(e.key);
      const cap = kind === "meta_ads" ? c.caps.meta_ads_each : kind === "google_ads" ? c.caps.google_ads_each : null;
      if (!f) { out.partial = true; out.gaps.push(`${KIND_LABEL[kind]} for ${e.name}: nothing in the demo store.`); out.pulls.push({ competitor: e.name, key: e.key, kind, items: 0, cached: false, cost_usd: 0, ok: false, note: "Nothing in the demo store", source: "demo" }); continue; }
      const cached = !pulledNow.has(e.key);
      if (cached) out.cache_hits++;
      const line: PullLine = { competitor: e.name, key: e.key, kind, items: cap != null ? Math.min(f.items, cap) : f.items, cached, cost_usd: 0, ok: true, source: "demo",
        note: cap != null && f.items > cap ? `This run's depth reads the ${cap} newest ads; the active-ad count is a floor.` : cached ? `Fresh in the shared demo store (built ${f.pulled_at.slice(0, 10)})` : "Built from the demo world" };
      out.pulls.push(line);
    }
  out.brand_footprint = { meta_ads: Math.min(fresh.get("meta_ads")?.get(brand.key)?.items ?? 0, BRAND_META_ADS), google_ads: Math.min(fresh.get("google_ads")?.get(brand.key)?.items ?? 0, BRAND_GOOGLE_ADS), source: "demo world" };
  const domains = all.map((e) => e.domain).filter(Boolean);
  const have = await sys<{ domains: number; keywords: number; date: string | null }>(
    `select (select count(distinct competitor_key)::int from market_seo where competitor_key = any($1::text[]) and is_demo) domains,
            (select count(distinct keyword)::int from market_serp where domain = any($2::text[]) and is_demo) keywords,
            (select to_char(max(date),'YYYY-MM-DD') from market_serp where domain = any($2::text[]) and is_demo) date`, [keys, domains]);
  out.seo.domains = have[0]?.domains ?? 0;
  out.serp = { keywords: have[0]?.keywords ?? 0, date: have[0]?.date ?? null };
  return out;
}
