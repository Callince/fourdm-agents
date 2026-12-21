import "server-only";
import { tx } from "@/server/db";
import type { Period } from "@/lib/measure";
import type { Kpi, ReachRow } from "@/components/measure/perf/shared";
import type { Scope } from "../period";

type R = { platform: string; a: string; b: string; reach: number | null };
type One = { value: number; low: number; high: number; exact: boolean };

/** One platform (or one campaign): the exact row for the period, else the largest sub-period as a floor and the sum of non-overlapping sub-periods as a ceiling. */
function onePlatform(rows: R[], p: Period): One | null {
  const ok = rows.filter((r) => r.reach != null && r.reach > 0);
  if (!ok.length) return null;
  const exact = ok.find((r) => r.a === p.from && r.b === p.to);
  if (exact) return { value: exact.reach!, low: exact.reach!, high: exact.reach!, exact: true };
  const floor = Math.max(...ok.map((r) => r.reach!));
  // ceiling: longest sub-periods first, never counting two that overlap
  const picked: R[] = [];
  for (const r of [...ok].sort((x, y) => (Date.parse(y.b) - Date.parse(y.a)) - (Date.parse(x.b) - Date.parse(x.a)) || x.a.localeCompare(y.a)))
    if (!picked.some((k) => !(r.b < k.a || r.a > k.b))) picked.push(r);
  return { value: floor, low: floor, high: Math.max(floor, picked.reduce((t, r) => t + r.reach!, 0)), exact: false };
}

/**
 * Reach for a period. Reach is not additive: only a row the platform reported for exactly this period is "observed".
 * Otherwise the largest reported sub-period is a floor and the sum of the sub-periods a ceiling ("estimated").
 * People reached on two platforms cannot be told apart, so across platforms the floor is the largest platform.
 */
export async function reachFor(s: Scope, period: Period, only?: { platform: string; campaign: string }): Promise<Kpi & { value: number | null }> {
  const rows = await tx([s.tenantId], (q) => q.q<R>(
    only
      ? `select r.platform, to_char(r.period_start, 'YYYY-MM-DD') a, to_char(r.period_end, 'YYYY-MM-DD') b, r.reach from ad_reach r
          where r.tenant_id = $1 and r.level = 'campaign' and r.platform = $4 and r.campaign = $5 and r.period_start >= $2::date and r.period_end <= $3::date`
      : `select r.platform, to_char(r.period_start, 'YYYY-MM-DD') a, to_char(r.period_end, 'YYYY-MM-DD') b, r.reach from ad_reach r
          where r.tenant_id = $1 and r.level = 'account' and r.period_start >= $2::date and r.period_end <= $3::date
            and r.platform in (select distinct platform from dim_entity where campaign_id = $4 and level = 'campaign')`,
    only ? [s.tenantId, period.from, period.to, only.platform, only.campaign] : [s.tenantId, period.from, period.to, s.campaignId]));
  const by = new Map<string, R[]>();
  for (const r of rows) by.set(r.platform, [...(by.get(r.platform) ?? []), r]);
  const per = [...by.values()].map((v) => onePlatform(v, period)).filter((x): x is One => !!x);
  if (!per.length) return { value: null, now: null, before: null, change: null, basis: "observed", note: "The platforms reported no reach for a period inside these dates." };
  if (per.length === 1 && per[0].exact) return { value: per[0].value, now: per[0].value, before: null, change: null, basis: "observed" };
  const value = Math.max(...per.map((x) => x.value)), high = per.reduce((t, x) => t + x.high, 0);
  const note = per.length > 1
    ? (per.every((x) => x.exact) ? "People reached on more than one platform cannot be de-duplicated: the figure is the largest single platform, the range runs up to the sum of the platforms."
      : "Reach cannot be added up. The figure is the largest single reported period on one platform (a floor); the range runs up to the sum of the reported periods and platforms.")
    : "The platform reported no reach for exactly these dates. The figure is its largest single reported period (a floor); the range runs up to the sum of the reported periods.";
  return { value, now: value, before: null, change: null, basis: "estimated", low: value, high, note };
}

/** Reach rows of one campaign that overlap the period, as the platform reported them. */
export const reachRows = (s: Scope, period: Period, platform: string, campaign: string) => tx([s.tenantId], (q) => q.q<ReachRow>(
  `select level, campaign, adset, to_char(period_start, 'YYYY-MM-DD') period_start, to_char(period_end, 'YYYY-MM-DD') period_end, reach, frequency, impressions
     from ad_reach where tenant_id = $1 and platform = $2 and campaign = $3 and level in ('campaign', 'adset') and period_end >= $4::date and period_start <= $5::date
    order by level, (period_end - period_start) desc, period_start limit 60`, [s.tenantId, platform, campaign, period.from, period.to]));
