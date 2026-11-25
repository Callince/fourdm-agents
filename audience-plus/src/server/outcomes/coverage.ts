import "server-only";
import type { Q } from "@/server/db";
import { MIN_OUTCOMES } from "@/server/leads/outcomes";
import { tenantTz } from "@/server/leads/routing";
import { getOutcomeSettings, type OutcomeSettings } from "./settings";
import { COVERAGE_MATURITY_DAYS, coverageBenchmarkNote, coverageDefinition } from "./coverage-def";

/**
 * Outcome coverage — the health metric of the feedback loop. The definition itself lives in
 * ./coverage-def.ts because the peer benchmark must use exactly the same one:
 *   coverage = leads older than `coverageDays` (and inside the `windowDays` window) that were shared
 *   with a dealer and have a recorded outcome ÷ all such leads. Leads never shared with a dealer
 *   (no follow-up consent, no dealer for the area) can't produce an outcome and are reported apart.
 * Also: per dealer, per region, freshness (median days lead → outcome recorded), weekly cohort
 * trend, outcomes learned this month, and the "moat" — how much labelled behaviour the model has.
 */

const RETRAIN_EVERY = 5; // mirrors leads/outcomes.ts (not exported there)

export type Coverage = Awaited<ReturnType<typeof coverageReport>>;

const eligible = `l.tenant_id = $1 and l.dealer_id is not null
  and l.created_at < now() - make_interval(days => $2) and l.created_at >= now() - make_interval(days => $3)`;

export function healthOf(rate: number | null, s: Pick<OutcomeSettings, "warnBelow" | "criticalBelow">, n: number): "ok" | "warning" | "critical" | "insufficient" {
  if (rate == null || n < 20) return "insufficient";
  return rate < s.criticalBelow ? "critical" : rate < s.warnBelow ? "warning" : "ok";
}

/** Tenant totals + per-dealer rows (used by the report and the nightly alerts). */
export async function coverageCore(q: Q, tenantId: string, s: OutcomeSettings) {
  const args = [tenantId, s.coverageDays, s.windowDays];
  const tot = await q.one<{ eligible: number; covered: number; unassigned: number; overdue: number; freshness: number | null }>(
    `select count(*) filter (where l.dealer_id is not null)::int eligible,
            count(o.lead_id) filter (where l.dealer_id is not null)::int covered,
            count(*) filter (where l.dealer_id is null)::int unassigned,
            count(*) filter (where l.dealer_id is not null and o.lead_id is null)::int overdue,
            (select percentile_cont(0.5) within group (order by extract(epoch from o2.recorded_at - l2.created_at) / 86400)::float
               from deal_outcomes o2 join leads l2 on l2.id = o2.lead_id where o2.tenant_id = $1 and o2.recorded_at > now() - interval '90 days') freshness
       from leads l left join deal_outcomes o on o.lead_id = l.id
      where l.tenant_id = $1 and l.created_at < now() - make_interval(days => $2) and l.created_at >= now() - make_interval(days => $3)`,
    args,
  );
  const dealers = await q.q<{ dealerId: string; name: string; city: string; region: string | null; phone: string | null; active: boolean; eligible: number; covered: number; overdue: number; openTotal: number; freshnessDays: number | null; lastOutcomeAt: Date | null; outcomes30d: number }>(
    `with e as (
       select l.dealer_id, count(*)::int eligible, count(o.lead_id)::int covered, count(*) filter (where o.lead_id is null)::int overdue
         from leads l left join deal_outcomes o on o.lead_id = l.id where ${eligible} group by 1
     ), f as (
       select l.dealer_id, percentile_cont(0.5) within group (order by extract(epoch from o.recorded_at - l.created_at) / 86400)::float fresh,
              max(o.recorded_at) last_at, count(*) filter (where o.recorded_at > now() - interval '30 days')::int n30
         from deal_outcomes o join leads l on l.id = o.lead_id where o.tenant_id = $1 and l.dealer_id is not null and o.recorded_at > now() - interval '90 days' group by 1
     ), op as (
       select dealer_id, count(*)::int n from leads where tenant_id = $1 and dealer_id is not null and status not in ('won','lost','new') group by 1
     )
     select d.id "dealerId", d.name, d.city, d.region, d.phone, d.active, coalesce(e.eligible, 0) eligible, coalesce(e.covered, 0) covered,
            coalesce(e.overdue, 0) overdue, coalesce(op.n, 0) "openTotal", f.fresh "freshnessDays", f.last_at "lastOutcomeAt", coalesce(f.n30, 0) "outcomes30d"
       from dealers d left join e on e.dealer_id = d.id left join f on f.dealer_id = d.id left join op on op.dealer_id = d.id
      where d.tenant_id = $1
      order by coalesce(e.overdue, 0) desc, d.name`,
    args,
  );
  const t = tot ?? { eligible: 0, covered: 0, unassigned: 0, overdue: 0, freshness: null };
  const rate = t.eligible ? t.covered / t.eligible : null;
  return {
    totals: {
      eligible: t.eligible, covered: t.covered, overdue: t.overdue, unassigned: t.unassigned, coverage: rate, freshnessDays: t.freshness,
      health: healthOf(rate, s, t.eligible),
      // The one definition, rendered on the card so the number can't be read two ways.
      definition: coverageDefinition(s.coverageDays),
      benchmarkNote: coverageBenchmarkNote(s.coverageDays),
      benchmarkMaturityDays: COVERAGE_MATURITY_DAYS,
    },
    dealers: dealers.map((d) => ({ ...d, coverage: d.eligible ? d.covered / d.eligible : null })),
  };
}

