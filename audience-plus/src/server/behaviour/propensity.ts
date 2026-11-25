import "server-only";
import { tx, type Q } from "@/server/db";
import {
  PROPENSITY_HOLDOUT, PROPENSITY_KS, PROPENSITY_MIN_AUC, PROPENSITY_MIN_CONVERSIONS, type PropensityK,
} from "@/lib/experience";
import { auc, baseRate, brier, calibration, gbdtFit, gbdtPredict, type Gbdt } from "./models";

/**
 * Science engine, step 4: conversion propensity (spec §5.4). A gradient-boosted model estimates the
 * chance a session converts from its first k events only, so Audience+ can act while the visitor is
 * still on the site.
 *
 * Two things make this honest rather than decorative:
 *
 *  1. The feature window is cut at the conversion itself. A converting session's lead carries a
 *     created_at, and no event at or after it enters the features — otherwise the model would be
 *     shown the form submit it is supposed to predict and would score a meaningless AUC near 1.
 *  2. The holdout is the recent end of the window, never a random split. Behaviour drifts with
 *     campaigns and site changes, so a random split flatters the model.
 *
 * A model that misses either gate (AUC ≥ 0.70, Brier better than the base rate) is stored with
 * `passed = false` and its reason, and nothing reads it. The UI then says why there is no score
 * instead of showing one we don't trust.
 *
 * Two variants are fit, because the spec asks propensity to do two different jobs:
 *
 *  - `propensity` — the spec's first-k model. Used at form submit, where it joins the lead's
 *    implicit score. On seeded data it reaches AUC ~0.98, but almost all of its gain comes from
 *    form-field events, and touching a form is a precondition of submitting one. It is a good
 *    lead-scoring signal and a poor early-warning one.
 *  - `propensity_preform` — the same features, with the window cut at the visitor's FIRST
 *    form-field event and field features therefore empty. It has to predict from browsing alone:
 *    pages, scroll, sections, key interactions, friction. This is the one worth acting on
 *    mid-session, and it is the honest measure of whether behaviour predicts intent at all.
 */

const LR = 0.08; // must match the value gbdtFit was called with

export type Kind = "propensity" | "propensity_preform";
export const KINDS: Kind[] = ["propensity", "propensity_preform"];
export const KIND_LABEL: Record<Kind, string> = {
  propensity: "At form submit (lead scoring)",
  propensity_preform: "Before the form (in-session)",
};

export const FEATURES = [
  "ev_click", "ev_rage", "ev_dead", "ev_error", "ev_field",
  "sel_distinct", "field_distinct", "field_ms", "span_s",
  "pages", "pv_views", "max_scroll", "lcp_ms", "inp_ms", "cls",
  "sections_reached", "section_ms",
  "ch_paid", "ch_seo", "ch_direct", "dev_mobile", "dev_tablet",
] as const;

// started_at is kept as epoch ms: the driver hands back a Date, and the time split must not
// depend on how a timestamp happens to stringify.
type Row = { session_id: string; startedAt: number; y: number; x: number[] };

/**
 * Per-session features from the first k events. One pass per source table, joined in memory on
 * session_id — clearer than a single query and, with the semi-join on bx_sessions, no slower.
 */
