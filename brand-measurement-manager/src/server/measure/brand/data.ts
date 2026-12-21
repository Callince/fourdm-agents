import "server-only";
import { tx } from "@/server/db";
import { exportCsv } from "@/server/agents/data";
import { addDays, daysIn, type Period } from "@/lib/measure";
import { funnelFill } from "../funnel";
import { withPeriod, type Scope } from "../period";

/** How far back the brand's own history is read for the own-history half of every signal. */
export const HISTORY_DAYS = 800;
const INTENT_EVENTS = "(form_start|begin_checkout|add_to_cart|click_to_call|whatsapp|call_click|lead_form|get_directions|book_)";
const reEscape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type External = { value: number; basis: "observed" | "estimated" | "assumed"; note: string };
export type Sources = { search: string; returning: string; reach: string; intent: string };

/**
 * One long CSV (date, metric, value) of every daily series the score is built from, from HISTORY_DAYS before the
 * period's end to its end. A metric with no rows is simply absent: Python then reports the signal as not measured.
 */
export async function dailyCsv(s: Scope): Promise<{ path: string; rows: number; sources: Pick<Sources, "search" | "intent">; gaps: string[] }> {
  const from = addDays(s.period.to, -HISTORY_DAYS), to = s.period.to;
  const terms = (s.campaign.brand_terms ?? []).map((t) => String(t).trim().toLowerCase()).filter((t) => t.length >= 2);
  const probe = await tx([s.tenantId], (q) => q.one<{ site: number; site_source: string | null; gsc: number; buy: number }>(
    `select (select count(*)::int from seo_site_daily where tenant_id = $1 and segment = 'brand' and date between $2 and $3) site,
            (select source from seo_site_daily where tenant_id = $1 and segment = 'brand' and date between $2 and $3 group by 1 order by count(*) desc limit 1) site_source,
            (select count(*)::int from (select 1 from gsc_rows where tenant_id = $1 and date between $2 and $3 limit 1) x) gsc,
            (select count(*)::int from site_pages where campaign_id = $4 and intent = 'buy') buy`, [s.tenantId, from, to, s.campaignId]));
  const gaps: string[] = [];
  const parts: string[] = [
    `select g.d, m.metric, m.value from (
       select date d, sum(sessions)::float8 s, sum(engaged_sessions)::float8 es, sum(engagement_seconds)::float8 sec, sum(views)::float8 v, sum(users)::float8 u,
              sum(new_users)::float8 nu, sum(key_events)::float8 ke, coalesce(sum(sessions) filter (where channel = 'Direct'), 0)::float8 ds
       from ga4_rows where tenant_id = $1 and date between $2 and $3 group by 1) g
     cross join lateral (values ('sessions', g.s), ('engaged_sessions', g.es), ('engagement_seconds', g.sec), ('views', g.v), ('users', g.u), ('new_users', g.nu), ('key_events', g.ke), ('direct_sessions', g.ds)) m(metric, value)`,
    `select date d, 'intent_events', sum(count)::float8 from ga4_events where tenant_id = $1 and date between $2 and $3 and event_name ~* '${INTENT_EVENTS}' group by 1`,
    `select g.d, m.metric, m.value from (
       select date d, sum(reach)::float8 r, sum(engagements)::float8 e, sum(new_followers)::float8 nf, sum(followers)::float8 f
       from social_rows where tenant_id = $1 and date between $2 and $3 group by 1) g
     cross join lateral (values ('social_reach', g.r), ('social_engagements', g.e), ('new_followers', g.nf), ('followers', g.f)) m(metric, value)`,
    `select g.d, m.metric, m.value from (
       select date d, sum(coalesce(saves, 0) + coalesce(shares, 0))::float8 ss, sum(reach)::float8 r from social_posts where tenant_id = $1 and date between $2 and $3 group by 1) g
     cross join lateral (values ('post_saves_shares', g.ss), ('post_reach', g.r)) m(metric, value)`,
  ];
  const params: unknown[] = [s.tenantId, from, to];
  let search = "none", intent = "events";
  if (probe?.site) {
    search = "seo_site_daily";
    params.push(probe.site_source);
    parts.push(`select g.d, m.metric, m.value from (
       select date d, sum(clicks) filter (where segment = 'brand')::float8 bc, sum(impressions) filter (where segment = 'brand')::float8 bi, sum(impressions) filter (where segment = 'total')::float8 ti
       from seo_site_daily where tenant_id = $1 and date between $2 and $3 and source = $${params.length} group by 1) g
     cross join lateral (values ('brand_clicks', g.bc), ('brand_impressions', g.bi), ('search_impressions', g.ti)) m(metric, value)`);
  } else if (probe?.gsc && terms.length) {
    search = "gsc_rows";
    params.push(`(${terms.map(reEscape).join("|")})`);
    parts.push(`select g.d, m.metric, m.value from (
       select date d, coalesce(sum(clicks) filter (where query ~* $${params.length}), 0)::float8 bc, coalesce(sum(impressions) filter (where query ~* $${params.length}), 0)::float8 bi, sum(impressions)::float8 ti
       from gsc_rows where tenant_id = $1 and date between $2 and $3 group by 1) g
     cross join lateral (values ('brand_clicks', g.bc), ('brand_impressions', g.bi), ('search_impressions', g.ti)) m(metric, value)`);
    gaps.push("Branded search is read from query-level Search Console rows, which leave out rare queries; site-level daily totals are not loaded yet, so branded shares may be slightly overstated.");
  } else if (probe?.gsc) gaps.push("The brief has no brand terms, so branded search cannot be separated from the rest. Add brand terms to the brief.");
  else gaps.push("No Search Console data for this brand, so branded search demand is not measured. Connect Search Console and refresh the data.");
  if (probe?.buy) {
    intent = "site_pages";
    params.push(s.campaignId);
    parts.push(`select g.d, m.metric, m.value from (
       select p.date d, coalesce(sum(p.views) filter (where sp.intent = 'buy'), 0)::float8 iv, sum(p.views)::float8 pv
       from ga4_pages p left join site_pages sp on sp.campaign_id = $${params.length} and sp.page_path = p.page_path
       where p.tenant_id = $1 and p.date between $2 and $3 group by 1) g
     cross join lateral (values ('intent_views', g.iv), ('page_views', g.pv)) m(metric, value)`);
  } else gaps.push("The site's pages have not been classified by intent yet, so high intent is read from form starts, calls and chat clicks rather than from views of buying pages.");
  const sql = `select to_char(x.d, 'YYYY-MM-DD') date, x.metric, x.value from (${parts.map((p) => `(${p})`).join(" union all ")}) x(d, metric, value) where x.value is not null`;
  const csv = await exportCsv(s.tenantId, sql, params);
  return { ...csv, sources: { search, intent }, gaps };
}

