import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { marketFor } from "@/server/market";

/** Who ran what: the stored public ads of one brand (or all of the audit's brands), newest first. Read-only; rows come from the shared market store. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const { c: cid, key, platform, theme, active } = query(req);
  const c = await activeCampaign(auth.tenantId, cid);
  const m = await marketFor(c);
  const ads = m.ads
    .filter((a) => (!key || a.competitor_key === key) && (!platform || a.platform === platform) && (!theme || a.theme === theme) && (active !== "1" || a.active === true))
    .sort((a, b) => Number(b.active === true) - Number(a.active === true) || (b.first_seen ?? "").localeCompare(a.first_seen ?? ""));
  const themes: Record<string, number> = {};
  for (const a of m.ads) if ((!key || a.competitor_key === key) && a.theme) themes[a.theme] = (themes[a.theme] ?? 0) + 1;
  return {
    total: ads.length, themes,
    ads: ads.slice(0, 60).map((a) => ({ id: a.id, competitor: a.competitor, competitor_key: a.competitor_key, platform: a.platform, ad_id: a.ad_id, first_seen: a.first_seen, last_seen: a.last_seen, active: a.active, format: a.format, placements: a.placements,
      headline: a.headline, body: a.body.slice(0, 400), cta: a.cta, landing_url: a.landing_url, theme: a.theme, offer: a.offer, hook: a.hook, tone: a.tone, tag_method: a.tag_method, tag_confidence: a.tag_confidence, source: a.source })),
    posts: m.posts.filter((p) => !key || p.competitor_key === key).sort((a, b) => (b.likes ?? 0) + (b.comments ?? 0) - ((a.likes ?? 0) + (a.comments ?? 0))).slice(0, 12)
      .map((p) => ({ competitor: p.competitor, platform: p.platform, date: p.date, post_type: p.post_type, text: p.text.slice(0, 220), url: p.url, likes: p.likes, comments: p.comments, shares: p.shares, views: p.views })),
    is_demo: c.is_demo,
  };
});
