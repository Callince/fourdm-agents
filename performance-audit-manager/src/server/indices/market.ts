import "server-only";
import { sys, tx } from "../db";
import { brandDomain, competitorDomains, competitorKey, type Campaign } from "../campaigns";
import type { RunCaps } from "../providers/plan";

/**
 * Inputs of the three share-of-voice indices, read from slice D's shared market stores (public data) — through
 * slice D's `marketFor`, or straight from the stores if that reader cannot be loaded. Returns aggregates only; each index that
 * cannot be fed comes back with the reason it will print.
 */
type Ad = { competitor_key: string; first_seen: string | Date | null; last_seen: string | Date | null; active: boolean | null; is_demo?: boolean };
type Post = { competitor_key: string; date: string | Date | null; likes: number | null; comments: number | null; shares: number | null; is_demo?: boolean };
type Serp = { keyword: string; domain: string; position: number; volume: number | null; date?: string | Date | null; is_demo?: boolean };
export type MarketInputs = {
  ad: { brand: number; competitors: Record<string, number>; ads: number } | null;
  social: { brand: number; competitors: Record<string, number>; brand_source: string } | null;
  serp: { keyword: string; domain: string; position: number; volume: number | null }[];
  brand_domain: string; competitor_domains: Record<string, string>;
  reasons: Partial<Record<"ad_sov" | "search_sov" | "social_sov", string>>;
  source: "marketFor" | "stores";
};
const day = (v: string | Date | null | undefined) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const days = (a: string, b: string) => Math.round((+new Date(b + "T00:00:00Z") - +new Date(a + "T00:00:00Z")) / 864e5) + 1;

