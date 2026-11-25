import "server-only";
import crypto from "node:crypto";
import { tx } from "@/server/db";
import {
  BANDS, DEFAULT_WEIGHTS, EXPLICIT_KEYS, IMPLICIT_KEYS, auc, bandOf, combine, explicitScore, fitLogistic, implicitScore, normalizeWeights, sigmoid,
  type ExplicitFeatures, type ImplicitFeatures, type Weights,
} from "./model";
import { reblendOpenLeads, scoreLead } from "./qualify";

/**
 * DealOutcome capture + the feedback loop (§8). A won/lost outcome is stored on deal_outcomes
 * (Brand Uplift reads it directly), then the per-tenant scoring weights are re-fitted from every
 * outcome: L2-regularised logistic regression over the stored explicit + implicit feature vectors
 * (the evidence captured at conversion time), evaluated by AUC on a deterministic holdout split.
 */

export const MIN_OUTCOMES = 30;
export const RETRAIN_EVERY = 5; // new outcomes since the last model before an automatic retrain

export type OutcomeInput = { converted: boolean; priceBand?: string | null; lostReason?: string | null; note?: string | null };

/**
 * opts.retrain=false lets bulk importers (DMS webhook, CSV) record many outcomes and call
 * retrainModel once at the end; opts.closedAt sets time-to-close from the real close date.
 */
export async function recordOutcome(tenantId: string, leadId: string, input: OutcomeInput, actor: string, opts: { retrain?: boolean; closedAt?: string | Date | null } = {}) {
  const out = await tx([tenantId], async (q) => {
    const lead = await q.one<{ id: string; created_at: Date; status: string; first_contact_at: Date | null }>(
      `select id, created_at, status, first_contact_at from leads where tenant_id = $1 and id = $2 for update`, [tenantId, leadId],
    );
    if (!lead) return null;
    const closedMs = opts.closedAt ? new Date(opts.closedAt).getTime() : NaN;
    const ttc = Math.max(0, ((Number.isFinite(closedMs) ? closedMs : Date.now()) - new Date(lead.created_at).getTime()) / 864e5);
    const row = await q.one<{ lead_id: string; converted: boolean; price_band: string | null; time_to_close_days: number; lost_reason: string | null; recorded_at: Date }>(
      `insert into deal_outcomes (lead_id, tenant_id, converted, price_band, time_to_close_days, lost_reason, recorded_by)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (lead_id) do update set converted = excluded.converted, price_band = excluded.price_band, time_to_close_days = excluded.time_to_close_days,
         lost_reason = excluded.lost_reason, recorded_by = excluded.recorded_by, recorded_at = now()
       returning lead_id, converted, price_band, time_to_close_days::float, lost_reason, recorded_at`,
      [leadId, tenantId, input.converted, input.converted ? input.priceBand ?? null : null, Math.round(ttc * 10) / 10, input.converted ? null : input.lostReason ?? null, actor],
    );
    // first_contact_at is NOT touched here. It records an observed dealer contact; an outcome
    // (especially a backfilled one) is not evidence of when that contact happened. Stamping now()
    // turned a year-old imported lead into a "73-day first response" and published that number to
    // the anonymised peer benchmark pool. Unknown stays null, and response-time statistics skip it.
    await q.q(
      `update leads set status = $3, updated_at = now() where tenant_id = $1 and id = $2`,
      [tenantId, leadId, input.converted ? "won" : "lost"],
    );
    await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'outcome',$3,$4)`, [
      tenantId, leadId,
      JSON.stringify({
        converted: input.converted, priceBand: input.priceBand ?? null, lostReason: input.lostReason ?? null, note: input.note ?? null,
        timeToCloseDays: row!.time_to_close_days, from: lead.status, firstContactAt: lead.first_contact_at ?? null,
        firstContactKnown: lead.first_contact_at != null,
      }),
      actor,
    ]);
    await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and kind = 'sla_breach' and resolved_at is null and dedupe_key like $2`, [tenantId, `sla:${leadId}:%`]);
    const counts = await q.one<{ n: number; trained: number | null }>(
      `select (select count(*)::int from deal_outcomes where tenant_id = $1) n,
              (select trained_on from scoring_models where tenant_id = $1 order by version desc limit 1) trained`,
      [tenantId],
    );
    return { outcome: row!, counts: counts! };
  });
  if (!out) return null;
  // Feedback loop: re-fit once enough new outcomes have accumulated (never blocks the dealer's click).
  let retrain: "scheduled" | "not_enough_outcomes" | "waiting_for_more" | "deferred" = "waiting_for_more";
  if (opts.retrain === false) retrain = "deferred";
  else if (out.counts.n < MIN_OUTCOMES) retrain = "not_enough_outcomes";
  else if (out.counts.trained == null || out.counts.n - out.counts.trained >= RETRAIN_EVERY) {
    retrain = "scheduled";
    scheduleRetrain(tenantId, "outcome");
  }
  return { ...out.outcome, retrain, outcomes: out.counts.n };
}

