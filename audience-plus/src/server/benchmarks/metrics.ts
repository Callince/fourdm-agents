import "server-only";
import type { Q } from "@/server/db";
import { firstResponseMins, firstResponseUsable } from "@/server/leads/response-time";
import { COVERAGE_MATURITY_DAYS } from "@/server/outcomes/coverage-def";

/**
 * One tenant's benchmark metrics for one period, computed from its OWN data. Always called inside
 * tx([tenantId]) so RLS guarantees nothing else is visible. Reads rollups (session_rollup,
 * visitor_features), leads, deal_outcomes and ad_performance — never event_raw.
 *
 * Periods are calendar months (UTC). The value for period P covers the trailing 3 months ending
 * with P: [P − 2 months, min(P + 1 month, now)).
 */

export type MetricValue = { value: number; n: number };
export type MetricValues = Record<string, MetricValue>;

export const WINDOW_MONTHS = 3;

const monthStart = (d: Date, add = 0) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Current month and the previous `count - 1` months, newest first ('YYYY-MM-DD'). */
export function recentPeriods(now = new Date(), count = 3) {
  return Array.from({ length: count }, (_, i) => ymd(monthStart(now, -i)));
}

export function periodWindow(period: string, now = new Date()) {
  const p = new Date(`${period}T00:00:00Z`);
  const start = monthStart(p, -(WINDOW_MONTHS - 1));
  const endMonth = monthStart(p, 1);
  const end = endMonth.getTime() < now.getTime() ? endMonth : now;
  return { start: start.toISOString(), end: end.toISOString() };
}

/** Lost-reason buckets: free-text dealer reasons are mapped to a fixed set before anything is pooled. */
const LOST_BUCKET_SQL = `case
  when r ~* '(financ|loan|\\memi\\M|credit)' then 'financing'
  when r ~* '(competitor|another brand|other brand|went with|bought (another|other|elsewhere))' then 'competitor'
  when r ~* '(price|expens|cost|budget|afford|discount)' then 'price'
  when r ~* '(no response|not respon|unreachable|not reachable|no answer|did ?n.?t (respond|answer|pick)|ghost)' then 'no_response'
  when r ~* '(delay|later|postpon|not now|timing|next (month|year)|deferred)' then 'timing'
  when r ~* '(range|feature|spec|product|colou?r|model|stock|availab|battery|charg|waiting period)' then 'product'
  else 'other' end`;
export const LOST_BUCKETS = ["price", "competitor", "no_response", "financing", "timing", "product"] as const;

const num = (x: unknown) => (x == null ? null : Number(x));

