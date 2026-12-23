import "server-only";
import { sys } from "../db";
import type { Campaign } from "../campaigns";
import type { CacheState } from "../providers/plan";
import { entitiesFor, FRESH_DAYS, type PullKind } from "./util";

/**
 * The shared competitor cache. A competitor pulled for ANY brand in the last 7 days is fresh for every brand: its
 * Apify and DataForSEO lines cost nothing. Demo pulls (source "demo…") and real pulls never count for each other.
 */
export type Fresh = Map<PullKind, Map<string, { pulled_at: string; items: number; source: string; cost_usd: number | null; note: string }>>;

/** Latest successful pull inside the freshness window, per kind and competitor key. */
/** The version of the ad-library read. Raise it when the read changes and stored pulls must be made again. */
export const ADS_READ = "v2";

export async function freshPulls(keys: string[], isDemo: boolean, days = FRESH_DAYS): Promise<Fresh> {
  const out: Fresh = new Map();
  if (!keys.length) return out;
  const rows = await sys<{ competitor_key: string; kind: PullKind; pulled_at: string; items: number; source: string; cost_usd: number | null; note: string }>(
    `select distinct on (competitor_key, kind) competitor_key, kind, pulled_at, items, source, cost_usd, note
       from market_pulls
      where competitor_key = any($1::text[]) and ok and pulled_at > now() - make_interval(days => $2::int) and (source like 'demo%') = $3
        -- Ad-library pulls made before the page-by-page read (pull.ts ADS_READ) are not fresh: they held one capped keyword search.
        and (kind not in ('meta_ads', 'google_ads') or source like 'demo%' or source like '%#' || $4)
      order by competitor_key, kind, pulled_at desc`, [keys, days, isDemo, ADS_READ]);
  for (const r of rows) {
    if (!out.has(r.kind)) out.set(r.kind, new Map());
    out.get(r.kind)!.set(r.competitor_key, { pulled_at: new Date(r.pulled_at).toISOString(), items: r.items, source: r.source, cost_usd: r.cost_usd, note: r.note });
  }
  return out;
}

/** How many of the audit's competitors are already fresh (< 7 days) in the shared market stores, per pull kind. Read by the cost governor before a run. */
export async function cacheState(campaign: Campaign): Promise<CacheState> {
  const { brand, competitors } = entitiesFor(campaign);
  const fresh = await freshPulls([brand.key, ...competitors.map((c) => c.key)], !!campaign.is_demo);
  const n = (k: PullKind) => competitors.filter((c) => fresh.get(k)?.has(c.key)).length;
  return {
    meta_ads: n("meta_ads"), google_ads: n("google_ads"), fb_posts: n("fb_posts"), fb_comments: n("fb_comments"), seo: n("seo"),
    brand: !!fresh.get("meta_ads")?.has(brand.key) && !!fresh.get("google_ads")?.has(brand.key),
  };
}
