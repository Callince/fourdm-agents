import "server-only";
import { tx } from "@/server/db";
import { exportCsv } from "@/server/agents/data";
import type { Scope } from "../period";

/** A date pair that matches no row — the comparison side when there is none. */
const NONE = ["1900-01-01", "1900-01-01"] as const;

/** [$1 tenant, $2 from, $3 to, $4 compare from, $5 compare to] — the parameters every query here starts with. */
export const sides = (s: Scope): unknown[] => [s.tenantId, s.period.from, s.period.to, s.compare?.from ?? NONE[0], s.compare?.to ?? NONE[1]];

/** side label for a day-grain table */
export const SIDE = `case when date between $2::date and $3::date then 'now' else 'before' end`;
export const IN_SIDES = `(date between $2::date and $3::date or date between $4::date and $5::date)`;

/**
 * Month-grain rows (ga4_demo, ad_demo) for a period: every month that touches a side is joined to it with the share of
 * its days that fall inside (1 for a whole month). `alias` is the table alias, whose `month` is the month's first day.
 */
export const monthJoin = (alias: string) => `
  join (values ('now', $2::date, $3::date), ('before', $4::date, $5::date)) as p(side, f, t)
    on ${alias}.month <= p.t and (${alias}.month + interval '1 month' - interval '1 day')::date >= p.f
  cross join lateral (select (least(p.t, (${alias}.month + interval '1 month' - interval '1 day')::date) - greatest(p.f, ${alias}.month) + 1)::float8
                          / extract(day from (${alias}.month + interval '1 month' - interval '1 day'))::float8 as w) w`;

/** ga4_demo keeps '' = all channels; a source that only stores per-channel rows is summed over its channels instead. */
export const DEMO_ALL_CHANNELS = `(d.channel = '' or not exists (select 1 from ga4_demo x where x.tenant_id = d.tenant_id and x.month = d.month and x.dim = d.dim and x.channel = ''))`;

const GA4_DEMO_COLS = `sum(d.sessions * w.w)::float8 sessions, sum(d.users * w.w)::float8 users, sum(d.new_users * w.w)::float8 new_users, sum(d.engaged_sessions * w.w)::float8 engaged_sessions,
  sum(d.engagement_seconds * w.w)::float8 engagement_seconds, sum(d.views * w.w)::float8 views, sum(d.key_events * w.w)::float8 key_events`;

/** ga4_demo rows of the given dimensions for both sides → CSV (side, dim, val, metrics). */
export const demoCsv = (s: Scope, dims: string[]) => exportCsv(s.tenantId,
  `select p.side, d.dim, d.val, ${GA4_DEMO_COLS} from ga4_demo d ${monthJoin("d")}
    where d.tenant_id = $1 and d.dim = any($6::text[]) and ${DEMO_ALL_CHANNELS} group by 1, 2, 3`, [...sides(s), dims]);

export type SiteTotals = { sessions: number; engaged_sessions: number; key_events: number; users: number; views: number; engagement_seconds: number };
/** Site totals from the GA4 day rows — the base every breakdown is compared with. */
export async function siteTotals(s: Scope): Promise<{ now: SiteTotals; before: SiteTotals | null }> {
  const rows = await tx([s.tenantId], (q) => q.q<SiteTotals & { side: string }>(
    `select ${SIDE} side, coalesce(sum(sessions),0)::float8 sessions, coalesce(sum(engaged_sessions),0)::float8 engaged_sessions, coalesce(sum(key_events),0)::float8 key_events,
            coalesce(sum(users),0)::float8 users, coalesce(sum(views),0)::float8 views, coalesce(sum(engagement_seconds),0)::float8 engagement_seconds
       from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1`, sides(s)));
  const zero: SiteTotals = { sessions: 0, engaged_sessions: 0, key_events: 0, users: 0, views: 0, engagement_seconds: 0 };
  const pick = (k: string) => { const r = rows.find((x) => x.side === k); return r ? { sessions: r.sessions, engaged_sessions: r.engaged_sessions, key_events: r.key_events, users: r.users, views: r.views, engagement_seconds: r.engagement_seconds } : null; };
  return { now: pick("now") ?? zero, before: s.compare ? pick("before") : null };
}

/** What each page of the site is (the last site read) → CSV for Python. */
export const sitePagesCsv = (s: Scope) => exportCsv(s.tenantId, `select page_path, page_type, topic, intent from site_pages where campaign_id = $1`, [s.campaignId]);

/** The dates GA4 day rows are stored for — named in the gap line when a period has no data. */
export async function ga4Span(tenantId: string): Promise<{ from: string; to: string } | null> {
  const r = await tx([tenantId], (q) => q.one<{ f: string | null; t: string | null }>(`select to_char(min(date),'YYYY-MM-DD') f, to_char(max(date),'YYYY-MM-DD') t from ga4_rows where tenant_id = $1`, [tenantId]));
  return r?.f && r.t ? { from: r.f, to: r.t } : null;
}
export async function noDataGap(s: Scope, what = "GA4 sessions"): Promise<string> {
  const span = await ga4Span(s.tenantId);
  return span
    ? `No ${what} are stored for ${s.period.from} → ${s.period.to}. GA4 data is stored for ${span.from} → ${span.to}: pick a period inside those dates, or refresh the data for the dates you need.`
    : `No GA4 data is stored for this brand yet. Connect the GA4 property and run Refresh data.`;
}

/** Is the period made of whole calendar months? Month-grain tables are exact only then. */
export function wholeMonths(p: { from: string; to: string }): boolean {
  const [fy, fm, fd] = p.from.split("-").map(Number), [ty, tm, td] = p.to.split("-").map(Number);
  void fy; void fm;
  return fd === 1 && td === new Date(ty, tm, 0).getDate();
}
export const MONTH_GRAIN_GAP = "These breakdowns are stored by calendar month. The period does not start and end on month boundaries, so each part-month is counted in proportion to its days inside the period — an estimate.";

export const uniq = <T,>(a: T[]) => [...new Set(a)];
