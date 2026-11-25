import "server-only";
import { tx } from "./db";
import type { AdsSettings } from "./oauth";

/** Merge a patch into tenants.settings.ads (one level deep per platform). */
export async function patchAds(tenantId: string, patch: AdsSettings) {
  await tx([tenantId], async (q) => {
    const cur = (await q.one<{ settings: { ads?: AdsSettings } }>(`select settings from tenants where id = $1`, [tenantId]))?.settings?.ads ?? {};
    const next: AdsSettings = {
      ...cur,
      ...(patch.google ? { google: { ...cur.google, ...patch.google } } : {}),
      ...(patch.meta ? { meta: { ...cur.meta, ...patch.meta } } : {}),
      ...(patch.windsor ? { windsor: { ...cur.windsor, ...patch.windsor } } : {}),
    };
    await q.q(`update tenants set settings = jsonb_set(settings, '{ads}', $2::jsonb) where id = $1`, [tenantId, JSON.stringify(next)]);
  });
}

const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * Paid campaigns joined to first-party outcomes by campaign name ↔ utm_campaign.
 * Spend comes from the ad platform (via Windsor); sessions, leads and sales are Audience+'s
 * own consented data — so cost per REAL sale, not platform-claimed conversions.
 */
export async function adPerformance(tenantId: string, days: number) {
  return tx([tenantId], async (q) => {
    const from = new Date(Date.now() - days * 864e5).toISOString();
    const paid = await q.q<{ platform: string; campaign: string; accounts: string; spend: number; impressions: number; clicks: number; conversions: number; first: string; last: string }>(
      `select platform, campaign, string_agg(distinct coalesce(account_name, account_id), ', ') accounts,
              sum(spend)::float spend, sum(impressions)::float impressions, sum(clicks)::float clicks, sum(conversions)::float conversions,
              min(date)::text first, max(date)::text last
         from ad_performance where tenant_id = $1 and date >= $2::date group by 1, 2 order by 4 desc`,
      [tenantId, from],
    );
    const site = await q.q<{ campaign: string; sessions: number; engaged: number; visitors: number }>(
      `select utm_campaign campaign, count(*)::int sessions, count(*) filter (where page_views >= 2 or duration_s >= 60)::int engaged, count(distinct anon_id)::int visitors
         from session_rollup where tenant_id = $1 and started_at >= $2 and utm_campaign is not null group by 1`,
      [tenantId, from],
    );
    const leads = await q.q<{ campaign: string; leads: number; won: number; outcomes: number }>(
      `select l.utm->>'utm_campaign' campaign, count(*)::int leads,
              count(*) filter (where o.converted)::int won, count(o.lead_id)::int outcomes
         from leads l left join deal_outcomes o on o.lead_id = l.id
        where l.tenant_id = $1 and l.created_at >= $2 and l.utm->>'utm_campaign' is not null group by 1`,
      [tenantId, from],
    );
    const siteBy = new Map(site.map((s) => [norm(s.campaign), s]));
    const leadBy = new Map(leads.map((l) => [norm(l.campaign), l]));
    const rows = paid.map((p) => {
      const k = norm(p.campaign);
      const s = siteBy.get(k);
      const l = leadBy.get(k);
      return {
        platform: p.platform, campaign: p.campaign, accounts: p.accounts, spend: p.spend, impressions: p.impressions, clicks: p.clicks,
        platformConversions: p.conversions, matched: !!(s || l), utmCampaign: s?.campaign ?? l?.campaign ?? null,
        sessions: s?.sessions ?? 0, engaged: s?.engaged ?? 0, leads: l?.leads ?? 0, sales: l?.won ?? 0, outcomes: l?.outcomes ?? 0,
        cpc: p.clicks ? p.spend / p.clicks : null,
        costPerLead: l?.leads ? p.spend / l.leads : null,
        costPerSale: l?.won ? p.spend / l.won : null,
        clickToSession: p.clicks && s ? s.sessions / p.clicks : null,
      };
    });
    const sum = (k: keyof (typeof rows)[number]) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const currency = (await q.one<{ c: string | null }>(`select settings->>'currency' c from tenants where id = $1`, [tenantId]))?.c ?? "INR";
    const lastPull = (await q.one<{ at: string | null }>(`select max(pulled_at)::text at from ad_performance where tenant_id = $1`, [tenantId]))?.at ?? null;
    return {
      days, currency, lastPull,
      totals: { spend: sum("spend"), clicks: sum("clicks"), impressions: sum("impressions"), platformConversions: sum("platformConversions"), leads: sum("leads"), sales: sum("sales"),
        costPerLead: sum("leads") ? sum("spend") / sum("leads") : null, costPerSale: sum("sales") ? sum("spend") / sum("sales") : null },
      rows,
      unmatched: rows.filter((r) => !r.matched).length,
    };
  });
}
