import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, tx } from "@/server/db";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { activeCampaign } from "@/server/campaigns";
import { comparePeriod, daysIn, presetPeriod, type CompareMode, type Period } from "@/lib/measure";
import type { Depth, FitResult, Learning, Nurture, Segment } from "@/components/measure/segments/types";
import type { Scope } from "../period";
import { jobKey, latestJob, startJob, type Job } from "../cache";

/**
 * Fitting the behavioural segments of a brief for a period: SQL → CSV → bmm.segmodel (k-means baseline against a Keras
 * autoencoder embedding, movement against the comparison period, a propensity model) → bmm.nurture (learnings and the
 * nurture programme) → seg_fits / seg_segments / ml_models. It runs as a background job; the page polls its log.
 */
export const FIT_KIND = "segments_fit";
export const fitKey = (s: Scope) => jobKey(s, s.compareMode);
/** Users needed before the user-level table is used instead of groups of visits. */
export const USER_LEVEL_MIN = 200;
const NOISE = /(tensorflow|Warning|warn\(|ret = a @ b|^\s*$|absl|cuda|oneDNN|I0000|E0000|W0000)/i;

export type FitSummary = { fit_id: string | null; fitted: boolean; level: string; segments: number; method: string; chosen: string | null; ms: number };

/** A scope for a brief without a request (demo seeding, tests): the brief's own window unless a period is given. */
export async function scopeFor(tenantId: string, campaignId: string, period?: Period | null, compareMode: CompareMode = "prev"): Promise<Scope> {
  const campaign = await activeCampaign(tenantId, campaignId);
  const p = period ?? presetPeriod("brief", campaign) ?? presetPeriod("28d", campaign);
  if (!p) throw new Error("This brief has no dates yet");
  return { tenantId, campaign, campaignId: campaign.id, period: p, compare: comparePeriod(p, compareMode), compareMode, days: daysIn(p) };
}

/** How deep the data goes: user-level rows (BigQuery export) or groups of visits from the GA4 report tables. */
export async function dataDepth(s: Scope): Promise<Depth> {
  const r = await tx([s.tenantId], (q) => q.one<{ users: number; sessions: number | null; cells: number; days: number; first: string | null; last: string | null }>(
    `select (select count(*)::int from ga4_users where tenant_id = $1) users,
            (select sum(sessions)::float8 from ga4_rows where tenant_id = $1 and date between $2 and $3) sessions,
            (select count(*)::int from (select 1 from ga4_rows where tenant_id = $1 and date between $2 and $3 group by landing_page, channel, device, city, campaign) c) cells,
            (select count(distinct date)::int from ga4_rows where tenant_id = $1 and date between $2 and $3) days,
            (select to_char(min(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1) first,
            (select to_char(max(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1) last`, [s.tenantId, s.period.from, s.period.to]));
  const users = r?.users ?? 0;
  const level: Depth["level"] = users >= USER_LEVEL_MIN ? "user" : "cell";
  return {
    level, users, sessions: r?.sessions ?? 0, cells: r?.cells ?? 0, days_with_data: r?.days ?? 0, first: r?.first ?? null, last: r?.last ?? null,
    note: level === "user"
      ? "User level: one row per pseudonymous user from the GA4 BigQuery export. Segments are groups of people."
      : users > 0
        ? `Visit groups: the user-level table has only ${users} users, below the ${USER_LEVEL_MIN} needed, so segments are groups of similar visits, not individuals.`
        : "Visit groups: there is no user-level export, so segments are groups of similar visits (landing page × channel × device × city × campaign × part of week), not individuals.",
  };
}

const CELL_SQL = `select to_char(date,'YYYY-MM-DD') date, landing_page, channel, source_medium, device, city, campaign, hour,
    sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(users)::float8 users, sum(new_users)::float8 new_users,
    sum(views)::float8 views, sum(key_events)::float8 key_events, sum(engagement_seconds)::float8 engagement_seconds
  from ga4_rows where tenant_id = $1 and date between $2 and $3 group by date, landing_page, channel, source_medium, device, city, campaign, hour`;
const USER_SQL = `select user_key, first_source_medium, first_campaign, device, city, sessions, engaged_sessions, engagement_seconds, pages, days_active, key_events, converted,
    case when jsonb_typeof(touchpoints) = 'array' then jsonb_array_length(touchpoints) else 0 end n_touch
  from ga4_users where tenant_id = $1`;

/** New against returning visitors for the months the period touches (GA4's own breakdown; empty when it was not pulled). */
async function newReturning(s: Scope) {
  return tx([s.tenantId], (q) => q.q<{ val: string; sessions: number; key_events: number }>(
    `select lower(val) val, sum(sessions)::float8 sessions, sum(key_events)::float8 key_events from ga4_demo
     where tenant_id = $1 and dim = 'new_returning' and channel = '' and month between date_trunc('month', $2::date)::date and $3::date group by 1`, [s.tenantId, s.period.from, s.period.to])).catch(() => []);
}

async function pageMap(s: Scope) {
  const rows = await tx([s.tenantId], (q) => q.q<{ page_path: string; page_type: string; intent: string; has_form: boolean }>(
    `select page_path, page_type, intent, has_form from site_pages where campaign_id = $1 and page_type <> '' limit 5000`, [s.campaignId])).catch(() => []);
  return Object.fromEntries(rows.map((r) => [r.page_path.toLowerCase(), { page_type: r.page_type, intent: r.intent, has_form: r.has_form }]));
}

/** Replace draft names with the analyst's names everywhere they are printed (cards, learnings, calendar). Longest first. */
export function applyNames<T>(block: T, names: { draft: string; name: string }[]): T {
  const pairs = names.filter((n) => n.name && n.name !== n.draft).sort((a, b) => b.draft.length - a.draft.length);
  if (!pairs.length || block == null) return block;
  let json = JSON.stringify(block);
  const esc = (v: string) => JSON.stringify(v).slice(1, -1);
  pairs.forEach((p, i) => { json = json.split(esc(p.draft)).join(`\u0000${i}\u0000`); });
  pairs.forEach((p, i) => { json = json.split(`\u0000${i}\u0000`).join(esc(p.name)); });
  return JSON.parse(json) as T;
}

const inFlight = ((globalThis as unknown as { __bmmSegFits?: Map<string, Promise<FitSummary>> }).__bmmSegFits ??= new Map<string, Promise<FitSummary>>());

/** Fit and store. `fast` trims the bootstrap and the training epochs (demo seeding, the council's first read). */
export function runFit(s: Scope, log: (line: string) => void = () => {}, opts: { fast?: boolean; seed?: number } = {}): Promise<FitSummary> {
  const key = `${s.campaignId}|${fitKey(s)}`;
  const hit = inFlight.get(key);
  if (hit) return hit;
  const p = doFit(s, log, opts).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function doFit(s: Scope, log: (line: string) => void, opts: { fast?: boolean; seed?: number }): Promise<FitSummary> {
  const t0 = Date.now();
  const depth = await dataDepth(s);
  log(depth.note);
  const [pages, nr] = await Promise.all([pageMap(s), newReturning(s)]);
  const from = s.compare && depth.level === "cell" ? (s.compare.from < s.period.from ? s.compare.from : s.period.from) : s.period.from;
  const csv = depth.level === "user" ? await exportCsv(s.tenantId, USER_SQL, [s.tenantId]) : await exportCsv(s.tenantId, CELL_SQL, [s.tenantId, from, s.period.to]);
  log(`${csv.rows.toLocaleString("en-IN")} rows handed to the segment model`);
  const modelDir = path.join(DATA_DIR, "models", s.tenantId, `segments-${s.campaignId.slice(0, 8)}-${s.period.from}-${s.period.to}`);
  const onLog = (l: string) => { if (!NOISE.test(l) && !l.startsWith("Traceback") && !l.startsWith("  File")) log(l); };
  const result: FitResult = csv.rows === 0
    ? await fs.promises.rm(csv.path, { force: true }).then(() => ({
        level: depth.level, fitted: false, method: "No segments: no data in this period.", compared: null, segments: [], overall: null, ms: 0,
        gaps: [depth.first ? `There is no GA4 data between ${s.period.from} and ${s.period.to}. Data is available from ${depth.first} to ${depth.last}.` : "No GA4 data has been pulled for this brand yet. Connect GA4 and refresh the data."],
      }))
    : await withCleanup([csv.path], () => runPy<FitResult>("segmodel_fit", {
        rows: csv.path, level: depth.level, period: s.period, compare: depth.level === "cell" ? s.compare : null, pages, seed: opts.seed ?? 7, fast: !!opts.fast,
        k_range: [3, 4, 5, 6, 7, 8], propensity: true, model_dir: modelDir,
      }, { timeoutMs: 900_000, onLog }));
  if (!s.compare) result.gaps.push("No comparison period is selected, so segment movement is not shown.");

  // names an analyst gave to the same segments in an earlier fit carry over
  const prior = await tx([s.tenantId], (q) => q.q<{ key: string; name: string }>(
    `select distinct on (key) key, name from seg_segments where campaign_id = $1 and name_edited order by key, id desc`, [s.campaignId]));
  const nameOf = new Map(prior.map((p) => [p.key, p.name]));
  for (const seg of result.segments) seg.name = nameOf.get(seg.key) ?? seg.draft_name;

  if (result.fitted) {
    // the texts are written with the draft names; an analyst's names are applied when the board is read
    const input = { segments: result.segments.map((g) => ({ ...g, name: g.draft_name })), overall: result.overall, cuts: result.cuts, trend: result.trend, propensity: result.propensity, level: result.level, new_returning: nr, days: s.days };
    const [learn, nurture] = await Promise.all([
      runPy<{ learnings: Learning[]; gates: { rule: string }; skipped: string[] }>("nurture_learnings", input, { timeoutMs: 60_000 }),
      runPy<Nurture>("nurture_plan", input, { timeoutMs: 60_000 }),
    ]);
    result.learnings = learn;
    result.nurture = nurture;
    log(`${learn.learnings.length} learnings passed their sample and significance gates; ${learn.skipped.length} were held back`);
  }
  const ms = Date.now() - t0;
  const chosen = result.compared?.chosen ?? null;
  const fitId = await tx([s.tenantId], async (q) => {
    const model = result.fitted ? await q.one<{ id: string }>(
      `insert into ml_models (tenant_id, campaign_id, kind, status, method, minimum_rule, fallback, metrics, features, path)
       values ($1,$2,'segments','ready',$3,$4,$5,$6::jsonb,$7::jsonb,$8) returning id`,
      [s.tenantId, s.campaignId, result.method, `At least ${result.minimums?.rows ?? ""} rows; the autoencoder needs ${result.minimums?.autoencoder_rows ?? ""}.`, result.compared?.fallback ?? null,
        JSON.stringify({ level: result.level, k: result.segments.length, chosen, baseline: result.compared?.baseline ? { k: result.compared.baseline.k, silhouette: result.compared.baseline.silhouette, stability: result.compared.baseline.stability } : null,
          autoencoder: result.compared?.autoencoder ?? null, propensity: result.propensity ? { shown: result.propensity.shown, auc: result.propensity.auc } : null, period: s.period }),
        JSON.stringify([]), result.model?.path ?? null]) : null;
    await q.q(`delete from seg_fits where campaign_id = $1 and from_date = $2 and to_date = $3 and compare_mode = $4`, [s.campaignId, s.period.from, s.period.to, s.compareMode]);
    const fit = await q.one<{ id: string }>(
      `insert into seg_fits (tenant_id, campaign_id, from_date, to_date, compare_mode, level, method, chosen, k, result, model_id, ms)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) returning id`,
      [s.tenantId, s.campaignId, s.period.from, s.period.to, s.compareMode, result.level, result.method, chosen ?? "baseline", result.segments.length, JSON.stringify(result), model?.id ?? null, ms]);
    if (fit && result.segments.length)
      await q.q(
        `insert into seg_segments (tenant_id, campaign_id, fit_id, idx, key, draft_name, name, name_edited, tier, size, share, key_event_rate)
         select $1::uuid, $2::uuid, $3::uuid, idx, key, draft_name, name, name_edited, tier, size, share, key_event_rate
         from jsonb_to_recordset($4::jsonb) as x(idx int, key text, draft_name text, name text, name_edited boolean, tier text, size float8, share float8, key_event_rate float8)`,
        [s.tenantId, s.campaignId, fit.id, JSON.stringify(result.segments.map((g: Segment) => ({ idx: g.idx, key: g.key, draft_name: g.draft_name, name: g.name, name_edited: nameOf.has(g.key), tier: g.tier, size: g.size, share: g.share, key_event_rate: g.key_event_rate })))]);
    return fit?.id ?? null;
  });
  log(result.fitted ? `Stored ${result.segments.length} segments (${(ms / 1000).toFixed(1)} s)` : "No segments could be formed; the reasons are listed under gaps");
  return { fit_id: fitId, fitted: result.fitted, level: result.level, segments: result.segments.length, method: result.method, chosen, ms };
}

export const startFit = (s: Scope, opts: { fast?: boolean } = {}): Promise<Job<FitSummary>> => startJob<FitSummary>(s, FIT_KIND, fitKey(s), (log) => runFit(s, log, opts));
export const fitJob = (s: Scope) => latestJob<FitSummary>(s, FIT_KIND, fitKey(s));