export async function computeMetrics(q: Q, tenantId: string, period: string, opts: { currency?: string | null; now?: Date } = {}): Promise<MetricValues> {
  const { start, end } = periodWindow(period, opts.now);
  const out: MetricValues = {};
  const put = (k: string, value: number | null, n: number | null) => {
    if (value == null || n == null || !isFinite(value) || n <= 0) return;
    out[k] = { value, n };
  };

  // Outcomes recorded in the window (dealer conversion, hot band, scoring lift, lost reasons).
  const o = await q.one<Record<string, number | null>>(
    `with o as (
       select o.converted, o.time_to_close_days, o.lost_reason, l.score_band
         from deal_outcomes o join leads l on l.id = o.lead_id and l.tenant_id = o.tenant_id
        where o.tenant_id = $1 and o.recorded_at >= $2 and o.recorded_at < $3
     )
     select count(*)::int n, avg(case when converted then 1.0 else 0.0 end)::float rate,
            count(*) filter (where converted)::int won,
            percentile_cont(0.5) within group (order by time_to_close_days) filter (where converted and time_to_close_days is not null)::float ttc,
            count(*) filter (where converted and time_to_close_days is not null)::int ttc_n,
            count(*) filter (where score_band = 'hot')::int hot_n,
            count(*) filter (where score_band = 'hot' and converted)::int hot_won,
            count(*) filter (where score_band in ('cool','cold'))::int cold_n,
            count(*) filter (where score_band in ('cool','cold') and converted)::int cold_won
       from o`,
    [tenantId, start, end],
  );
  if (o) {
    put("lead_to_sale_rate", num(o.rate), num(o.n));
    put("time_to_close_days", num(o.ttc), num(o.ttc_n));
    const hotN = Number(o.hot_n) || 0;
    const coldN = Number(o.cold_n) || 0;
    if (hotN) put("hot_close_rate", Number(o.hot_won) / hotN, hotN);
    if (hotN && coldN) {
      // Laplace-smoothed so a band with zero wins does not produce an infinite lift.
      const hot = (Number(o.hot_won) + 1) / (hotN + 2);
      const cold = (Number(o.cold_won) + 1) / (coldN + 2);
      put("hot_cold_lift", hot / cold, Math.min(hotN, coldN));
    }
  }

  const lost = await q.q<{ bucket: string; n: number }>(
    `select ${LOST_BUCKET_SQL} bucket, count(*)::int n
       from (select lower(trim(lost_reason)) r from deal_outcomes
              where tenant_id = $1 and not converted and nullif(trim(lost_reason), '') is not null
                and recorded_at >= $2 and recorded_at < $3) x
      group by 1`,
    [tenantId, start, end],
  );
  const lostTotal = lost.reduce((a, r) => a + r.n, 0);
  if (lostTotal) for (const b of LOST_BUCKETS) put(`lost_share_${b}`, (lost.find((r) => r.bucket === b)?.n ?? 0) / lostTotal, lostTotal);

  // Dealer speed: first response on leads created in the window; SLA on leads assigned in it.
  // `frm` uses the shared first-response definition (observed contact only, plausibility-bounded)
  // so a backfilled history can never publish a fabricated response time into the peer pool.
  // `cov_*` uses the SAME outcome-coverage definition as /api/outcomes/coverage — leads that were
  // actually shared with a dealer. A lead no dealer ever saw cannot produce an outcome, so
  // counting it made this metric disagree with the coverage card on identical data.
  const s = await q.one<Record<string, number | null>>(
    `select
       (select percentile_cont(0.5) within group (order by ${firstResponseMins()})::float
          from leads where tenant_id = $1 and created_at >= $2 and created_at < $3 and ${firstResponseUsable()}) frm,
       (select count(*)::int from leads where tenant_id = $1 and created_at >= $2 and created_at < $3 and ${firstResponseUsable()}) frm_n,
       (select count(*)::int from leads where tenant_id = $1 and assigned_at >= $2 and assigned_at < $3 and sla_due_at is not null
           and (first_contact_at is not null or sla_due_at < now())) sla_n,
       (select count(*)::int from leads where tenant_id = $1 and assigned_at >= $2 and assigned_at < $3 and sla_due_at is not null
           and first_contact_at is not null and first_contact_at <= sla_due_at) sla_met,
       (select count(*)::int from leads where tenant_id = $1 and dealer_id is not null and created_at >= $2
           and created_at < least($3::timestamptz, now()) - make_interval(days => ${COVERAGE_MATURITY_DAYS})) cov_n,
       (select count(*)::int from leads l where l.tenant_id = $1 and l.dealer_id is not null and l.created_at >= $2
           and l.created_at < least($3::timestamptz, now()) - make_interval(days => ${COVERAGE_MATURITY_DAYS})
           and exists (select 1 from deal_outcomes o where o.tenant_id = $1 and o.lead_id = l.id)) cov_done`,
    [tenantId, start, end],
  );
  if (s) {
    put("first_response_mins", num(s.frm), num(s.frm_n));
    if (s.sla_n) put("sla_compliance", Number(s.sla_met) / Number(s.sla_n), Number(s.sla_n));
    if (s.cov_n) put("outcome_coverage", Number(s.cov_done) / Number(s.cov_n), Number(s.cov_n));
  }

  // Website (rollups only).
  const w = await q.one<Record<string, number | null>>(
    `select count(*)::int sessions,
            count(*) filter (where page_views >= 2 or duration_s >= 60)::int engaged,
            count(*) filter (where form_starts > 0)::int form_open,
            count(*) filter (where form_starts > 0 and form_submits > 0)::int form_done
       from session_rollup where tenant_id = $1 and started_at >= $2 and started_at < $3`,
    [tenantId, start, end],
  );
  if (w?.sessions) put("engaged_session_rate", Number(w.engaged) / Number(w.sessions), Number(w.sessions));
  if (w?.form_open) put("form_completion_rate", Number(w.form_done) / Number(w.form_open), Number(w.form_open));
  const c = await q.one<{ n: number; ok: number }>(
    `select count(*)::int n, count(*) filter (where has_marketing_consent)::int ok
       from visitor_features where tenant_id = $1 and last_seen >= $2 and first_seen < $3`,
    [tenantId, start, end],
  );
  if (c?.n) put("marketing_consent_rate", c.ok / c.n, c.n);

  // Cost per sale — only where ad spend exists, and only in INR so pools never mix currencies.
  if ((opts.currency ?? "INR").toUpperCase() === "INR") {
    const norm = (x: string) => `trim(both '_' from regexp_replace(lower(coalesce(${x}, '')), '[^a-z0-9]+', '_', 'g'))`;
    const a = await q.one<{ spend: number | null; sales: number }>(
      `with paid as (select ${norm("campaign")} k, sum(spend) spend from ad_performance
                      where tenant_id = $1 and date >= $2::timestamptz::date and date < $3::timestamptz::date group by 1)
       select (select sum(spend)::float from paid) spend,
              (select count(*)::int from deal_outcomes o join leads l on l.id = o.lead_id and l.tenant_id = o.tenant_id
                where o.tenant_id = $1 and o.converted and o.recorded_at >= $2 and o.recorded_at < $3
                  and ${norm("l.utm->>'utm_campaign'")} in (select k from paid where k <> '')) sales`,
      [tenantId, start, end],
    );
    if (a?.spend && a.sales) put("cost_per_sale", a.spend / a.sales, a.sales);
  }
  return out;
}
