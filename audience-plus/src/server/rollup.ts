import "server-only";
import { tx, sys } from "./db";

/**
 * Rollup Engine (§2, §3). Raw events → three rollup tables:
 *   session_rollup    one row per session (path, products, intent actions, context)
 *   event_rollup      (period, metric, dim_key, dim_value) → value, visitors
 *   visitor_features  one feature vector per visitor (RFM, affinity, funnel stage, geo, device)
 * Everything downstream — dashboards, assessments, the LLM, segmentation, lead implicit
 * scoring — reads these, never event_raw.
 *
 * Incremental: a run recomputes only sessions that received events since the last
 * successful run, then the days those sessions touch, then the visitors in them.
 */

const HIGH_INTENT = `('price_calculator_use','dealer_locator_used','dealer_selected','get_directions_click','whatsapp_click_to_chat','callback_request','tel_link_click','form_view','form_submit','configurator_interaction')`;

export type RollupResult = { sessions: number; days: number; visitors: number; events: number; ms: number };

const running = new Set<string>();

export async function runRollup(tenantId: string, kind: "hourly" | "nightly" | "manual" | "ingest" = "manual", opts: { full?: boolean } = {}): Promise<RollupResult> {
  if (running.has(tenantId)) return { sessions: 0, days: 0, visitors: 0, events: 0, ms: 0 };
  running.add(tenantId);
  const t0 = Date.now();
  const scope = [tenantId];
  const run = await tx(scope, (q) =>
    q.one<{ id: string }>(`insert into rollup_runs (tenant_id, kind) values ($1,$2) returning id`, [tenantId, kind]),
  );
  try {
    const since = opts.full
      ? "1970-01-01T00:00:00Z"
      : ((await tx(scope, (q) =>
          q.one<{ t: string }>(
            `select coalesce(max(started_at), '1970-01-01'::timestamptz)::text as t from rollup_runs where tenant_id = $1 and status = 'ok'`,
            [tenantId],
          ),
        ))?.t ?? "1970-01-01T00:00:00Z");

    // Fresh planner statistics after bulk loads: without them Postgres assumes 1-row tables and picks
    // nested loops, turning a 1-year rebuild from seconds into minutes.
    const pendingEvents = (await tx(scope, (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and received_at >= $2`, [tenantId, since])))?.n ?? 0;
    if (pendingEvents > 5000) await sys(`analyze event_raw, session_rollup, visitor_features, consent_records, leads, deal_outcomes, identity_links`).catch(() => {});

    const res = await tx(scope, async (q0) => {
      // ROLLUP_DEBUG=1 logs each statement's duration (profiling large tenants).
      const q: typeof q0 = process.env.ROLLUP_DEBUG
        ? {
            q: async (sql, params) => { const t = Date.now(); const r = await q0.q(sql, params); console.log(`[rollup] ${Date.now() - t}ms ${sql.replace(/\s+/g, " ").slice(0, 100)}`); return r as never; },
            one: async (sql, params) => { const t = Date.now(); const r = await q0.one(sql, params); console.log(`[rollup] ${Date.now() - t}ms ${sql.replace(/\s+/g, " ").slice(0, 100)}`); return r as never; },
          }
        : q0;
      // Bulk set-based work: hash/merge joins are always right here; never let a stale estimate pick nested loops.
      await q0.q(`set local enable_nestloop = off`);
      // 1 ── sessions touched since the last run
      await q.q(`create temp table _touched on commit drop as
        select distinct session_id from event_raw where tenant_id = $1 and received_at >= $2`, [tenantId, since]);
      await q.q(`analyze _touched`);
      const touched = (await q.one<{ n: number }>(`select count(*)::int n from _touched`))!.n;
      const events = (await q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and received_at >= $2`, [tenantId, since]))!.n;
      // Nothing new to roll up, but consent and lead flags still move on quiet days — a withdrawal
      // recorded with no browsing behind it must still reach visitor_features, or segment rules on
      // has_marketing_consent go stale. (Activation is safe either way: buildAudience re-checks
      // consent_records live.) The pass is whole-tenant and cheap, so run it before returning.
      if (touched === 0) {
        await refreshScoresAndConsent(q, tenantId);
        return { sessions: 0, days: 0, visitors: 0, events: 0 };
      }

      await q.q(
        `insert into session_rollup (tenant_id, session_id, anon_id, started_at, ended_at, duration_s, page_views, events, path, products, topics, search_terms,
            device, browser, geo_region, geo_city, utm_source, utm_medium, utm_campaign, referrer, landing_page, is_new,
            max_scroll, video_completes, downloads, calc_uses, dealer_locator, whatsapp, comparisons, form_starts, form_submits, converted, exit_page)
         select e.tenant_id, e.session_id, min(e.anon_id), min(e.ts), max(e.ts),
            greatest(extract(epoch from max(e.ts) - min(e.ts))::int,
                     coalesce(sum((e.payload->>'seconds')::int) filter (where e.event_type = 'time_on_page' and (e.payload->>'seconds') ~ '^[0-9]{1,6}$'), 0)::int),
            count(*) filter (where e.event_type = 'page_view'),
            count(*),
            coalesce((array_agg(e.payload->>'path' order by e.ts) filter (where e.event_type = 'page_view' and e.payload ? 'path'))[1:40], '{}'),
            coalesce(array_agg(distinct e.payload->>'product') filter (where e.payload ? 'product'), '{}'),
            coalesce(array_agg(distinct e.payload->>'topic') filter (where e.payload ? 'topic'), '{}'),
            coalesce(array_agg(distinct lower(e.payload->>'term')) filter (where e.event_type in ('search_query','zero_result_search') and e.payload ? 'term'), '{}'),
            max(e.payload->>'device') filter (where e.event_type = 'session_start'),
            max(e.payload->>'browser') filter (where e.event_type = 'session_start'),
            max(e.payload->>'geo_region') filter (where e.event_type = 'session_start'),
            max(e.payload->>'geo_city') filter (where e.event_type = 'session_start'),
            max(e.payload->>'utm_source') filter (where e.event_type = 'session_start'),
            max(e.payload->>'utm_medium') filter (where e.event_type = 'session_start'),
            max(e.payload->>'utm_campaign') filter (where e.event_type = 'session_start'),
            max(e.payload->>'referrer') filter (where e.event_type = 'session_start'),
            max(e.payload->>'landing_page') filter (where e.event_type = 'session_start'),
            coalesce(bool_or((e.payload->>'is_new')::boolean) filter (where e.event_type = 'session_start'), true),
            coalesce(max((e.payload->>'depth')::int) filter (where e.event_type = 'scroll_depth'), 0),
            count(*) filter (where e.event_type = 'video_complete'),
            count(*) filter (where e.event_type in ('brochure_download','material_download_complete')),
            count(*) filter (where e.event_type = 'price_calculator_use'),
            count(*) filter (where e.event_type in ('dealer_locator_used','dealer_selected','get_directions_click')),
            count(*) filter (where e.event_type = 'whatsapp_click_to_chat'),
            count(*) filter (where e.event_type in ('comparison_added','comparison_view')),
            count(*) filter (where e.event_type = 'form_view'),
            count(*) filter (where e.event_type = 'form_submit'),
            bool_or(e.event_type in ('form_submit','purchase')),
            (array_agg(e.payload->>'path' order by e.ts desc) filter (where e.event_type = 'page_view'))[1]
          from event_raw e
         where e.tenant_id = $1 and e.session_id in (select session_id from _touched)
         group by e.tenant_id, e.session_id
         on conflict (tenant_id, session_id) do update set
            anon_id = excluded.anon_id, started_at = excluded.started_at, ended_at = excluded.ended_at, duration_s = excluded.duration_s,
            page_views = excluded.page_views, events = excluded.events, path = excluded.path, products = excluded.products, topics = excluded.topics,
            search_terms = excluded.search_terms, device = coalesce(excluded.device, session_rollup.device), browser = coalesce(excluded.browser, session_rollup.browser),
            geo_region = coalesce(excluded.geo_region, session_rollup.geo_region), geo_city = coalesce(excluded.geo_city, session_rollup.geo_city),
            utm_source = coalesce(excluded.utm_source, session_rollup.utm_source), utm_medium = coalesce(excluded.utm_medium, session_rollup.utm_medium),
            utm_campaign = coalesce(excluded.utm_campaign, session_rollup.utm_campaign), referrer = coalesce(excluded.referrer, session_rollup.referrer),
            landing_page = coalesce(excluded.landing_page, session_rollup.landing_page), is_new = excluded.is_new, max_scroll = excluded.max_scroll,
            video_completes = excluded.video_completes, downloads = excluded.downloads, calc_uses = excluded.calc_uses, dealer_locator = excluded.dealer_locator,
            whatsapp = excluded.whatsapp, comparisons = excluded.comparisons, form_starts = excluded.form_starts, form_submits = excluded.form_submits,
            converted = excluded.converted, exit_page = excluded.exit_page`,
        [tenantId],
      );

      // 2 ── days touched → recompute day-level metric rollups for those days
      await q.q(`create temp table _days on commit drop as
        select distinct date_trunc('day', started_at) as d from session_rollup
         where tenant_id = $1 and session_id in (select session_id from _touched)`, [tenantId]);
      await q.q(`analyze _days`);
      const days = (await q.one<{ n: number }>(`select count(*)::int n from _days`))!.n;
      await q.q(`delete from event_rollup where tenant_id = $1 and period = 'day' and period_start in (select d from _days)`, [tenantId]);

      // Extract each JSON field once; every metric below then scans plain columns.
      await q.q(
        `create temp table _ev on commit drop as
         select ts as ts_col, date_trunc('day', ts) as d, anon_id, session_id, event_type,
                payload->>'topic' topic, payload->>'path' path, payload->>'product' product, lower(payload->>'term') term,
                payload->>'depth' depth, coalesce(payload->>'video_id','video') video_id, coalesce(payload->>'percent','0') pct,
                payload->>'download_type' dl, coalesce(payload->>'form_id','form') form_id, coalesce(payload->>'field','?') field,
                coalesce(payload->>'last_field','?') last_field, coalesce(payload->>'label', payload->>'button_id') label, payload->>'name' cname
           from event_raw
          where tenant_id = $1 and ts >= (select min(d) from _days) and ts < (select max(d) from _days) + interval '1 day'
            and date_trunc('day', ts) in (select d from _days)`,
        [tenantId],
      );
      await q.q(`analyze _ev`);
      await q.q(
        `create temp table _ss on commit drop as
         select started_at as ts_col, date_trunc('day', started_at) as d, * from session_rollup
          where tenant_id = $1 and date_trunc('day', started_at) in (select d from _days)`,
        [tenantId],
      );
      await q.q(`analyze _ss`);

      const dayInsert = (metric: string, dimKey: string, dimExpr: string, valueExpr: string, visitorsExpr: string, from: "_ev" | "_ss", where = "true") =>
        q.q(
          `insert into event_rollup (tenant_id, period, period_start, metric, dim_key, dim_value, value, visitors)
           select $1::uuid, 'day', d, '${metric}', '${dimKey}', coalesce((${dimExpr})::text, '(none)'), ${valueExpr}, ${visitorsExpr}
             from ${from} where ${where}
            group by d, 6
           on conflict (tenant_id, period, period_start, metric, dim_key, dim_value)
           do update set value = excluded.value, visitors = excluded.visitors`,
          [tenantId],
        );

      const ev = "_ev" as const;
      const ss = "_ss" as const;

      await dayInsert("events", "event_type", "event_type", "count(*)", "count(distinct anon_id)", ev);
      await dayInsert("sessions", "", "''", "count(*)", "count(distinct anon_id)", ss);
      await dayInsert("new_visitors", "", "''", "count(distinct anon_id) filter (where is_new)", "count(distinct anon_id) filter (where is_new)", ss);
      await dayInsert("conversions", "", "''", "count(*) filter (where converted)", "count(distinct anon_id) filter (where converted)", ss);
      for (const [key, col] of [["device", "device"], ["geo_region", "geo_region"], ["geo_city", "geo_city"], ["utm_source", "utm_source"], ["utm_campaign", "utm_campaign"], ["landing_page", "landing_page"]]) {
        await dayInsert("sessions", key, col, "count(*)", "count(distinct anon_id)", ss);
        await dayInsert("conversions", key, col, "count(*) filter (where converted)", "count(distinct anon_id) filter (where converted)", ss);
        await dayInsert("engaged_sessions", key, col, "count(*) filter (where page_views >= 2 or duration_s >= 60)", "count(distinct anon_id) filter (where page_views >= 2 or duration_s >= 60)", ss);
      }
      await dayInsert("session_seconds", "", "''", "sum(duration_s)", "count(distinct anon_id)", ss);
      await dayInsert("hour_of_day", "device_hour", "coalesce(device,'unknown') || '|' || extract(hour from ts_col)::int", "count(*)", "count(distinct anon_id)", ss);
      await dayInsert("weekday", "device_dow", "coalesce(device,'unknown') || '|' || extract(isodow from ts_col)::int", "count(*)", "count(distinct anon_id)", ss);
      await dayInsert("page_views", "topic", "topic", "count(*)", "count(distinct anon_id)", ev, "event_type = 'page_view'");
      await dayInsert("page_views", "path", "path", "count(*)", "count(distinct anon_id)", ev, "event_type = 'page_view'");
      await dayInsert("product_views", "product", "product", "count(*)", "count(distinct anon_id)", ev, "event_type = 'product_view'");
      await dayInsert("search_term", "term", "term", "count(*)", "count(distinct anon_id)", ev, "event_type = 'search_query'");
      await dayInsert("zero_result_term", "term", "term", "count(*)", "count(distinct anon_id)", ev, "event_type = 'zero_result_search'");
      await dayInsert("scroll_depth", "depth", "depth", "count(*)", "count(distinct anon_id)", ev, "event_type = 'scroll_depth'");
      await dayInsert("video_progress", "video_percent", "video_id || '|' || pct", "count(*)", "count(distinct anon_id)", ev, "event_type = 'video_progress'");
      await dayInsert("video_starts", "video", "video_id", "count(*)", "count(distinct anon_id)", ev, "event_type = 'video_play'");
      await dayInsert("video_completes", "video", "video_id", "count(*)", "count(distinct anon_id)", ev, "event_type = 'video_complete'");
      await dayInsert("downloads", "download_type", "dl", "count(*)", "count(distinct anon_id)", ev, "event_type in ('brochure_download','material_download_complete')");
      await dayInsert("form_views", "form", "form_id", "count(*)", "count(distinct anon_id)", ev, "event_type = 'form_view'");
      await dayInsert("form_submits", "form", "form_id", "count(*)", "count(distinct anon_id)", ev, "event_type = 'form_submit'");
      await dayInsert("field_focus", "form_field", "form_id || '|' || field", "count(*)", "count(distinct anon_id)", ev, "event_type = 'field_focus'");
      await dayInsert("field_complete", "form_field", "form_id || '|' || field", "count(*)", "count(distinct anon_id)", ev, "event_type = 'field_complete'");
      await dayInsert("field_error", "form_field", "form_id || '|' || field", "count(*)", "count(distinct anon_id)", ev, "event_type = 'field_error'");
      await dayInsert("form_abandon", "form_field", "form_id || '|' || last_field", "count(*)", "count(distinct anon_id)", ev, "event_type = 'form_abandon'");
      await dayInsert("button_click", "label", "label", "count(*)", "count(distinct anon_id)", ev, "event_type = 'button_click'");
      await dayInsert("rage_click", "label", "label", "count(*)", "count(distinct anon_id)", ev, "event_type = 'repeated_click'");
      await dayInsert("custom_event", "name", "cname", "count(*)", "count(distinct anon_id)", ev, "event_type = 'custom'");
      // high-intent actions per geography (Geo Action Density)
      await q.q(
        `insert into event_rollup (tenant_id, period, period_start, metric, dim_key, dim_value, value, visitors)
         select $1::uuid, 'day', e.d, 'geo_action', 'region_action',
                coalesce(s.geo_region, '(unknown)') || '|' || e.event_type, count(*), count(distinct e.anon_id)
           from _ev e join _ss s on s.session_id = e.session_id
          where e.event_type in ${HIGH_INTENT}
          group by 3, 6
         on conflict (tenant_id, period, period_start, metric, dim_key, dim_value) do update set value = excluded.value, visitors = excluded.visitors`,
        [tenantId],
      );

      // hourly grain for the last 48h (operational sparklines)
      await q.q(`delete from event_rollup where tenant_id = $1 and period = 'hour' and period_start >= now() - interval '48 hours'`, [tenantId]);
      await q.q(
        `insert into event_rollup (tenant_id, period, period_start, metric, dim_key, dim_value, value, visitors)
         select $1, 'hour', date_trunc('hour', ts), 'events', '', '', count(*), count(distinct anon_id)
           from event_raw where tenant_id = $1 and ts >= now() - interval '48 hours' group by 3
         on conflict (tenant_id, period, period_start, metric, dim_key, dim_value) do update set value = excluded.value, visitors = excluded.visitors`,
        [tenantId],
      );

      // 3 ── visitor feature vectors for everyone in a touched session
      await q.q(`create temp table _vis on commit drop as
        select distinct anon_id from session_rollup where tenant_id = $1 and session_id in (select session_id from _touched)`, [tenantId]);
      await q.q(`analyze _vis`);
      await q.q(
        `insert into visitor_features (tenant_id, anon_id, first_seen, last_seen, sessions, page_views, total_time_s, avg_scroll, video_completes,
            downloads, high_intent_actions, comparisons, recency_days, engagement_score, affinity, top_affinity, primary_device, device_mix,
            geo_region, geo_city, first_source, first_campaign, converted, funnel_stage, updated_at)
         with s as (
           select * from session_rollup where tenant_id = $1 and anon_id in (select anon_id from _vis)
         ), agg as (
           select anon_id, min(started_at) first_seen, max(ended_at) last_seen, count(*)::int sessions, sum(page_views)::int page_views,
                  sum(duration_s)::int total_time_s, avg(max_scroll)::float avg_scroll, sum(video_completes)::int video_completes,
                  sum(downloads)::int downloads, sum(calc_uses + dealer_locator + whatsapp + form_starts)::int high_intent,
                  sum(comparisons)::int comparisons, bool_or(converted) converted,
                  (array_agg(device order by started_at desc))[1] last_device,
                  (array_agg(geo_region order by started_at desc) filter (where geo_region is not null))[1] geo_region,
                  (array_agg(geo_city order by started_at desc) filter (where geo_city is not null))[1] geo_city,
                  (array_agg(coalesce(utm_source, case when referrer is null or referrer = '' then 'direct' else 'referral' end) order by started_at))[1] first_source,
                  (array_agg(utm_campaign order by started_at))[1] first_campaign
             from s group by anon_id
         ), aff as (
           select anon_id, jsonb_object_agg(topic, n) affinity, (array_agg(topic order by n desc))[1] top
             from (select anon_id, t topic, count(*) n from s, unnest(topics || products) t group by 1, 2) x group by anon_id
         ), dev as (
           select anon_id, jsonb_object_agg(coalesce(device,'unknown'), n) mix, (array_agg(coalesce(device,'unknown') order by n desc))[1] primary_device
             from (select anon_id, device, count(*) n from s group by 1, 2) x group by anon_id
         )
         select $1, a.anon_id, a.first_seen, a.last_seen, a.sessions, a.page_views, a.total_time_s, coalesce(a.avg_scroll, 0), a.video_completes,
                a.downloads, a.high_intent, a.comparisons, greatest(0, extract(day from now() - a.last_seen))::int,
                least(100, round((10 * ln(1 + a.page_views) + least(25, a.total_time_s / 60.0) + 12 * coalesce(a.avg_scroll, 0) / 100
                   + 6 * a.video_completes + 8 * a.downloads + 9 * a.high_intent + 5 * a.comparisons + 4 * ln(1 + a.sessions))::numeric, 1))::float,
                coalesce(f.affinity, '{}'), f.top, coalesce(d.primary_device, a.last_device), coalesce(d.mix, '{}'),
                a.geo_region, a.geo_city, a.first_source, a.first_campaign, a.converted,
                case when a.converted then 'converted'
                     when a.high_intent > 0 then 'intent'
                     when a.comparisons > 0 or a.downloads > 0 or a.page_views >= 6 then 'considering'
                     when a.page_views >= 3 or a.sessions >= 2 then 'engaged'
                     else 'aware' end,
                now()
           from agg a left join aff f using (anon_id) left join dev d using (anon_id)
         on conflict (tenant_id, anon_id) do update set
           first_seen = excluded.first_seen, last_seen = excluded.last_seen, sessions = excluded.sessions, page_views = excluded.page_views,
           total_time_s = excluded.total_time_s, avg_scroll = excluded.avg_scroll, video_completes = excluded.video_completes,
           downloads = excluded.downloads, high_intent_actions = excluded.high_intent_actions, comparisons = excluded.comparisons,
           recency_days = excluded.recency_days, engagement_score = excluded.engagement_score, affinity = excluded.affinity,
           top_affinity = excluded.top_affinity, primary_device = excluded.primary_device, device_mix = excluded.device_mix,
           geo_region = excluded.geo_region, geo_city = excluded.geo_city, first_source = excluded.first_source,
           first_campaign = excluded.first_campaign, converted = excluded.converted, funnel_stage = excluded.funnel_stage, updated_at = now()`,
        [tenantId],
      );
      const visitors = (await q.one<{ n: number }>(`select count(*)::int n from _vis`))!.n;

      await refreshScoresAndConsent(q, tenantId);
      return { sessions: touched, days, visitors, events };
    });

    const ms = Date.now() - t0;
    await tx(scope, (q) =>
      q.q(`update rollup_runs set status = 'ok', finished_at = now(), events_processed = $2, duration_ms = $3 where id = $1`, [run!.id, res.events, ms]),
    );
    return { ...res, ms };
  } catch (e) {
    await tx(scope, (q) =>
      q.q(`update rollup_runs set status = 'failed', finished_at = now(), error = $2 where id = $1`, [run!.id, String((e as Error).message).slice(0, 500)]),
    ).catch(() => {});
    throw e;
  } finally {
    running.delete(tenantId);
  }
}