type TrainRow = { id: string; y: number; ef: ExplicitFeatures; if_: ImplicitFeatures; sessions: number };

const inHoldout = (id: string) => parseInt(crypto.createHash("md5").update(id).digest("hex").slice(0, 8), 16) % 10 < 3;

function vec(r: TrainRow) {
  return [...EXPLICIT_KEYS.map((k) => r.ef[k] ?? 0), r.ef.vague ?? 0, ...IMPLICIT_KEYS.map((k) => r.if_[k] ?? 0), r.sessions <= 1 ? 1 : 0];
}

function scoreRows(rows: TrainRow[], w: Weights) {
  return rows.map((r) => {
    const e = explicitScore(r.ef, w);
    const i = implicitScore(r.if_, r.sessions, w);
    return { e, i, c: combine(e, i, w).combined };
  });
}

export type ModelMetrics = {
  auc: number | null;
  baselineAuc: number | null;
  explicitAuc: number | null;
  implicitAuc: number | null;
  holdout: number;
  train: number;
  positives: number;
  winRate: number;
  calibration: { band: string; n: number; won: number; actualRate: number | null; predictedRate: number | null }[];
  coefficients: Record<string, number>;
  trigger: string;
  note?: string;
};

// One retrain per tenant at a time. Requests that arrive while one runs are coalesced into a
// single follow-up run (re-checked against RETRAIN_EVERY), so a burst of outcomes can't fan out
// into many parallel fits or collide on the next model version.
const g = globalThis as unknown as { __apRetrain?: { running: Map<string, Promise<unknown>>; again: Set<string> } };
const rt = (g.__apRetrain ??= { running: new Map(), again: new Set() });

export function scheduleRetrain(tenantId: string, trigger = "outcome") {
  if (rt.running.has(tenantId)) {
    rt.again.add(tenantId);
    return;
  }
  void retrainModel(tenantId, trigger)
    .catch((e) => console.error("[leads] retrain failed:", e))
    .finally(async () => {
      if (!rt.again.delete(tenantId)) return;
      const c = await tx([tenantId], (q) =>
        q.one<{ n: number; trained: number | null }>(
          `select (select count(*)::int from deal_outcomes where tenant_id = $1) n,
                  (select trained_on from scoring_models where tenant_id = $1 order by version desc limit 1) trained`,
          [tenantId],
        ),
      ).catch(() => null);
      if (c && (c.trained == null || c.n - c.trained >= RETRAIN_EVERY)) scheduleRetrain(tenantId, trigger);
    });
}

type RetrainResult = { trained: boolean; reason?: string; outcomes: number; version?: number; metrics?: ModelMetrics; weights?: Weights };

/** Single-flight per tenant: a call while a fit is running waits for (and returns) that fit. */
export function retrainModel(tenantId: string, trigger = "manual"): Promise<RetrainResult> {
  const cur = rt.running.get(tenantId) as Promise<RetrainResult> | undefined;
  if (cur) return cur;
  const p = retrainModelInner(tenantId, trigger).finally(() => rt.running.delete(tenantId));
  rt.running.set(tenantId, p);
  return p;
}