async function dataset(q: Q, tenantId: string, k: number, days: number, includeSynthetic: boolean, kind: Kind = "propensity"): Promise<Row[]> {
  await q.q(`set local enable_nestloop = off`);
  const syn = includeSynthetic ? "" : " and not s.synthetic";
  // The pre-form cut: the earliest of the lead row and the session's first form-field event.
  // Expressed once here and reused by every CTE below, so the two variants cannot drift apart.
  const cutExpr = kind === "propensity_preform"
    ? `least(coalesce(l.created_at, now()), coalesce((select min(e2.ts) from bx_events e2 where e2.tenant_id = s.tenant_id and e2.session_id = s.session_id and e2.type = 'field'), now()))`
    : `coalesce(l.created_at, now())`;
  // With the window cut before any form interaction, field events cannot appear — the filter is
  // belt and braces so a future change to the cut cannot quietly reintroduce them.
  const evFilter = kind === "propensity_preform" ? ` and e.type <> 'field'` : "";
  const sessions = await q.q<{
    session_id: string; started_at: string | Date; channel: string; device: string | null; converted: boolean; cut_ts: string | Date;
  }>(
    `select s.session_id, s.started_at, s.channel, s.device, s.converted,
            ${cutExpr} cut_ts
       from bx_sessions s
       left join leads l on l.tenant_id = s.tenant_id and l.id = s.lead_id
      where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval${syn}
      order by s.started_at
      limit 100000`,
    [tenantId, String(days)],
  );
  if (!sessions.length) return [];

  const ev = await q.q<{
    session_id: string; clicks: number; rage: number; dead: number; err: number; fields: number;
    sel_distinct: number; field_distinct: number; field_ms: number; span_s: number; pages: number;
  }>(
    `with s as (select s.session_id, s.started_at, ${cutExpr} cut_ts
                 from bx_sessions s
                 left join leads l on l.tenant_id = s.tenant_id and l.id = s.lead_id
                where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval${syn}),
          e as (select e.session_id, e.type, e.selector, e.field, e.ms, e.ts, e.path_t, s.started_at,
                       row_number() over (partition by e.session_id order by e.ts, e.seq) rn
                  from bx_events e join s on s.session_id = e.session_id
                 where e.tenant_id = $1 and e.ts < s.cut_ts${evFilter})
     select session_id,
            count(*) filter (where type = 'click')::int clicks,
            count(*) filter (where type = 'rage')::int rage,
            count(*) filter (where type = 'dead')::int dead,
            count(*) filter (where type = 'error_click')::int err,
            count(*) filter (where type = 'field')::int fields,
            count(distinct selector)::int sel_distinct,
            count(distinct field)::int field_distinct,
            coalesce(sum(ms), 0)::int field_ms,
            greatest(0, extract(epoch from max(ts) - min(started_at)))::int span_s,
            count(distinct path_t)::int pages
       from e where rn <= $3 group by 1`,
    [tenantId, String(days), k],
  );

  const pv = await q.q<{ session_id: string; views: number; max_scroll: number; lcp_ms: number | null; inp_ms: number | null; cls: number | null }>(
    `with s as (select s.session_id, ${cutExpr} cut_ts
                 from bx_sessions s
                 left join leads l on l.tenant_id = s.tenant_id and l.id = s.lead_id
                where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval${syn})
     select p.session_id, count(*)::int views, coalesce(max(p.max_scroll), 0)::int max_scroll,
            avg(p.lcp_ms)::int lcp_ms, avg(p.inp_ms)::int inp_ms, avg(p.cls)::real cls
       from bx_pageviews p join s on s.session_id = p.session_id
      where p.tenant_id = $1 and p.ts_start < s.cut_ts
      group by 1`,
    [tenantId, String(days)],
  );

  const sec = await q.q<{ session_id: string; reached: number; ms: number }>(
    `with s as (select s.session_id, ${cutExpr} cut_ts
                 from bx_sessions s
                 left join leads l on l.tenant_id = s.tenant_id and l.id = s.lead_id
                where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval${syn})
     select x.session_id, count(*)::int reached, coalesce(sum(x.visible_ms), 0)::int ms
       from bx_sections x join s on s.session_id = x.session_id
      where x.tenant_id = $1 and x.ts < s.cut_ts
      group by 1`,
    [tenantId, String(days)],
  );

  const byEv = new Map(ev.map((r) => [r.session_id, r]));
  const byPv = new Map(pv.map((r) => [r.session_id, r]));
  const bySec = new Map(sec.map((r) => [r.session_id, r]));

  const out: Row[] = [];
  for (const s of sessions) {
    const e = byEv.get(s.session_id);
    // A session with no events inside the window carries no behaviour to learn from.
    if (!e) continue;
    const p = byPv.get(s.session_id);
    const c = bySec.get(s.session_id);
    out.push({
      session_id: s.session_id,
      startedAt: new Date(s.started_at).getTime(),
      y: s.converted ? 1 : 0,
      x: [
        e.clicks, e.rage, e.dead, e.err, e.fields,
        e.sel_distinct, e.field_distinct, e.field_ms, e.span_s,
        e.pages, p?.views ?? 0, p?.max_scroll ?? 0, p?.lcp_ms ?? 0, p?.inp_ms ?? 0, p?.cls ?? 0,
        c?.reached ?? 0, c?.ms ?? 0,
        s.channel === "paid" ? 1 : 0, s.channel === "seo" ? 1 : 0, s.channel === "direct" ? 1 : 0,
        s.device === "mobile" ? 1 : 0, s.device === "tablet" ? 1 : 0,
      ],
    });
  }
  return out;
}

