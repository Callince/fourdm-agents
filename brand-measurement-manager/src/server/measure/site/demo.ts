import "server-only";
import { sys, tx } from "@/server/db";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { storePages, visitedPaths, type CrawlOut } from "./crawl";

type Ga4DemoRow = { month: string; dim: string; val: string; channel: string; sessions: number; users: number; new_users: number; engaged_sessions: number; engagement_seconds: number; views: number; key_events: number; revenue: number };
type AdDemoRow = { platform: string; account_id: string; campaign: string; month: string; dim: string; val: string; spend: number; impressions: number; clicks: number; conversions: number; leads: number; revenue: number };

/**
 * Demo rows for the tables the website modules read and the foundation's seedDemo does not fill: ga4_demo and ad_demo
 * (source 'demo', built by bmm.whois from the month totals already in ga4_rows / ad_rows, never above them) and
 * site_pages (bmm.sitecrawl's demo pages). Refuses to run for a brand that is not the demo brand. Safe to call again.
 */
export async function seedSiteDemo(tenantId: string, campaignId: string): Promise<void> {
  const t = (await sys<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]))[0];
  const c = (await sys<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1 and tenant_id = $2`, [campaignId, tenantId]))[0];
  if (!t?.is_demo || !c?.is_demo) throw new Error("Demo data is only ever loaded for the demo brand's demo brief.");

  const [ga4, ads] = await Promise.all([
    exportCsv(tenantId,
      `select to_char(date_trunc('month', date),'YYYY-MM-DD') "month", channel, device, city, sum(sessions)::float8 sessions, sum(users)::float8 users, sum(new_users)::float8 new_users,
              sum(engaged_sessions)::float8 engaged_sessions, sum(engagement_seconds)::float8 engagement_seconds, sum(views)::float8 views, sum(key_events)::float8 key_events
         from ga4_rows where tenant_id = $1 and source = 'demo' group by 1, 2, 3, 4`, [tenantId]),
    exportCsv(tenantId,
      `select to_char(date_trunc('month', date),'YYYY-MM-DD') "month", platform, account_id, campaign, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks,
              sum(leads)::float8 leads, sum(conversions)::float8 conversions, sum(revenue)::float8 revenue
         from ad_rows where tenant_id = $1 and source = 'demo' group by 1, 2, 3, 4`, [tenantId]),
  ]);
  const gen = await withCleanup([ga4.path, ads.path], () => runPy<{ ga4_demo: Ga4DemoRow[]; ad_demo: AdDemoRow[] }>("whois_demo", { ga4: ga4.path, ads: ads.path }, { timeoutMs: 180_000 }));

  await tx([tenantId], async (q) => {
    await q.q(`delete from ga4_demo where tenant_id = $1 and source = 'demo'`, [tenantId]);
    for (let i = 0; i < gen.ga4_demo.length; i += 2000)
      await q.q(
        `insert into ga4_demo (tenant_id, source, month, dim, val, channel, sessions, users, new_users, engaged_sessions, engagement_seconds, views, key_events, revenue)
         select $1::uuid, 'demo', month, dim, val, channel, sessions, users, new_users, engaged_sessions, engagement_seconds, views, key_events, revenue
           from jsonb_to_recordset($2::jsonb) as x(month date, dim text, val text, channel text, sessions float8, users float8, new_users float8, engaged_sessions float8, engagement_seconds float8, views float8, key_events float8, revenue float8)`,
        [tenantId, JSON.stringify(gen.ga4_demo.slice(i, i + 2000))]);
  });
  await tx([tenantId], async (q) => {
    await q.q(`delete from ad_demo where tenant_id = $1 and source = 'demo'`, [tenantId]);
    for (let i = 0; i < gen.ad_demo.length; i += 2000)
      await q.q(
        `insert into ad_demo (tenant_id, source, platform, account_id, campaign, month, dim, val, spend, impressions, clicks, conversions, leads, revenue)
         select $1::uuid, 'demo', platform, account_id, campaign, month, dim, val, spend, impressions, clicks, conversions, leads, revenue
           from jsonb_to_recordset($2::jsonb) as x(platform text, account_id text, campaign text, month date, dim text, val text, spend float8, impressions float8, clicks float8, conversions float8, leads float8, revenue float8)`,
        [tenantId, JSON.stringify(gen.ad_demo.slice(i, i + 2000))]);
  });
  await sys(`analyze ga4_demo`).catch(() => {});
  await sys(`analyze ad_demo`).catch(() => {});

  const pages = await runPy<CrawlOut>("sitecrawl_demo", { paths: await visitedPaths(tenantId) }, { timeoutMs: 120_000 });
  await storePages(tenantId, campaignId, pages.rows);
}
