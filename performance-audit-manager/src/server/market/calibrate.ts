import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import { sys, tx } from "../db";
import { runPy } from "../py";
import { exportCsv } from "../agents/data";
import { CAMPAIGN_COLS, currencyOf, type Campaign } from "../campaigns";
import { geoOf } from "../geo";
import { categoryKey, entitiesFor, monthsBack } from "./util";

/**
 * Calibration of the competitor spend model (SPEC "Competitor modelling and the accuracy framework").
 *
 * The calibration set is the client base: each client brand's PUBLIC footprint — pulled exactly as a competitor's is —
 * beside its TRUE monthly spend. Only aggregates are stored, under sha256(tenant id); no brand is named.
 * Demo points (the synthetic panel) and real points never mix: a model is fitted on one kind only.
 */
export type CalPoint = { brand_key: string; category_key: string; geo: string; platform: string; month: string; footprint: Record<string, unknown>; truth: number; truth_unit: string };
export type SpendModel = {
  status: "ready" | "not_calibrated" | "paused"; n_brands: number; n_points: number; min_brands: number; method: string; validation: string;
  pairwise_accuracy: number | null; band_coverage: number | null; mape: number | null; median_ape?: number | null; pairs?: number; held_out_points?: number; paused: string[]; drift: Record<string, number>;
  by_platform?: Record<string, { points: number; band_coverage: number }>; category_effects?: Record<string, number>;
};
export type Display = {
  rank: { shown: boolean; why_not: string }; spend: { shown: boolean; label: string; why_not: string };
  accuracy: { pairwise: { target: number; measured: number | null; label: string }; spend_band: { target: number; measured: number | null; label: string } }; targets: Record<string, number>;
};
export type Prediction = { key: string; platform: string; low: number | null; high: number | null; mid: number | null; days?: number; category_seen?: boolean; note?: string };
export type FitResult = { model: SpendModel; display: Display; predictions: Prediction[] };

/** Points for the ad platforms (meta, google), or for search — one kind (demo / real) and one unit at a time. */
export const loadCalibration = (isDemo: boolean, unit: string, search = false) =>
  sys<CalPoint>(`select brand_key, category_key, geo, platform, to_char(month,'YYYY-MM-DD') as month, footprint, truth, truth_unit from calibration_points
                  where is_demo = $1 and ${search ? "platform = 'search'" : "platform in ('meta','google') and truth_unit = $2"} order by brand_key, platform, month`, search ? [isDemo] : [isDemo, unit]);

/** The last stored calibration: what drift is measured against. */
export async function baselineModel(isDemo: boolean, unit: string) {
  const r = await sys<{ pairwise_accuracy: number | null; band_coverage: number | null; status: string; fitted_at: string; n_brands: number; paused: string[] }>(
    `select pairwise_accuracy, band_coverage, status, fitted_at, n_brands, paused from market_models where kind = 'spend_model' and is_demo = $1 and truth_unit = $2 and status <> 'not_calibrated' order by fitted_at desc limit 1`, [isDemo, unit]);
  return r[0] ?? null;
}