export type ModelRow = {
  kind: Kind;
  k: number;
  auc: number | null;
  brier: number | null;
  brierBase: number | null;
  nTrain: number;
  nTest: number;
  nConversions: number;
  passed: boolean;
  reason: string | null;
  importance: { feature: string; gain: number }[];
  calibration: { bin: number; n: number; predicted: number; actual: number }[];
  fittedAt: string;
};

/**
 * Fit one model per k and store each with its verdict. Returns a row per k so the caller (the
 * nightly job, or Settings → "Retrain") can report what happened without a second read.
 */
export async function trainPropensity(
  tenantId: string,
  opts: { days?: number; includeSynthetic?: boolean; kinds?: Kind[] } = {},
): Promise<ModelRow[]> {
  const days = Math.min(365, Math.max(7, opts.days ?? 90));
  const out: ModelRow[] = [];

  for (const kind of opts.kinds ?? KINDS)
  for (const k of PROPENSITY_KS) {
    const rows = await tx([tenantId], (q) => dataset(q, tenantId, k, days, !!opts.includeSynthetic, kind));
    const conversions = rows.reduce((s, r) => s + r.y, 0);
    const store = async (m: Partial<ModelRow> & { passed: boolean; reason: string | null; model: Gbdt | null }) => {
      const row: ModelRow = {
        kind,
        k,
        auc: m.auc ?? null,
        brier: m.brier ?? null,
        brierBase: m.brierBase ?? null,
        nTrain: m.nTrain ?? 0,
        nTest: m.nTest ?? 0,
        nConversions: conversions,
        passed: m.passed,
        reason: m.reason,
        importance: m.model?.importance ?? [],
        calibration: m.calibration ?? [],
        fittedAt: new Date().toISOString(),
      };
      await tx([tenantId], (q) =>
        q.q(
          `insert into bx_models (tenant_id, kind, k, model, features, auc, brier, brier_base, n_train, n_test, n_conversions, passed, reason, calibration, fitted_at)
           values ($1,$14,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now())
           on conflict (tenant_id, kind, k) do update set
             model = excluded.model, features = excluded.features, auc = excluded.auc, brier = excluded.brier,
             brier_base = excluded.brier_base, n_train = excluded.n_train, n_test = excluded.n_test,
             n_conversions = excluded.n_conversions, passed = excluded.passed, reason = excluded.reason,
             calibration = excluded.calibration, fitted_at = now()`,
          [
            tenantId, k, JSON.stringify(m.model ?? {}), JSON.stringify(FEATURES),
            row.auc, row.brier, row.brierBase, row.nTrain, row.nTest, conversions, row.passed, row.reason,
            JSON.stringify(row.calibration), kind,
          ],
        ),
      );
      out.push(row);
    };

    if (conversions < PROPENSITY_MIN_CONVERSIONS) {
      await store({ passed: false, model: null, reason: `${conversions} conversions in ${days} days; needs ${PROPENSITY_MIN_CONVERSIONS}`, nTrain: rows.length });
      continue;
    }

    // Time split: the oldest 70% trains, the newest 30% is the holdout.
    rows.sort((a, b) => a.startedAt - b.startedAt);
    const split = Math.floor(rows.length * (1 - PROPENSITY_HOLDOUT));
    const train = rows.slice(0, split), test = rows.slice(split);
    const trainY = train.map((r) => r.y), testY = test.map((r) => r.y);
    if (!train.length || !test.length || !testY.some((v) => v) || !testY.some((v) => !v)) {
      await store({ passed: false, model: null, reason: "holdout has only one outcome class; cannot evaluate", nTrain: train.length, nTest: test.length });
      continue;
    }

    const model = gbdtFit(train.map((r) => r.x), trainY, [...FEATURES], { lr: LR });
    const p = test.map((r) => gbdtPredict(model, r.x, LR));
    const a = auc(p, testY);
    const b = brier(p, testY);
    const base = baseRate(trainY);
    const bBase = brier(test.map(() => base), testY);
    const cal = calibration(p, testY).map(({ bin, n, predicted, actual }) => ({ bin, n, predicted, actual }));

    const fails: string[] = [];
    if (a === null) fails.push("AUC not computable on the holdout");
    else if (a < PROPENSITY_MIN_AUC) fails.push(`AUC ${a.toFixed(3)} below ${PROPENSITY_MIN_AUC}`);
    if (b >= bBase) fails.push(`Brier ${b.toFixed(4)} does not beat the base rate (${bBase.toFixed(4)})`);

    await store({
      passed: !fails.length,
      reason: fails.length ? fails.join("; ") : null,
      model,
      auc: a,
      brier: b,
      brierBase: bBase,
      nTrain: train.length,
      nTest: test.length,
      calibration: cal,
    });
  }
  return out;
}