/** Reach pillar inputs from the funnel slice. A throw means the funnel module is not available: say so, never score 0. */
async function reachSide(s: Scope, p: Period): Promise<{ fill: number | null; reached: number | null; basis: External["basis"]; reason: string }> {
  try {
    const f = await funnelFill(withPeriod(s, p));
    const fill = f.top_of_funnel?.fill ?? f.total?.fill ?? null;
    const reach = f.top_of_funnel?.reach ?? f.total?.reached;
    return { fill, reached: reach?.value ?? null, basis: reach?.basis ?? "estimated",
      reason: fill == null ? (f.gaps?.[0] ?? "No planned audience with a known size, or no reach reported for this period. Add the planned audience on the funnel page.") : "" };
  } catch (e) {
    return { fill: null, reached: null, basis: "estimated", reason: `Reach is not available yet: funnel fill could not be computed (${(e instanceof Error ? e.message : String(e)).slice(0, 140)}).` };
  }
}

/** Returning-visitor share from GA4's own new/returning breakdown (month grain), pro-rated over the months the period touches. */
async function returningSide(s: Scope, p: Period): Promise<External | null> {
  const rows = await tx([s.tenantId], (q) => q.q<{ month: string; val: string; sessions: number }>(
    `select to_char(month, 'YYYY-MM-DD') as "month", lower(val) as val, sum(sessions)::float8 sessions from ga4_demo
     where tenant_id = $1 and dim = 'new_returning' and channel = '' and month between date_trunc('month', $2::date)::date and $3::date group by 1, 2`, [s.tenantId, p.from, p.to])).catch(() => []);
  if (!rows.length) return null;
  const months = new Map<string, { ret: number; all: number }>();
  for (const r of rows) {
    const m = months.get(r.month) ?? { ret: 0, all: 0 };
    if (r.val.startsWith("return")) m.ret += r.sessions;
    if (r.val.startsWith("return") || r.val.startsWith("new")) m.all += r.sessions;
    months.set(r.month, m);
  }
  let ret = 0, all = 0, whole = true, covered = 0;
  for (const [month, m] of months) {
    const [y, mo] = month.split("-").map(Number);
    const last = `${month.slice(0, 8)}${String(new Date(y, mo, 0).getDate()).padStart(2, "0")}`;
    const a = month > p.from ? month : p.from, b = last < p.to ? last : p.to;
    if (b < a) continue;
    const f = daysIn({ from: a, to: b }) / daysIn({ from: month, to: last });
    if (f < 1) whole = false;
    covered += daysIn({ from: a, to: b });
    ret += m.ret * f; all += m.all * f;
  }
  if (!all || covered < 0.9 * daysIn(p)) return null;
  return { value: ret / all, basis: whole ? "observed" : "estimated", note: whole ? "GA4 new/returning breakdown, share of sessions." : "GA4 new/returning breakdown by month, pro-rated to the days of the period." };
}

/** The signals that have no daily series, for the period and for the comparison. */
export async function externals(s: Scope): Promise<{ now: Record<string, unknown>; before: Record<string, unknown> | null; sources: Pick<Sources, "reach" | "returning">; gaps: string[] }> {
  const [rn, rb, retN, retB] = await Promise.all([
    reachSide(s, s.period), s.compare ? reachSide(s, s.compare) : Promise.resolve(null),
    returningSide(s, s.period), s.compare ? returningSide(s, s.compare) : Promise.resolve(null),
  ]);
  const side = (r: Awaited<ReturnType<typeof reachSide>> | null, prev: Awaited<ReturnType<typeof reachSide>> | null, ret: External | null) => {
    const o: Record<string, unknown> = { reasons: r?.reason ? { reach: r.reason } : {} };
    if (r?.fill != null) o.fill = { value: r.fill, basis: r.basis, note: "Reached ÷ available planned audience, from the funnel module." };
    if (r?.reached != null && prev?.reached) o.reach_growth = { value: r.reached / prev.reached - 1, basis: "estimated", note: "Reach is not additive; growth compares the reported reach of the two periods." };
    if (ret) o.returning_share = ret;
    return o;
  };
  const gaps: string[] = [];
  if (!retN) gaps.push("GA4's new/returning breakdown has not been pulled for this period, so the returning share is estimated from daily users (users who were not new that day).");
  return {
    now: side(rn, rb, retN), before: s.compare ? side(rb, null, retB) : null,
    sources: { reach: rn.fill != null ? "funnel fill" : "not available", returning: retN ? "ga4_demo" : "ga4_rows (daily users)" }, gaps,
  };
}
