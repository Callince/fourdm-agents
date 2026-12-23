import "server-only";
import { sys } from "../db";
import { getCampaign, type Campaign } from "../campaigns";
import { runPy } from "../py";
import { ensureRules } from "../algo";
import { recordPull, replaceSerp, upsertAds, upsertComments, upsertPosts, upsertSeo, type AdRow, type CommentRow, type PostRow, type SeoRow, type SerpRow } from "./store";
import { DEMO_SOURCE, entitiesFor, isoDay } from "./util";
import { fitAndStore } from "./calibrate";

/**
 * The demo brand's market: fills the SHARED stores for the demo brief's competitors (every row flagged is_demo, every
 * pull and search row with a source that starts "demo") and a synthetic calibration panel of 14 other client brands,
 * all from the deterministic `pam.demomarket`. Idempotent: the demo rows for these brands are replaced as a set.
 * Demo rows are never read for a real brand, and never calibrate a real brand's model.
 */
type Built = {
  ads: AdRow[]; posts: PostRow[]; comments: CommentRow[]; seo: SeoRow[]; serp: SerpRow[]; months: string[];
  calibration: { brand_key: string; category_key: string; geo: string; platform: string; month: string; footprint: Record<string, unknown>; truth: number; truth_unit: string }[];
};

export async function seedDemoFor(campaign: Campaign, log: (m: string) => void = () => {}): Promise<{ counts: Record<string, number> }> {
  await ensureRules();
  // The whole brief is seeded (all named competitors), whatever depth a run later uses.
  const { brand, competitors } = entitiesFor(campaign, 50);
  const end = campaign.end_date ?? isoDay(new Date());
  const built = await runPy<Built>("demomarket_build", { brand: { name: brand.name, key: brand.key, domain: brand.domain }, competitors: competitors.map((c) => ({ name: c.name, key: c.key, domain: c.domain })), end }, { timeoutMs: 120_000, onLog: log });
  const keys = [brand.key, ...competitors.map((c) => c.key)];
  const domains = [brand.domain, ...competitors.map((c) => c.domain)].filter(Boolean);
  await sys(`delete from market_ads where is_demo and competitor_key = any($1::text[])`, [keys]);
  await sys(`delete from market_posts where is_demo and competitor_key = any($1::text[])`, [keys]);
  await sys(`delete from market_comments where is_demo and competitor_key = any($1::text[])`, [keys]);
  await sys(`delete from market_seo where is_demo and competitor_key = any($1::text[])`, [keys]);
  await sys(`delete from market_serp where is_demo and domain = any($1::text[])`, [domains]);
  await sys(`delete from market_pulls where source like 'demo%' and competitor_key = any($1::text[])`, [keys]);
  await sys(`delete from calibration_points where is_demo`);

  const counts: Record<string, number> = {};
  counts.market_ads = await upsertAds(built.ads, DEMO_SOURCE, true);
  counts.market_posts = await upsertPosts(built.posts, DEMO_SOURCE, true);
  counts.market_comments = await upsertComments(built.comments, true);
  counts.market_seo = await upsertSeo(built.seo, true);
  counts.market_serp = await replaceSerp(built.serp, true);
  for (let i = 0; i < built.calibration.length; i += 1000)
    await sys(
      `insert into calibration_points (brand_key, category_key, geo, platform, month, footprint, truth, truth_unit, is_demo)
       select x.brand_key, x.category_key, x.geo, x.platform, x.month::date, x.footprint, x.truth, x.truth_unit, true
         from jsonb_to_recordset($1::jsonb) as x(brand_key text, category_key text, geo text, platform text, month text, footprint jsonb, truth float8, truth_unit text)
       on conflict (brand_key, platform, month) do update set footprint = excluded.footprint, truth = excluded.truth, truth_unit = excluded.truth_unit, category_key = excluded.category_key, geo = excluded.geo, is_demo = true, updated_at = now()`,
      [JSON.stringify(built.calibration.slice(i, i + 1000))]);
  counts.calibration_points = built.calibration.length;

  const n = (rows: { competitor_key: string }[], key: string, f: (r: Record<string, unknown>) => boolean = () => true) => rows.filter((r) => r.competitor_key === key && f(r as unknown as Record<string, unknown>)).length;
  for (const e of [brand, ...competitors]) {
    const pulls: [Parameters<typeof recordPull>[0]["kind"], number][] = [
      ["meta_ads", n(built.ads, e.key, (r) => r.platform === "meta")], ["google_ads", n(built.ads, e.key, (r) => r.platform === "google")], ["seo", n(built.seo, e.key)],
      ...(e.is_brand ? [] : ([["ig_posts", n(built.posts, e.key, (r) => r.platform === "instagram")], ["youtube", n(built.posts, e.key, (r) => r.platform === "youtube")],
        ["fb_posts", n(built.posts, e.key, (r) => r.platform === "facebook")], ["fb_comments", n(built.comments, e.key)]] as [Parameters<typeof recordPull>[0]["kind"], number][])),
    ];
    for (const [kind, items] of pulls) await recordPull({ competitor_key: e.key, kind, geo: "IN", items, cost_usd: 0, source: DEMO_SOURCE, ok: true, note: "Demo data derived from the demo world — not a real pull.", by_tenant: null });
  }
  await sys(`analyze market_ads`);
  await sys(`analyze market_posts`);
  // The demo model's first calibration: the baseline later runs measure drift against.
  await sys(`delete from market_models where is_demo`);
  const fit = await fitAndStore(true, "INR", log).catch((e) => { log(`The demo spend model could not be calibrated: ${(e as Error).message}`); return null; });
  if (fit) counts.calibration_brands = fit.n_brands;
  return { counts };
}

/** Called by the demo seeder (src/server/demo) once the demo audit exists. */
export async function seedDemo(tenantId: string, campaignId: string): Promise<{ counts: Record<string, number> }> {
  const campaign = await getCampaign(tenantId, campaignId);
  if (!campaign.is_demo) return { counts: {} };
  return seedDemoFor(campaign);
}
