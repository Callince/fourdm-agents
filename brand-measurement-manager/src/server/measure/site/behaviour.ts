import "server-only";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup, GA4_PAID } from "@/server/features/fx";
import { cached } from "../cache";
import type { Scope } from "../period";
import type { BehaviourResult, PaidVsOrganic, SiteFunnelResult } from "@/components/measure/site/types";
import { IN_SIDES, MONTH_GRAIN_GAP, SIDE, demoCsv, noDataGap, sides, sitePagesCsv, wholeMonths } from "./common";

const M = `sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(users)::float8 users, sum(new_users)::float8 new_users, sum(views)::float8 views,
           sum(key_events)::float8 key_events, sum(engagement_seconds)::float8 engagement_seconds`;

/** The engagement profile: tiles, by channel / device / landing-page type / new vs returning, landing pages, hour × weekday. */
export function behaviour(s: Scope, o: { fresh?: boolean } = {}): Promise<BehaviourResult> {
  return cached(s, "site.behaviour", s.compareMode, async () => {
    const [rows, hourly, nr, pages] = await Promise.all([
      exportCsv(s.tenantId, `select ${SIDE} side, channel, device, landing_page, ${M} from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3, 4`, sides(s)),
      exportCsv(s.tenantId,
        `select extract(dow from date)::int dow, hour, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events,
                (select count(distinct date) from ga4_rows where tenant_id = $1 and date between $2::date and $3::date and hour is not null)::int days
           from ga4_rows where tenant_id = $1 and date between $2::date and $3::date and hour is not null group by 1, 2`, [s.tenantId, s.period.from, s.period.to]),
      demoCsv(s, ["new_returning"]),
      sitePagesCsv(s),
    ]);
    const out = await withCleanup([rows.path, hourly.path, nr.path, pages.path], () =>
      runPy<BehaviourResult>("sitemove_behaviour", { rows: rows.path, hourly: hourly.path, new_returning: nr.path, pages: pages.path }, { timeoutMs: 120_000 }));
    if (out.totals.sessions.now == null) out.gaps = [await noDataGap(s)];
    else if (out.by_new_returning.length && !wholeMonths(s.period)) out.gaps.push(`New against returning: ${MONTH_GRAIN_GAP}`);
    return out;
  }, o);
}

const GRP = `case when ${GA4_PAID} then 'paid' when channel = 'Organic Search' then 'organic_search' when channel = 'Direct' then 'direct' else 'other' end`;

async function paidVsOrganic(s: Scope): Promise<PaidVsOrganic> {
  const [rows, camps] = await Promise.all([
    exportCsv(s.tenantId, `select ${SIDE} side, ${GRP} grp, ${M} from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2`, sides(s)),
    exportCsv(s.tenantId,
      `select ${SIDE} side, platform, campaign, min(match) match, ${M} from fact_ga4_daily where tenant_id = $1 and campaign_id = $6 and ${IN_SIDES} group by 1, 2, 3`, [...sides(s), s.campaignId]),
  ]);
  return withCleanup([rows.path, camps.path], () => runPy<PaidVsOrganic>("sitemove_paid_vs_organic", { rows: rows.path, campaigns: camps.path }, { timeoutMs: 120_000 }));
}

/** The site funnel (sessions → engaged → product or pricing page → started a key action → key event) and paid against organic behaviour. */
export function siteFunnel(s: Scope, o: { fresh?: boolean } = {}): Promise<SiteFunnelResult> {
  return cached(s, "site.funnel", s.compareMode, async () => {
    const [rows, pv, ev, pages] = await Promise.all([
      exportCsv(s.tenantId, `select ${SIDE} side, channel, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2`, sides(s)),
      exportCsv(s.tenantId, `select ${SIDE} side, channel, page_path, sum(sessions)::float8 sessions, sum(views)::float8 views from ga4_pages where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3`, sides(s)),
      exportCsv(s.tenantId, `select ${SIDE} side, channel, event_name, sum(count)::float8 count, bool_or(is_key_event) is_key from ga4_events where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3`, sides(s)),
      sitePagesCsv(s),
    ]);
    const [f, paid] = await Promise.all([
      withCleanup([rows.path, pv.path, ev.path, pages.path], () =>
        runPy<Omit<SiteFunnelResult, "paid">>("sitemove_funnel", { rows: rows.path, page_views: pv.path, events: ev.path, pages: pages.path }, { timeoutMs: 120_000 })),
      paidVsOrganic(s),
    ]);
    if (!f.steps.length) f.gaps = [await noDataGap(s)];
    return { ...f, paid };
  }, o);
}