/** Every model with its verdict, newest fit first. Read by Experience → Settings and the API. */
export async function propensityStatus(tenantId: string) {
  return tx([tenantId], async (q) => {
    const rows = await q.q<{
      kind: Kind; k: number; auc: number | null; brier: number | null; brier_base: number | null; n_train: number; n_test: number;
      n_conversions: number; passed: boolean; reason: string | null; calibration: unknown; model: Gbdt; fitted_at: string;
    }>(
      `select kind, k, auc, brier, brier_base, n_train, n_test, n_conversions, passed, reason, calibration, model, fitted_at
         from bx_models where tenant_id = $1 and kind in ('propensity','propensity_preform') order by kind, k`,
      [tenantId],
    );
    return {
      minAuc: PROPENSITY_MIN_AUC,
      minConversions: PROPENSITY_MIN_CONVERSIONS,
      models: rows.map((r) => ({
        kind: r.kind,
        label: KIND_LABEL[r.kind] ?? r.kind,
        k: r.k,
        auc: r.auc,
        brier: r.brier,
        brierBase: r.brier_base,
        nTrain: r.n_train,
        nTest: r.n_test,
        nConversions: r.n_conversions,
        passed: r.passed,
        reason: r.reason,
        importance: (r.model?.importance ?? []).slice(0, 8),
        calibration: (r.calibration as ModelRow["calibration"]) ?? [],
        fittedAt: r.fitted_at,
      })),
    };
  });
}

/** The smallest k with a model that passed its gate, or null when none did. */
export async function activeModel(q: Q, tenantId: string, kind: Kind = "propensity"): Promise<{ k: PropensityK; model: Gbdt } | null> {
  const r = await q.one<{ k: number; model: Gbdt }>(
    `select k, model from bx_models where tenant_id = $1 and kind = $2 and passed order by k limit 1`,
    [tenantId, kind],
  );
  return r ? { k: r.k as PropensityK, model: r.model } : null;
}

/**
 * Score recent sessions with the active model and cache the result. Called after the nightly derive
 * so the Experience UI can show the propensity distribution; returns 0 when no model passed, which
 * is the normal state before a tenant has 300 conversions.
 */
export async function scoreSessions(tenantId: string, opts: { days?: number; includeSynthetic?: boolean; kind?: Kind } = {}) {
  const days = Math.min(365, Math.max(1, opts.days ?? 30));
  const kind = opts.kind ?? "propensity";
  const active = await tx([tenantId], (q) => activeModel(q, tenantId, kind));
  if (!active) return { scored: 0, k: null as number | null, kind };
  const rows = await tx([tenantId], (q) => dataset(q, tenantId, active.k, days, !!opts.includeSynthetic, kind));
  if (!rows.length) return { scored: 0, k: active.k, kind };
  await tx([tenantId], async (q) => {
    for (const r of rows) {
      const p = gbdtPredict(active.model, r.x, LR);
      await q.q(
        `insert into bx_propensity (tenant_id, session_id, kind, k, p, scored_at) values ($1,$2,$5,$3,$4, now())
         on conflict (tenant_id, session_id, kind, k) do update set p = excluded.p, scored_at = now()`,
        [tenantId, r.session_id, active.k, p, kind],
      );
    }
  });
  return { scored: rows.length, k: active.k, kind };
}

/**
 * Propensity for one live session, computed now from its own first k events. This is what the lead
 * module reads at form submit (spec: "session propensity and EQI at the moment of form submit join
 * the lead's implicit score"). Returns null when no model has passed its gate — callers must treat
 * that as "no signal", never as zero.
 */
