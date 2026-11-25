import "server-only";
import type { Q } from "@/server/db";

/**
 * Segment composition, computed in SQL over visitor_features (never raw events).
 * Every number the UI shows — and every number the LLM is allowed to quote — comes from here.
 */

export type Dist = { label: string; value: number; share: number; overallShare: number; lift: number | null };
export type Profile = {
  total: number;
  size: number;
  share: number;
  consented: number;
  excludedNoConsent: number;
  consentRate: number;
  conversionRate: number;
  overallConversionRate: number;
  avgEngagement: number;
  overallEngagement: number;
  avgSessions: number;
  overallSessions: number;
  avgPageViews: number;
  overallPageViews: number;
  avgRecencyDays: number;
  overallRecencyDays: number;
  avgHighIntent: number;
  overallHighIntent: number;
  funnel: Dist[];
  rfm: Dist[];
  regions: Dist[];
  cities: Dist[];
  devices: Dist[];
  sources: Dist[];
  affinities: Dist[];
  computedAt: string;
};

const FUNNEL_ORDER = ["aware", "engaged", "considering", "intent", "converted"];

/**
 * Profile of the visitors matching `where` (a predicate over alias vf; params start at $2 — $1 is the tenant).
 * Uses a temp table so each distribution is one grouped scan.
 */
export async function computeProfile(q: Q, tenantId: string, where: string, params: unknown[]): Promise<Profile> {
  await q.q(`drop table if exists _seg_m`);
  await q.q(
    `create temp table _seg_m on commit drop as
       select vf.anon_id from visitor_features vf where vf.tenant_id = $1 and (${where})`,
    [tenantId, ...params],
  );
  return profileOfTemp(q, tenantId);
}

/** Profile of a saved segment's current members. */
export async function segmentProfile(q: Q, tenantId: string, segmentId: string): Promise<Profile> {
  await q.q(`drop table if exists _seg_m`);
  await q.q(
    `create temp table _seg_m on commit drop as
       select sm.anon_id from segment_members sm where sm.tenant_id = $1 and sm.segment_id = $2`,
    [tenantId, segmentId],
  );
  return profileOfTemp(q, tenantId);
}