export async function marketInputs(campaign: Campaign, win: { from: string; to: string }, caps: RunCaps): Promise<MarketInputs> {
  let comps: { name: string; key: string; domain: string }[] = campaign.competitors.slice(0, Math.max(1, caps.competitors)).filter((c) => c.name?.trim()).map((c) => ({ name: c.name, key: competitorKey(c), domain: competitorDomains({ competitors: [c] })[0]?.domain ?? "" }));
  let brandKey = competitorKey({ name: campaign.brand, url: campaign.brand_url });
  const demo = campaign.is_demo;
  let ads: Ad[] = [], posts: Post[] = [], serp: Serp[] = [], source: MarketInputs["source"] = "stores";
  let viaModule = false;
  try {
    // slice D's reader of the shared stores for this audit's brand and competitors
    const mod = (await import("../market/index")) as unknown as { marketFor?: (c: Campaign, caps?: RunCaps) => Promise<{ entities?: { name: string; key: string; domain: string; is_brand: boolean }[]; ads?: Ad[]; posts?: Post[]; serp?: Serp[] }> };
    if (typeof mod.marketFor === "function") {
      const m = await mod.marketFor(campaign, caps);
      ads = Array.isArray(m?.ads) ? m.ads : [];
      posts = Array.isArray(m?.posts) ? m.posts : [];
      serp = Array.isArray(m?.serp) ? m.serp : [];
      const ents = Array.isArray(m?.entities) ? m.entities : [];
      if (ents.some((e) => e.is_brand)) { brandKey = ents.find((e) => e.is_brand)!.key; comps = ents.filter((e) => !e.is_brand).map((e) => ({ name: e.name, key: e.key, domain: e.domain })); }
      viaModule = true;
      source = "marketFor";
    }
  } catch { /* fall through to the stores */ }
  const keyName = new Map(comps.map((c) => [c.key, c.name]));
  const keys = [brandKey, ...keyName.keys()];
  if (!viaModule) {
    ads = await sys<Ad>(`select competitor_key, first_seen, last_seen, active from market_ads where competitor_key = any($1::text[]) and is_demo = $2 limit 20000`, [keys, demo]);
    posts = await sys<Post>(`select competitor_key, date, likes::float8 likes, comments::float8 comments, shares::float8 shares from market_posts where competitor_key = any($1::text[]) and is_demo = $2 and date between $3::date and $4::date limit 20000`, [keys, demo, win.from, win.to]);
    serp = await sys<Serp>(
      `select keyword, domain, position, volume::float8 volume from market_serp where is_demo = $1 and (keyword, geo, date) in (select keyword, geo, max(date) from market_serp where is_demo = $1 group by keyword, geo) and position <= 100 limit 30000`, [demo]);
  }
  ads = ads.filter((a) => a.is_demo == null || a.is_demo === demo);
  posts = posts.filter((p) => p.is_demo == null || p.is_demo === demo);
  serp = serp.filter((s) => s.is_demo == null || s.is_demo === demo);
  const reasons: MarketInputs["reasons"] = {};

  // Ad share of voice: ads live in the window, weighted by the days each ran inside it
  const run = new Map<string, number>();
  for (const a of ads) {
    const first = day(a.first_seen) ?? win.from, last = day(a.last_seen) ?? win.to;
    const from = first > win.from ? first : win.from, to = last < win.to ? last : win.to;
    if (to < from) continue;
    run.set(a.competitor_key, (run.get(a.competitor_key) ?? 0) + days(from, to));
  }
  const compRun = Object.fromEntries([...keyName].filter(([k]) => run.has(k)).map(([k, n]) => [n, run.get(k)!]));
  let ad: MarketInputs["ad"] = null;
  if (!Object.keys(compRun).length) reasons.ad_sov = "no competitor ads are in the market store for this window (S3 has not pulled the ad libraries, or the pull failed) — data needed";
  else if (!run.has(brandKey)) reasons.ad_sov = "the brand's own public ad footprint is not in the market store, so its share of the ad libraries cannot be computed";
  else ad = { brand: run.get(brandKey)!, competitors: compRun, ads: ads.length };

  // Social share of voice: engagements on organic posts in the window; the brand's own from its first-party accounts
  const eng = new Map<string, number>();
  for (const p of posts) {
    const d = day(p.date);
    if (d && (d < win.from || d > win.to)) continue;
    eng.set(p.competitor_key, (eng.get(p.competitor_key) ?? 0) + (Number(p.likes) || 0) + (Number(p.comments) || 0) + (Number(p.shares) || 0));
  }
  const own = await tx([campaign.tenant_id], (q) => q.one<{ e: number | null; n: number }>(
    `select sum(coalesce(likes,0) + coalesce(comments,0) + coalesce(shares,0))::float8 e, count(*)::int n from social_posts where tenant_id = $1 and date between $2::date and $3::date`, [campaign.tenant_id, win.from, win.to]));
  const compEng = Object.fromEntries([...keyName].filter(([k]) => eng.has(k)).map(([k, n]) => [n, eng.get(k)!]));
  let social: MarketInputs["social"] = null;
  const brandEng = own?.n ? own.e ?? 0 : eng.get(brandKey);
  if (!Object.keys(compEng).length) reasons.social_sov = "no competitor posts are in the market store for this window — data needed";
  else if (brandEng == null) reasons.social_sov = "the brand's own organic posts are not connected, so there is nothing to share against the competitors' engagements";
  else social = { brand: brandEng, competitors: compEng, brand_source: own?.n ? "the brand's own accounts (first-party)" : "public posts" };

  const bd = brandDomain(campaign);
  const doms = Object.fromEntries(comps.filter((d) => d.domain).map((d) => [d.domain, d.name]));
  const have = new Set(serp.map((s) => s.domain));
  if (!serp.length) reasons.search_sov = "no tracked-keyword rankings are in the market store (S3 has not pulled the search results) — data needed";
  else if (!bd || !Object.keys(doms).some((d) => have.has(d))) reasons.search_sov = "the tracked-keyword rankings hold none of the named competitors' domains";
  serp = serp.filter((x) => x.domain === bd || x.domain in doms);
  return { ad, social, serp: reasons.search_sov ? [] : serp.map(({ keyword, domain, position, volume }) => ({ keyword, domain, position: Number(position), volume: volume == null ? null : Number(volume) })), brand_domain: bd, competitor_domains: doms, reasons, source };
}