export async function sessionPropensity(tenantId: string, sessionId: string, kind: Kind = "propensity"): Promise<{ p: number; k: number; kind: Kind } | null> {
  return tx([tenantId], async (q) => {
    const active = await activeModel(q, tenantId, kind);
    if (!active) return null;
    const cached = await q.one<{ p: number }>(`select p from bx_propensity where tenant_id = $1 and session_id = $2 and kind = $4 and k = $3`, [tenantId, sessionId, active.k, kind]);
    if (cached) return { p: cached.p, k: active.k, kind };
    await q.q(`set local enable_nestloop = off`);
    const e = await q.one<{
      clicks: number; rage: number; dead: number; err: number; fields: number; sel_distinct: number;
      field_distinct: number; field_ms: number; span_s: number; pages: number;
    }>(
      `with cut as (select ${kind === "propensity_preform"
                      ? `coalesce((select min(f.ts) from bx_events f where f.tenant_id = $1 and f.session_id = $2 and f.type = 'field'), now())`
                      : `now()`} ts),
            e as (select e.type, e.selector, e.field, e.ms, e.ts,
                        row_number() over (order by e.ts, e.seq) rn
                   from bx_events e, cut
                  where e.tenant_id = $1 and e.session_id = $2 and e.ts < cut.ts${kind === "propensity_preform" ? " and e.type <> 'field'" : ""})
       select count(*) filter (where type = 'click')::int clicks,
              count(*) filter (where type = 'rage')::int rage,
              count(*) filter (where type = 'dead')::int dead,
              count(*) filter (where type = 'error_click')::int err,
              count(*) filter (where type = 'field')::int fields,
              count(distinct selector)::int sel_distinct,
              count(distinct field)::int field_distinct,
              coalesce(sum(ms), 0)::int field_ms,
              0::int span_s, 0::int pages
         from e where rn <= $3`,
      [tenantId, sessionId, active.k],
    );
    const s = await q.one<{ channel: string; device: string | null; pages: number }>(
      `select channel, device, pages from bx_sessions where tenant_id = $1 and session_id = $2`,
      [tenantId, sessionId],
    );
    if (!e || !s) return null;
    const pv = await q.one<{ views: number; max_scroll: number; lcp_ms: number | null; inp_ms: number | null; cls: number | null }>(
      `select count(*)::int views, coalesce(max(max_scroll),0)::int max_scroll, avg(lcp_ms)::int lcp_ms, avg(inp_ms)::int inp_ms, avg(cls)::real cls
         from bx_pageviews where tenant_id = $1 and session_id = $2`,
      [tenantId, sessionId],
    );
    const sec = await q.one<{ reached: number; ms: number }>(
      `select count(*)::int reached, coalesce(sum(visible_ms),0)::int ms from bx_sections where tenant_id = $1 and session_id = $2`,
      [tenantId, sessionId],
    );
    const x = [
      e.clicks, e.rage, e.dead, e.err, e.fields,
      e.sel_distinct, e.field_distinct, e.field_ms, e.span_s,
      s.pages, pv?.views ?? 0, pv?.max_scroll ?? 0, pv?.lcp_ms ?? 0, pv?.inp_ms ?? 0, pv?.cls ?? 0,
      sec?.reached ?? 0, sec?.ms ?? 0,
      s.channel === "paid" ? 1 : 0, s.channel === "seo" ? 1 : 0, s.channel === "direct" ? 1 : 0,
      s.device === "mobile" ? 1 : 0, s.device === "tablet" ? 1 : 0,
    ];
    return { p: gbdtPredict(active.model, x, LR), k: active.k, kind };
  });
}

/** Distribution of cached scores, for the Experience overview. Null when no model passed. */
export async function propensityDistribution(tenantId: string, days = 30, kind: Kind = "propensity") {
  return tx([tenantId], async (q) => {
    const active = await activeModel(q, tenantId, kind);
    if (!active) return null;
    const rows = await q.q<{ bucket: number; n: number; conv: number }>(
      `select width_bucket(p.p, 0, 1, 10) bucket, count(*)::int n, count(*) filter (where s.converted)::int conv
         from bx_propensity p join bx_sessions s on s.tenant_id = p.tenant_id and s.session_id = p.session_id
        where p.tenant_id = $1 and p.k = $2 and p.kind = $4 and s.started_at >= now() - ($3 || ' days')::interval
        group by 1 order by 1`,
      [tenantId, active.k, String(days), kind],
    );
    return { kind, k: active.k, buckets: rows.map((r) => ({ from: (r.bucket - 1) / 10, to: r.bucket / 10, sessions: r.n, converted: r.conv })) };
  });
}