/** Whole-tenant passes: RFM quintiles, recency refresh, consent + lead flags. Cheap enough to run every time. */
async function refreshScoresAndConsent(q: import("./db").Q, tenantId: string) {
  await q.q(
    `with r as (
       select anon_id,
              ntile(5) over (order by last_seen) r,
              ntile(5) over (order by sessions) f,
              ntile(5) over (order by engagement_score) e
         from visitor_features where tenant_id = $1
     )
     update visitor_features v set r_score = r.r, f_score = r.f, e_score = r.e,
       recency_days = greatest(0, extract(day from now() - v.last_seen))::int,
       rfm_segment = case
         when r.r >= 4 and r.f >= 4 and r.e >= 4 then 'Champions'
         when r.f >= 4 and r.e >= 3 then 'Loyal researchers'
         when r.r >= 4 and r.f <= 2 then 'Promising newcomers'
         when r.r <= 2 and r.f >= 3 then 'At risk'
         when r.r <= 2 and r.f <= 2 then 'Hibernating'
         else 'Needs attention' end
     from r where v.tenant_id = $1 and v.anon_id = r.anon_id`,
    [tenantId],
  );
  // Latest consent state per purpose (a later withdrawal wins over an earlier grant) — one hash join, not a per-visitor lookup.
  await q.q(
    `with latest as (
       select distinct on (anon_id, category) anon_id, category, granted and withdrawn_at is null as ok
         from consent_records where tenant_id = $1 and category in ('marketing','analytics') order by anon_id, category, granted_at desc
     ), agg as (
       select anon_id, coalesce(bool_or(ok) filter (where category = 'marketing'), false) m, coalesce(bool_or(ok) filter (where category = 'analytics'), false) a
         from latest group by anon_id
     )
     update visitor_features v set has_marketing_consent = agg.m, has_analytics_consent = agg.a
       from agg where v.tenant_id = $1 and v.anon_id = agg.anon_id and (v.has_marketing_consent is distinct from agg.m or v.has_analytics_consent is distinct from agg.a)`,
    [tenantId],
  );
  await q.q(
    `update visitor_features v set has_marketing_consent = false, has_analytics_consent = false
      where v.tenant_id = $1 and (v.has_marketing_consent or v.has_analytics_consent)
        and not exists (select 1 from consent_records c where c.tenant_id = $1 and c.anon_id = v.anon_id and c.category in ('marketing','analytics'))`,
    [tenantId],
  );
  await q.q(
    `update visitor_features v set lead_id = l.id
       from (select distinct on (anon_id) anon_id, id from leads where tenant_id = $1 and anon_id is not null order by anon_id, created_at desc) l
      where v.tenant_id = $1 and v.anon_id = l.anon_id and v.lead_id is distinct from l.id`,
    [tenantId],
  );
}

/** Every tenant, for the scheduler. */
export async function allTenantIds() {
  return (await sys<{ id: string }>(`select id from tenants order by created_at`)).map((r) => r.id);
}