async function profileOfTemp(q: Q, tenantId: string): Promise<Profile> {
  const a = (await q.one<Record<string, number | null>>(
    `select count(*)::int total, count(m.anon_id)::int size,
            (count(m.anon_id) filter (where vf.has_marketing_consent))::int consented,
            coalesce(avg(vf.converted::int) filter (where m.anon_id is not null), 0)::float conv,
            coalesce(avg(vf.converted::int), 0)::float conv_all,
            coalesce(avg(vf.engagement_score) filter (where m.anon_id is not null), 0)::float eng,
            coalesce(avg(vf.engagement_score), 0)::float eng_all,
            coalesce(avg(vf.sessions) filter (where m.anon_id is not null), 0)::float ses,
            coalesce(avg(vf.sessions), 0)::float ses_all,
            coalesce(avg(vf.page_views) filter (where m.anon_id is not null), 0)::float pv,
            coalesce(avg(vf.page_views), 0)::float pv_all,
            coalesce(avg(vf.recency_days) filter (where m.anon_id is not null), 0)::float rec,
            coalesce(avg(vf.recency_days), 0)::float rec_all,
            coalesce(avg(vf.high_intent_actions) filter (where m.anon_id is not null), 0)::float hi,
            coalesce(avg(vf.high_intent_actions), 0)::float hi_all
       from visitor_features vf left join _seg_m m on m.anon_id = vf.anon_id
      where vf.tenant_id = $1`,
    [tenantId],
  ))!;
  const total = Number(a.total) || 0;
  const size = Number(a.size) || 0;

  const dist = async (expr: string, limit: number): Promise<Dist[]> => {
    const rows = await q.q<{ label: string; seg: number; alln: number }>(
      `select coalesce((${expr})::text, '(unknown)') as label, count(m.anon_id)::int seg, count(*)::int alln
         from visitor_features vf left join _seg_m m on m.anon_id = vf.anon_id
        where vf.tenant_id = $1
        group by 1 order by 2 desc, 3 desc limit ${limit}`,
      [tenantId],
    );
    return rows.map((r) => mk(r.label, r.seg, r.alln, size, total));
  };

  const [funnelRaw, rfm, regions, cities, devices, sources] = [
    await dist("vf.funnel_stage", 10),
    await dist("vf.rfm_segment", 10),
    await dist("vf.geo_region", 10),
    await dist("vf.geo_city", 10),
    await dist("vf.primary_device", 6),
    await dist("vf.first_source", 8),
  ];
  const funnel = FUNNEL_ORDER.map((s) => funnelRaw.find((f) => f.label === s) ?? mk(s, 0, 0, size, total));

  const aff = await q.q<{ label: string; seg: number; alln: number }>(
    `select k as label, count(m.anon_id)::int seg, count(*)::int alln
       from visitor_features vf cross join lateral jsonb_object_keys(vf.affinity) k
       left join _seg_m m on m.anon_id = vf.anon_id
      where vf.tenant_id = $1
      group by 1 order by 2 desc, 3 desc limit 12`,
    [tenantId],
  );

  return {
    total,
    size,
    share: total ? size / total : 0,
    consented: Number(a.consented) || 0,
    excludedNoConsent: size - (Number(a.consented) || 0),
    consentRate: size ? (Number(a.consented) || 0) / size : 0,
    conversionRate: Number(a.conv) || 0,
    overallConversionRate: Number(a.conv_all) || 0,
    avgEngagement: r1(a.eng),
    overallEngagement: r1(a.eng_all),
    avgSessions: r2(a.ses),
    overallSessions: r2(a.ses_all),
    avgPageViews: r2(a.pv),
    overallPageViews: r2(a.pv_all),
    avgRecencyDays: r1(a.rec),
    overallRecencyDays: r1(a.rec_all),
    avgHighIntent: r2(a.hi),
    overallHighIntent: r2(a.hi_all),
    funnel,
    rfm,
    regions: regions.filter((r) => r.value > 0),
    cities: cities.filter((r) => r.value > 0),
    devices: devices.filter((r) => r.value > 0),
    sources: sources.filter((r) => r.value > 0),
    affinities: aff.map((r) => mk(r.label, r.seg, r.alln, size, total)).filter((r) => r.value > 0),
    computedAt: new Date().toISOString(),
  };
}

function mk(label: string, seg: number, alln: number, size: number, total: number): Dist {
  const share = size ? seg / size : 0;
  const overallShare = total ? alln / total : 0;
  return { label, value: seg, share: r4(share), overallShare: r4(overallShare), lift: overallShare ? r2(share / overallShare) : null };
}
const r1 = (x: unknown) => Math.round((Number(x) || 0) * 10) / 10;
const r2 = (x: unknown) => Math.round((Number(x) || 0) * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Compact, number-exact facts for the LLM / insight panel (pre-aggregated only). */
export function profileFacts(p: Profile) {
  const top = (d: Dist[], n = 4) => d.slice(0, n).map((x) => ({ label: x.label, share: pctS(x.share), overall: pctS(x.overallShare) }));
  return {
    members: p.size,
    share_of_audience: pctS(p.share),
    marketing_consented: p.consented,
    excluded_no_consent: p.excludedNoConsent,
    conversion_rate: pctS(p.conversionRate),
    overall_conversion_rate: pctS(p.overallConversionRate),
    avg_engagement: p.avgEngagement,
    overall_engagement: p.overallEngagement,
    avg_sessions: p.avgSessions,
    overall_sessions: p.overallSessions,
    avg_days_since_visit: p.avgRecencyDays,
    overall_days_since_visit: p.overallRecencyDays,
    avg_high_intent_actions: p.avgHighIntent,
    overall_high_intent_actions: p.overallHighIntent,
    funnel_mix: p.funnel.map((f) => ({ stage: f.label, share: pctS(f.share), overall: pctS(f.overallShare) })),
    top_regions: top(p.regions),
    top_cities: top(p.cities),
    devices: top(p.devices, 3),
    top_affinities: top(p.affinities, 5),
  };
}
export const pctS = (x: number) => `${(x * 100).toFixed(1)}%`;
