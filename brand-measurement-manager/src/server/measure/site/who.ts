import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { cached } from "../cache";
import type { Scope } from "../period";
import type { InterestsResult, WhoResult } from "@/components/measure/site/types";
import { DEMO_ALL_CHANNELS, IN_SIDES, MONTH_GRAIN_GAP, SIDE, demoCsv, monthJoin, noDataGap, sides, sitePagesCsv, siteTotals, wholeMonths } from "./common";

const DIMS = ["age", "gender", "country", "region", "city", "language", "device", "os", "browser"];
const G = `sum(sessions)::float8 sessions, sum(users)::float8 users, sum(new_users)::float8 new_users, sum(engaged_sessions)::float8 engaged_sessions,
           sum(engagement_seconds)::float8 engagement_seconds, sum(views)::float8 views, sum(key_events)::float8 key_events`;

/**
 * ga4_demo rows for the audience dimensions. City and device also exist on the GA4 day rows: when a brand has no stored
 * breakdown for one of them, the day rows are used instead (exact for any period).
 */
const demoWithFallback = (s: Scope) => exportCsv(s.tenantId,
  `select p.side, d.dim, d.val, sum(d.sessions * w.w)::float8 sessions, sum(d.users * w.w)::float8 users, sum(d.new_users * w.w)::float8 new_users, sum(d.engaged_sessions * w.w)::float8 engaged_sessions,
          sum(d.engagement_seconds * w.w)::float8 engagement_seconds, sum(d.views * w.w)::float8 views, sum(d.key_events * w.w)::float8 key_events
     from ga4_demo d ${monthJoin("d")} where d.tenant_id = $1 and d.dim = any($6::text[]) and ${DEMO_ALL_CHANNELS} group by 1, 2, 3
   union all
   select ${SIDE} side, 'city' dim, city val, ${G} from ga4_rows where tenant_id = $1 and ${IN_SIDES} and city not in ('', '(not set)')
      and not exists (select 1 from ga4_demo x where x.tenant_id = $1 and x.dim = 'city' and x.month <= $3::date and (x.month + interval '1 month')::date > $2::date) group by 1, 3
   union all
   select ${SIDE} side, 'device' dim, device val, ${G} from ga4_rows where tenant_id = $1 and ${IN_SIDES} and device <> ''
      and not exists (select 1 from ga4_demo x where x.tenant_id = $1 and x.dim = 'device' and x.month <= $3::date and (x.month + interval '1 month')::date > $2::date) group by 1, 3`,
  [...sides(s), DIMS]);

/** Ad delivery by age and gender for the period (month grain). Account-level rows win over campaign rows when both exist. */
const adsCsv = (s: Scope) => exportCsv(s.tenantId,
  `select a.platform, a.dim, a.val, sum(a.impressions * w.w)::float8 impressions, sum(a.spend * w.w)::float8 spend, sum(a.clicks * w.w)::float8 clicks, sum(a.conversions * w.w)::float8 conversions
     from ad_demo a ${monthJoin("a")}
    where a.tenant_id = $1 and p.side = 'now' and a.dim in ('age', 'gender')
      and (a.campaign = '' or not exists (select 1 from ad_demo x where x.tenant_id = a.tenant_id and x.platform = a.platform and x.month = a.month and x.dim = a.dim and x.campaign = ''))
    group by 1, 2, 3`, sides(s));

const monthsOf = (s: Scope) => tx([s.tenantId], (q) => q.q<{ m: string }>(
  `select distinct to_char(month,'YYYY-MM') m from ga4_demo where tenant_id = $1 and month <= $3::date and (month + interval '1 month')::date > $2::date order by 1`, [s.tenantId, s.period.from, s.period.to]));

/** Demographics: age, gender, geography, language, device / OS / browser with index against the site, and reached against visited. */
export function demographics(s: Scope, o: { fresh?: boolean } = {}): Promise<WhoResult> {
  return cached(s, "site.who", s.compareMode, async () => {
    const [demo, ads, site, months] = await Promise.all([demoWithFallback(s), adsCsv(s), siteTotals(s), monthsOf(s)]);
    const out = await withCleanup([demo.path, ads.path], () => runPy<WhoResult>("whois_demographics", { demo: demo.path, ads: ads.path, site }, { timeoutMs: 120_000 }));
    out.aligned = wholeMonths(s.period);
    out.months = months.map((m) => m.m);
    if (site.now.sessions <= 0) out.gaps.unshift(await noDataGap(s));
    else if (!out.aligned && months.length) out.gaps.push(MONTH_GRAIN_GAP);
    return out;
  }, o);
}

/** Interests (GA4 categories) and content affinity (views and engaged time by page topic, type and intent; per channel). */
export function interests(s: Scope, o: { fresh?: boolean } = {}): Promise<InterestsResult> {
  return cached(s, "site.interests", s.compareMode, async () => {
    const [demo, pv, pages, site] = await Promise.all([
      demoCsv(s, ["interest"]),
      exportCsv(s.tenantId,
        `select ${SIDE} side, channel, page_path, sum(views)::float8 views, sum(sessions)::float8 sessions, sum(engagement_seconds)::float8 engagement_seconds, sum(key_events)::float8 key_events
           from ga4_pages where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3`, sides(s)),
      sitePagesCsv(s), siteTotals(s),
    ]);
    const out = await withCleanup([demo.path, pv.path, pages.path], () => runPy<InterestsResult>("whois_interests", { demo: demo.path, page_views: pv.path, pages: pages.path, site }, { timeoutMs: 120_000 }));
    out.aligned = wholeMonths(s.period);
    if (!out.aligned && out.interests.available) out.gaps.push(`Interests: ${MONTH_GRAIN_GAP}`);
    return out;
  }, o);
}