/** Fit on the stored points, validate leave-one-brand-out, measure drift against the last calibration, and store this one. */
export async function fitAndStore(isDemo: boolean, unit: string, log: (m: string) => void = () => {}): Promise<SpendModel> {
  const [points, base] = await Promise.all([loadCalibration(isDemo, unit), baselineModel(isDemo, unit)]);
  const fit = await runPy<FitResult>("spendmodel_fit", { points, predict: [], baseline: base ? { pairwise_accuracy: base.pairwise_accuracy, band_coverage: base.band_coverage } : null, modelled_ok: true }, { timeoutMs: 180_000, onLog: log });
  const m = fit.model;
  await sys(`insert into market_models (kind, is_demo, truth_unit, status, n_brands, n_points, pairwise_accuracy, band_coverage, mape, paused, metrics) values ('spend_model',$1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)`,
    [isDemo, unit, m.status, m.n_brands, m.n_points, m.pairwise_accuracy, m.band_coverage, m.mape, JSON.stringify(m.paused ?? []), JSON.stringify({ drift: m.drift, by_platform: m.by_platform ?? null, pairs: m.pairs ?? null, method: m.method })]);
  return m;
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/**
 * Monthly: rebuild the calibration points of every REAL client brand from its stored public footprint and its true
 * spend (the platforms' own monthly totals), then refit and re-validate. A metric that drifted more than 10 points
 * since the last calibration is paused until someone looks at it.
 */
export async function recalibrate(): Promise<{ brands: number; points: number; paused: string[] }> {
  const tenants = await sys<{ id: string }>(`select id from tenants where not is_demo`);
  let brands = 0, points = 0;
  const units = new Set<string>();
  for (const t of tenants) {
    const campaign = await tx([t.id], (q) => q.one<Campaign>(`select ${CAMPAIGN_COLS} from campaigns where tenant_id = $1 and not is_demo order by created_at desc limit 1`, [t.id])).catch(() => null);
    if (!campaign) continue;
    const { brand } = entitiesFor(campaign);
    const unit = currencyOf(campaign), geo = geoOf(campaign).primary.code, cat = categoryKey(campaign.category), key = sha(t.id);
    const months = monthsBack(new Date().toISOString().slice(0, 10), 7).slice(0, 6); // the six full months before this one
    // True spend: the platform's own monthly total where it is stored, else the stored daily rows.
    const truth = await tx([t.id], (q) => q.q<{ platform: string; month: string; spend: number }>(
      `with tot as (select platform, to_char(month,'YYYY-MM-DD') as month, sum(spend)::float8 spend from ad_account_totals where tenant_id = $1 and month = any($2::date[]) group by 1,2),
            det as (select platform, to_char(date_trunc('month', date),'YYYY-MM-DD') as month, sum(spend)::float8 spend from ad_rows where tenant_id = $1 and date >= $3::date group by 1,2)
       select coalesce(tot.platform, det.platform) platform, coalesce(tot.month, det.month) as month, coalesce(tot.spend, det.spend) spend
         from tot full join det on det.platform = tot.platform and det.month = tot.month`, [t.id, months, months[0]])).catch(() => [] as { platform: string; month: string; spend: number }[]);
    const { path, rows } = await exportCsv(t.id,
      `select competitor_key, platform, ad_id, to_char(first_seen,'YYYY-MM-DD') first_seen, to_char(last_seen,'YYYY-MM-DD') last_seen, active, format, placements::text placements, headline, body, '' theme, '' offer, '' hook, '' tone, '' tag_method, '' tag_confidence
         from market_ads where competitor_key = $1 and not is_demo`, [brand.key]);
    // Python deletes the file once read; with no rows there is nothing to read, so it is removed here.
    if (!rows) fs.rmSync(path, { force: true });
    const fps = rows ? await runPy<{ competitor_key: string; platform: string; month: string; footprint: Record<string, unknown> }[]>("market_footprints", { ads_path: path, months }) : [];
    const out: CalPoint[] = [];
    for (const f of fps) {
      const plat = f.platform === "google" ? "google_ads" : f.platform;
      const tr = truth.find((x) => x.month === f.month && (x.platform === plat || x.platform === f.platform));
      if (tr && tr.spend > 0 && Number(f.footprint.active_ads) >= 1) out.push({ brand_key: key, category_key: cat, geo, platform: f.platform, month: f.month, footprint: f.footprint, truth: tr.spend, truth_unit: unit });
    }
    // Search: the third-party estimates beside the brand's real Search Console clicks.
    const seo = await sys<{ month: string; source: string; est_traffic: number | null }>(`select to_char(month,'YYYY-MM-DD') as month, source, est_traffic from market_seo where competitor_key = $1 and not is_demo and month = any($2::date[])`, [brand.key, months]);
    const clicks = await tx([t.id], (q) => q.q<{ month: string; clicks: number }>(`select to_char(date_trunc('month', date),'YYYY-MM-DD') as month, sum(clicks)::float8 clicks from gsc_rows where tenant_id = $1 and date >= $2::date group by 1`, [t.id, months[0]])).catch(() => [] as { month: string; clicks: number }[]);
    for (const mo of months) {
      const est = Object.fromEntries(seo.filter((s) => s.month === mo && s.est_traffic != null && s.est_traffic > 0).map((s) => [s.source, s.est_traffic]));
      const c = clicks.find((x) => x.month === mo)?.clicks ?? 0;
      if (Object.keys(est).length && c > 0) out.push({ brand_key: key, category_key: cat, geo, platform: "search", month: mo, footprint: { est_traffic: est }, truth: c, truth_unit: "clicks" });
    }
    if (!out.length) continue;
    await sys(
      `insert into calibration_points (brand_key, category_key, geo, platform, month, footprint, truth, truth_unit, is_demo)
       select x.brand_key, x.category_key, x.geo, x.platform, x.month::date, x.footprint, x.truth, x.truth_unit, false
         from jsonb_to_recordset($1::jsonb) as x(brand_key text, category_key text, geo text, platform text, month text, footprint jsonb, truth float8, truth_unit text)
       on conflict (brand_key, platform, month) do update set footprint = excluded.footprint, truth = excluded.truth, truth_unit = excluded.truth_unit, category_key = excluded.category_key, geo = excluded.geo, updated_at = now()
       where not calibration_points.is_demo`, [JSON.stringify(out)]);
    brands++;
    points += out.length;
    units.add(unit);
  }
  const paused: string[] = [];
  for (const unit of units) {
    const m = await fitAndStore(false, unit).catch(() => null);
    for (const p of m?.paused ?? []) paused.push(`${p} (${unit})`);
  }
  return { brands, points, paused };
}
