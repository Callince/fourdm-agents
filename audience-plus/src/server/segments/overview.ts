import "server-only";
import { tx } from "@/server/db";
import { RULE_FIELDS } from "./rules";

/** "Audience at a glance" — visitor_features + event_rollup only. */
export async function audienceOverview(tenantId: string) {
  return tx([tenantId], async (q) => {
    const t = (await q.one<Record<string, number>>(
      `select count(*)::int visitors, count(*) filter (where has_marketing_consent)::int consented,
              count(*) filter (where converted)::int converted, coalesce(avg(engagement_score), 0)::float avg_engagement,
              count(*) filter (where recency_days <= 30)::int active_30d, count(*) filter (where lead_id is not null)::int with_lead
         from visitor_features where tenant_id = $1`,
      [tenantId],
    ))!;
    const dist = (col: string, limit = 10) =>
      q.q<{ label: string; value: number }>(
        `select coalesce(${col}::text, '(unknown)') label, count(*)::int value from visitor_features where tenant_id = $1 group by 1 order by 2 desc limit ${limit}`,
        [tenantId],
      );
    const stages = ["aware", "engaged", "considering", "intent", "converted"];
    const funnelRaw = await dist("funnel_stage");
    const funnel = stages.map((s) => ({ label: s, value: funnelRaw.find((f) => f.label === s)?.value ?? 0 }));
    const rfm = await q.q<{ label: string; value: number; avg_engagement: number; conversion: number }>(
      `select coalesce(rfm_segment, '(unscored)') label, count(*)::int value, avg(engagement_score)::float avg_engagement, avg(converted::int)::float conversion
         from visitor_features where tenant_id = $1 group by 1 order by 2 desc`,
      [tenantId],
    );
    const affinities = await q.q<{ label: string; value: number; views: number }>(
      `select k label, count(*)::int value, sum(v::float)::int views from visitor_features, jsonb_each_text(affinity) x(k, v)
        where tenant_id = $1 group by 1 order by 2 desc limit 10`,
      [tenantId],
    );
    const regions = await dist("geo_region", 10);
    const cities = await dist("geo_city", 10);
    const devices = await dist("primary_device", 5);
    const sources = await dist("first_source", 8);
    const trend = await q.q<{ label: string; sessions: number; visitors: number }>(
      `select to_char(period_start, 'YYYY-MM-DD') label, sum(value)::int sessions, sum(visitors)::int visitors
         from event_rollup where tenant_id = $1 and period = 'day' and metric = 'sessions' and dim_key = ''
          and period_start >= (select coalesce(max(period_start), now()) from event_rollup where tenant_id = $1 and period = 'day' and metric = 'sessions') - interval '29 days'
        group by 1 order by 1`,
      [tenantId],
    );
    return { totals: t, funnel, rfm, affinities, regions, cities, devices, sources, trend };
  });
}

/** Rule fields for the builder + distinct values for enum fields and affinity keys. */
export async function audienceFields(tenantId: string) {
  const enumCols = RULE_FIELDS.filter((f) => f.type === "enum" && !f.options).map((f) => f.key);
  const values = await tx([tenantId], async (q) => {
    const out: Record<string, { value: string; count: number }[]> = {};
    for (const col of enumCols) {
      const f = RULE_FIELDS.find((x) => x.key === col)!;
      out[col] = (
        await q.q<{ value: string; count: number }>(
          `select ${f.expr}::text as value, count(*)::int count from visitor_features vf where vf.tenant_id = $1 and ${f.expr} is not null group by 1 order by 2 desc limit 200`,
          [tenantId],
        )
      ).map((r) => ({ value: r.value, count: r.count }));
    }
    out.affinity = await q.q<{ value: string; count: number }>(
      `select k as value, count(*)::int count from visitor_features vf, jsonb_object_keys(vf.affinity) k where vf.tenant_id = $1 group by 1 order by 2 desc limit 100`,
      [tenantId],
    );
    return out;
  });
  return {
    fields: RULE_FIELDS.map(({ expr: _expr, ...f }) => ({ ...f, values: f.options ? f.options.map((o) => ({ value: o, count: null })) : (values[f.key] ?? undefined) })),
  };
}
