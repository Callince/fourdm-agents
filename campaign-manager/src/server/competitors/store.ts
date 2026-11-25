import "server-only";
import { tx } from "../db";

/** competitor_ads access + the brand's own measured costs (the anchor for competitor estimates). */

export type AdRow = {
  competitor: string; platform: string; medium: string; ad_id: string; first_seen: string | null; last_seen: string | null; active: boolean | null;
  format: string; headline: string; body: string; cta: string; landing_url: string; spend_low: number | null; spend_high: number | null;
  impressions_low: number | null; impressions_high: number | null; basis: string; source: string; raw?: unknown;
};

const s = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : v == null ? "" : String(v).slice(0, n));
const f = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const d = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** Replace every stored ad of this campaign with `rows` (one scan = one consistent snapshot). */
export async function replaceCompetitorAds(tenantId: string, campaignId: string, rows: AdRow[]): Promise<number> {
  const clean = rows.filter((r) => r && typeof r.competitor === "string" && r.competitor && typeof r.platform === "string" && r.platform).map((r) => ({
    competitor: s(r.competitor, 200), platform: s(r.platform, 40), medium: s(r.medium, 120), ad_id: s(r.ad_id, 120), first_seen: d(r.first_seen), last_seen: d(r.last_seen),
    active: typeof r.active === "boolean" ? r.active : null, format: s(r.format, 60), headline: s(r.headline, 400), body: s(r.body, 1200), cta: s(r.cta, 80), landing_url: s(r.landing_url, 600),
    spend_low: f(r.spend_low), spend_high: f(r.spend_high), impressions_low: f(r.impressions_low), impressions_high: f(r.impressions_high),
    basis: r.basis === "estimated" ? "estimated" : "observed", source: s(r.source, 120), raw: r.raw ?? null,
  }));
  await tx([tenantId], async (q) => {
    await q.q(`delete from competitor_ads where campaign_id = $1`, [campaignId]);
    for (let i = 0; i < clean.length; i += 1000) {
      await q.q(
        `insert into competitor_ads (tenant_id, campaign_id, competitor, platform, medium, ad_id, first_seen, last_seen, active, format, headline, body, cta, landing_url,
                                     spend_low, spend_high, impressions_low, impressions_high, basis, source, raw)
         select $1, $2, x.competitor, x.platform, x.medium, x.ad_id, x.first_seen, x.last_seen, x.active, x.format, x.headline, x.body, x.cta, x.landing_url,
                x.spend_low, x.spend_high, x.impressions_low, x.impressions_high, x.basis, x.source, x.raw
         from jsonb_to_recordset($3::jsonb) as x(competitor text, platform text, medium text, ad_id text, first_seen date, last_seen date, active boolean, format text, headline text,
              body text, cta text, landing_url text, spend_low float8, spend_high float8, impressions_low float8, impressions_high float8, basis text, source text, raw jsonb)`,
        [tenantId, campaignId, JSON.stringify(clean.slice(i, i + 1000))]);
    }
    await q.q(`analyze competitor_ads`).catch(() => {});
  });
  return clean.length;
}

export function readCompetitorAds(tenantId: string, campaignId: string): Promise<AdRow[]> {
  return tx([tenantId], (q) => q.q<AdRow>(
    `select competitor, platform, medium, ad_id, to_char(first_seen,'YYYY-MM-DD') first_seen, to_char(last_seen,'YYYY-MM-DD') last_seen, active, format, headline, body, cta, landing_url,
            spend_low::float8 spend_low, spend_high::float8 spend_high, impressions_low::float8 impressions_low, impressions_high::float8 impressions_high, basis, source
     from competitor_ads where campaign_id = $1 order by competitor, platform, first_seen nulls last, id`, [campaignId]));
}

export type OwnCosts = {
  currency: string; window: { from: string; to: string } | null; months: number | null; spend: number;
  by_platform: { platform: string; spend: number; impressions: number; clicks: number; leads: number; cpm: number | null; cpc: number | null; cpl: number | null }[];
  by_medium: { platform: string; medium: string; spend: number; impressions: number; clicks: number; leads: number; cpm: number | null; cpc: number | null; cpl: number | null }[];
};
const div = (a: number, b: number) => (b > 0 ? a / b : null);

/**
 * The brand's own measured cost per platform / medium over its stored ad history (last `days`).
 * Demo rows are only ever read for a demo campaign. Returns null when there is no spend on record.
 */
export async function ownCosts(tenantId: string, currency: string, isDemo: boolean, days = 270): Promise<OwnCosts | null> {
  const rows = await tx([tenantId], (q) => q.q<{ platform: string; medium: string; spend: number; impressions: number; clicks: number; leads: number; d0: string | null; d1: string | null }>(
    `select platform, medium, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(leads)::float8 leads,
            to_char(min(date),'YYYY-MM-DD') d0, to_char(max(date),'YYYY-MM-DD') d1
     from ad_rows where tenant_id = $1 and date >= current_date - $2::int and ($3::boolean or source <> 'demo')
     group by platform, medium having sum(spend) > 0 order by sum(spend) desc`, [tenantId, days, isDemo]));
  if (!rows.length) return null;
  const from = rows.map((r) => r.d0).filter(Boolean).sort()[0]!, to = rows.map((r) => r.d1).filter(Boolean).sort().slice(-1)[0]!;
  const months = Math.max(1 / 30.44, (Date.parse(to) - Date.parse(from)) / 86400000 + 1) / 30.44;
  const plat = new Map<string, { spend: number; impressions: number; clicks: number; leads: number }>();
  for (const r of rows) {
    const p = plat.get(r.platform) ?? { spend: 0, impressions: 0, clicks: 0, leads: 0 };
    p.spend += r.spend; p.impressions += r.impressions; p.clicks += r.clicks; p.leads += r.leads;
    plat.set(r.platform, p);
  }
  const ratios = (x: { spend: number; impressions: number; clicks: number; leads: number }) => {
    const cpm = div(x.spend, x.impressions);
    return { cpm: cpm == null ? null : cpm * 1000, cpc: div(x.spend, x.clicks), cpl: div(x.spend, x.leads) };
  };
  return {
    currency, window: { from, to }, months, spend: rows.reduce((a, r) => a + r.spend, 0),
    by_platform: [...plat.entries()].map(([platform, x]) => ({ platform, ...x, ...ratios(x) })),
    by_medium: rows.map((r) => ({ platform: r.platform, medium: r.medium, spend: r.spend, impressions: r.impressions, clicks: r.clicks, leads: r.leads, ...ratios(r) })),
  };
}