async function retrainModelInner(tenantId: string, trigger: string): Promise<RetrainResult> {
  // Leads with an outcome but no stored features yet get a rules score first (reads rollups, no model call).
  const missing = await tx([tenantId], (q) =>
    q.q<{ id: string }>(
      `select l.id from deal_outcomes o join leads l on l.id = o.lead_id
        where o.tenant_id = $1 and not (l.explicit_signals ? 'features' and l.implicit_signals ? 'features')`,
      [tenantId],
    ),
  );
  for (const m of missing) await scoreLead(tenantId, m.id, { allowLLM: false });

  const data = await tx([tenantId], async (q) => {
    const rows = await q.q<{ id: string; converted: boolean; es: { features?: ExplicitFeatures }; is: { features?: ImplicitFeatures; raw?: { sessions?: number } } }>(
      `select l.id, o.converted, l.explicit_signals es, l.implicit_signals "is"
         from deal_outcomes o join leads l on l.id = o.lead_id
        where o.tenant_id = $1 and l.explicit_signals ? 'features' and l.implicit_signals ? 'features'
        order by l.id`,
      [tenantId],
    );
    const prev = await q.one<{ version: number; weights: unknown }>(`select version, weights from scoring_models where tenant_id = $1 order by version desc limit 1`, [tenantId]);
    return { rows, prev };
  });

  const rows: TrainRow[] = data.rows.map((r) => ({ id: r.id, y: r.converted ? 1 : 0, ef: r.es.features as ExplicitFeatures, if_: r.is.features as ImplicitFeatures, sessions: r.is.raw?.sessions ?? 0 }));
  if (rows.length < MIN_OUTCOMES) return { trained: false, reason: `Needs at least ${MIN_OUTCOMES} recorded outcomes — ${rows.length} so far. Defaults stay in use.`, outcomes: rows.length };
  const pos = rows.filter((r) => r.y).length;
  if (pos < 5 || rows.length - pos < 5) return { trained: false, reason: `Needs at least 5 won and 5 lost outcomes (have ${pos} won, ${rows.length - pos} lost).`, outcomes: rows.length };

  const train = rows.filter((r) => !inHoldout(r.id));
  const hold = rows.filter((r) => inHoldout(r.id));

  // 1 ── per-feature logistic regression on the train split
  const names = [...EXPLICIT_KEYS, "vague", ...IMPLICIT_KEYS, "first_timer"];
  const beta = fitLogistic(train.map(vec), train.map((r) => r.y), { lambda: 0.02, lr: 0.8, iters: 3000 });
  const coef: Record<string, number> = { intercept: round4(beta[0]) };
  names.forEach((n, i) => (coef[n] = round4(beta[i + 1])));

  // Positive-direction features: weight ∝ max(coef, 0), with a small floor so no signal is ever switched off entirely.
  const FLOOR = 0.02;
  const w: Weights = normalizeWeights(DEFAULT_WEIGHTS);
  const ePos = EXPLICIT_KEYS.map((k) => Math.max(0, coef[k]));
  const eSum = ePos.reduce((a, b) => a + b, 0);
  EXPLICIT_KEYS.forEach((k, i) => (w.explicit[k] = eSum > 0 ? round4(FLOOR + (1 - FLOOR * EXPLICIT_KEYS.length) * (ePos[i] / eSum)) : DEFAULT_WEIGHTS.explicit[k]));
  w.vaguePenalty = eSum > 0 ? round4(Math.min(0.6, Math.max(0.05, Math.max(0, -coef.vague) / eSum))) : DEFAULT_WEIGHTS.vaguePenalty;
  const iPos = IMPLICIT_KEYS.map((k) => Math.max(0, coef[k]));
  const iSum = iPos.reduce((a, b) => a + b, 0);
  IMPLICIT_KEYS.forEach((k, i) => (w.implicit[k] = iSum > 0 ? round4(FLOOR + (1 - FLOOR * IMPLICIT_KEYS.length) * (iPos[i] / iSum)) : DEFAULT_WEIGHTS.implicit[k]));

  // 2 ── blend: logistic on the two face scores → how much each face predicts a sale
  const trS = scoreRows(train, w);
  const bl = fitLogistic(trS.map((s) => [s.e / 100, s.i / 100]), train.map((r) => r.y), { lambda: 0.005, lr: 1, iters: 4000 });
  const be = Math.max(0, bl[1]);
  const bi = Math.max(0, bl[2]);
  const shareE = be + bi > 0 ? Math.min(0.85, Math.max(0.15, be / (be + bi))) : DEFAULT_WEIGHTS.blend.explicit;
  w.blend = { explicit: round4(shareE), implicit: round4(1 - shareE) };

  // 3 ── calibration: p(win) = σ(a + b·combined/100) on train
  const trC = scoreRows(train, w).map((s) => s.c);
  const cal = fitLogistic(trC.map((c) => [c / 100]), train.map((r) => r.y), { lambda: 0, lr: 1, iters: 5000 });
  w.calib = { a: round4(cal[0]), b: round4(cal[1]) };

  // 4 ── evaluate on the holdout
  const hS = scoreRows(hold, w);
  const baseS = scoreRows(hold, normalizeWeights(DEFAULT_WEIGHTS));
  const hy = hold.map((r) => r.y);
  const allS = scoreRows(rows, w);
  const calibration = BANDS.map(({ band }) => {
    const idx = allS.map((s, i) => ({ s, i })).filter((x) => bandOf(x.s.c) === band);
    const won = idx.filter((x) => rows[x.i].y).length;
    const pred = idx.length ? idx.reduce((a, x) => a + sigmoid(w.calib!.a + (w.calib!.b * x.s.c) / 100), 0) / idx.length : null;
    return { band, n: idx.length, won, actualRate: idx.length ? round4(won / idx.length) : null, predictedRate: pred == null ? null : round4(pred) };
  });
  const metrics: ModelMetrics = {
    auc: r4(auc(hS.map((s) => s.c), hy)),
    baselineAuc: r4(auc(baseS.map((s) => s.c), hy)),
    explicitAuc: r4(auc(hS.map((s) => s.e), hy)),
    implicitAuc: r4(auc(hS.map((s) => s.i), hy)),
    holdout: hold.length,
    train: train.length,
    positives: pos,
    winRate: round4(pos / rows.length),
    calibration,
    coefficients: coef,
    trigger,
  };

  const version = await tx([tenantId], async (q) => {
    const v = await q.one<{ v: number }>(`select coalesce(max(version), 0) + 1 v from scoring_models where tenant_id = $1`, [tenantId]);
    await q.q(`insert into scoring_models (tenant_id, version, weights, trained_on, metrics) values ($1,$2,$3,$4,$5)`, [tenantId, v!.v, JSON.stringify(w), rows.length, JSON.stringify(metrics)]);
    return v!.v;
  });
  await reblendOpenLeads(tenantId);
  return { trained: true, outcomes: rows.length, version, metrics, weights: w };
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;
const r4 = (x: number | null) => (x == null ? null : round4(x));