export async function coverageReport(q: Q, tenantId: string, opts: { overdueLimit?: number } = {}) {
  const s = await getOutcomeSettings(q, tenantId);
  const tz = await tenantTz(q, tenantId);
  const core = await coverageCore(q, tenantId, s);
  const args = [tenantId, s.coverageDays, s.windowDays];

  const regions = await q.q<{ region: string; eligible: number; covered: number; overdue: number }>(
    `select coalesce(nullif(d.region, ''), nullif(l.region, ''), 'Unknown') region, count(*)::int eligible, count(o.lead_id)::int covered, count(*) filter (where o.lead_id is null)::int overdue
       from leads l join dealers d on d.id = l.dealer_id left join deal_outcomes o on o.lead_id = l.id
      where ${eligible} group by 1 order by 2 desc`,
    args,
  );

  // Weekly cohorts by lead-created week (12 weeks): how much of each week's leads got an outcome. Weeks
  // younger than coverageDays are "maturing" — a low number there is expected, not a problem.
  const trend = await q.q<{ week: string; leads: number; covered: number; mature: boolean; recorded: number }>(
    `with w as (select generate_series(date_trunc('week', now() at time zone $2) - interval '11 weeks', date_trunc('week', now() at time zone $2), interval '1 week') wk),
     c as (
       select date_trunc('week', l.created_at at time zone $2) wk, count(*)::int leads, count(o.lead_id)::int covered
         from leads l left join deal_outcomes o on o.lead_id = l.id
        where l.tenant_id = $1 and l.dealer_id is not null and l.created_at >= now() - interval '13 weeks' group by 1
     ), r as (
       select date_trunc('week', recorded_at at time zone $2) wk, count(*)::int n from deal_outcomes where tenant_id = $1 and recorded_at >= now() - interval '13 weeks' group by 1
     )
     select to_char(w.wk, 'YYYY-MM-DD') week, coalesce(c.leads, 0) leads, coalesce(c.covered, 0) covered,
            ((w.wk + interval '7 days') at time zone $2) < now() - make_interval(days => $3) mature, coalesce(r.n, 0) recorded
       from w left join c on c.wk = w.wk left join r on r.wk = w.wk order by w.wk`,
    [tenantId, tz, s.coverageDays],
  );

  const month = await q.one<{ total: number; won: number; dealerLink: number; webhook: number; csv: number; app: number }>(
    `select count(*)::int total, count(*) filter (where converted)::int won,
            count(*) filter (where recorded_by like 'dealer:%')::int "dealerLink",
            count(*) filter (where recorded_by like 'dms:%')::int webhook,
            count(*) filter (where recorded_by like 'csv:%')::int csv,
            count(*) filter (where recorded_by not like 'dealer:%' and recorded_by not like 'dms:%' and recorded_by not like 'csv:%' or recorded_by is null)::int app
       from deal_outcomes where tenant_id = $1 and recorded_at >= date_trunc('month', now() at time zone $2) at time zone $2`,
    [tenantId, tz],
  );
  const lastMonth = await q.one<{ n: number }>(
    `select count(*)::int n from deal_outcomes where tenant_id = $1
        and recorded_at >= (date_trunc('month', now() at time zone $2) - interval '1 month') at time zone $2
        and recorded_at < now() - interval '1 month'`,
    [tenantId, tz],
  );

  const overdue = await q.q(
    `select l.id, l.name, l.product_interest "productInterest", l.city, l.status, l.created_at "createdAt", l.dealer_id "dealerId", d.name "dealerName",
            floor(extract(epoch from now() - l.created_at) / 86400)::int "ageDays"
       from leads l join dealers d on d.id = l.dealer_id left join deal_outcomes o on o.lead_id = l.id
      where ${eligible} and o.lead_id is null
      order by l.created_at asc limit $4`,
    [...args, Math.min(Math.max(opts.overdueLimit ?? 100, 1), 500)],
  );

  // The moat: labelled outcomes, how many carry pre-enquiry behaviour, and what the model learned from them.
  const moat = await q.one<{ total: number; won: number; withBehaviour: number; sessionsBefore: number; firstAt: Date | null }>(
    `select count(*)::int total, count(*) filter (where o.converted)::int won,
            count(*) filter (where b.n > 0)::int "withBehaviour", coalesce(sum(b.n), 0)::int "sessionsBefore", min(o.recorded_at) "firstAt"
       from deal_outcomes o join leads l on l.id = o.lead_id
       left join lateral (
         select count(*)::int n from session_rollup s
          where s.tenant_id = $1 and s.started_at <= l.created_at + interval '1 minute'
            and s.anon_id in (select l.anon_id where l.anon_id is not null union select anon_id from identity_links where tenant_id = $1 and identity_id = l.identity_id)
       ) b on true
      where o.tenant_id = $1`,
    [tenantId],
  );
  const models = await q.q<{ version: number; trainedOn: number; auc: number | null; baselineAuc: number | null; trigger: string | null; createdAt: Date }>(
    `select version, trained_on "trainedOn", (metrics->>'auc')::float auc, (metrics->>'baselineAuc')::float "baselineAuc", metrics->>'trigger' trigger, created_at "createdAt"
       from scoring_models where tenant_id = $1 order by version`,
    [tenantId],
  );
  const bySource = await q.q<{ source: string; n: number }>(
    `select case when recorded_by like 'dealer:%' then 'dealer_link' when recorded_by like 'dms:%' then 'webhook' when recorded_by like 'csv:%' then 'csv' else 'app' end source, count(*)::int n
       from deal_outcomes where tenant_id = $1 group by 1 order by 2 desc`,
    [tenantId],
  );
  const inbox = await q.one<{ n: number }>(`select count(*)::int n from outcome_inbox where tenant_id = $1 and state = 'pending'`, [tenantId]);
  const last = models[models.length - 1];
  const total = moat?.total ?? 0;
  const sinceTrain = last ? Math.max(0, total - last.trainedOn) : total;

  return {
    settings: { coverageDays: s.coverageDays, windowDays: s.windowDays, warnBelow: s.warnBelow, criticalBelow: s.criticalBelow, dealerOverdueAlert: s.dealerOverdueAlert },
    totals: core.totals,
    dealers: core.dealers,
    regions: regions.map((r) => ({ ...r, coverage: r.eligible ? r.covered / r.eligible : null })),
    trend: trend.map((t) => ({ ...t, coverage: t.leads ? t.covered / t.leads : null })),
    thisMonth: { ...(month ?? { total: 0, won: 0, dealerLink: 0, webhook: 0, csv: 0, app: 0 }), sameTimeLastMonth: lastMonth?.n ?? 0 },
    overdue,
    inboxPending: inbox?.n ?? 0,
    moat: {
      totalOutcomes: total,
      won: moat?.won ?? 0,
      lost: total - (moat?.won ?? 0),
      withBehaviour: moat?.withBehaviour ?? 0,
      behaviourShare: total ? (moat?.withBehaviour ?? 0) / total : null,
      sessionsBeforeEnquiry: moat?.sessionsBefore ?? 0,
      firstOutcomeAt: moat?.firstAt ?? null,
      bySource: bySource,
      models,
      latestAuc: last?.auc ?? null,
      latestBaselineAuc: last?.baselineAuc ?? null,
      modelVersions: models.length,
      minOutcomesToTrain: MIN_OUTCOMES,
      outcomesSinceLastTrain: sinceTrain,
      nextRetrainIn: total < MIN_OUTCOMES ? MIN_OUTCOMES - total : Math.max(0, RETRAIN_EVERY - sinceTrain),
    },
    generatedAt: new Date().toISOString(),
  };
}
