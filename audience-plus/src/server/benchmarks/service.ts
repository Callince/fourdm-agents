import "server-only";
import { sys, sysTx, tx } from "@/server/db";
import { audit } from "@/server/audit";
import { CATEGORIES, METRICS, bandOf, categoryLabel, formatValue, roundTo, type Band, type CategoryKey, type MetricDef } from "./catalog";
import { computeMetrics, periodWindow, recentPeriods, WINDOW_MONTHS, type MetricValues } from "./metrics";
import { cohortId, contributorId } from "./secret";

/**
 * Anonymized cross-tenant benchmarking.
 *
 * Flow:  tenant data ──tx([tenant]) (RLS)──▶ own metrics ──sys()──▶ bench_contributions (pseudonymous)
 *        bench_contributions ──bench_peer_stats() (security definer, rules enforced in SQL)──▶ p25/p50/p75
 *
 * Privacy rules (enforced in SQL by bench_pool, see schema/benchmarks.sql):
 *  - opt-in per tenant (default off), admin-only, audit-logged; opting out deletes every past row;
 *  - a tenant sees benchmarks only while it contributes (give-to-get);
 *  - a pool publishes only with ≥ k (default 5) eligible contributors, no contributor above 50% of
 *    the pooled n, and each contributor's value resting on ≥ min_n observations;
 *  - the viewer's own agency is left out of its peer pool, so an agency running several brands in
 *    one category cannot subtract its own values to recover a rival's;
 *  - only rounded p25 / median / p75 leave the database — no min/max, no per-brand n, no pooled n;
 *  - demo rows (demo tenants + synthetic peers) and real rows never share a pool.
 */

export type BenchSettings = { optIn: boolean; category: CategoryKey | null; optedInBy?: string | null; optedInAt?: string | null; optedOutAt?: string | null };

type TenantRow = { settings: { benchmarks?: BenchSettings; currency?: string } | null; is_demo: boolean; agency_id: string };

const readSettings = (t: TenantRow | null): BenchSettings => {
  const b = t?.settings?.benchmarks;
  return { optIn: !!b?.optIn, category: (CATEGORIES.some((c) => c.key === b?.category) ? b!.category : null) as CategoryKey | null, optedInBy: b?.optedInBy ?? null, optedInAt: b?.optedInAt ?? null, optedOutAt: b?.optedOutAt ?? null };
};

// ─────────────────────────── contributions (system job) ───────────────────────────

/**
 * Recompute one tenant's contribution rows for the last 3 periods (idempotent: rows for those
 * periods are replaced; rows under any other category are removed). Not opted in → its rows are
 * deleted instead. Reads through tx([tenantId]); writes the non-tenant table through sys.
 */
export async function computeContributions(tenantId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const periods = recentPeriods(now, 3);
  const read = await tx([tenantId], async (q) => {
    const t = await q.one<TenantRow>(`select settings, is_demo, agency_id from tenants where id = $1`, [tenantId]);
    if (!t) return null;
    const s = readSettings(t);
    if (!s.optIn || !s.category) return { t, s, values: null };
    const values: Record<string, MetricValues> = {};
    for (const p of periods) values[p] = await computeMetrics(q, tenantId, p, { currency: t.settings?.currency ?? "INR", now });
    return { t, s, values };
  });
  if (!read) return { ok: false as const, reason: "tenant_not_found" };
  const contributor = contributorId(tenantId);
  if (!read.values || !read.s.category) {
    const deleted = await deleteContributions(tenantId);
    return { ok: true as const, optedIn: false, deleted };
  }
  const cohort = cohortId(read.t.agency_id);
  const rows = Object.entries(read.values).flatMap(([period, vals]) =>
    Object.entries(vals).map(([metric, v]) => ({ period, metric, value: v.value, n: Math.round(v.n) })),
  );
  const written = await sysTx(async (q) => {
    await q.q(`delete from bench_contributions where contributor = $1 and not synthetic and (category <> $2 or period = any($3::date[]))`, [contributor, read.s.category, periods]);
    if (!rows.length) return 0;
    await q.q(
      `insert into bench_contributions (contributor, cohort, category, metric, period, value, n, demo, synthetic)
       select $1, $2, $3, x.metric, x.period::date, x.value, x.n, $4, false
         from jsonb_to_recordset($5::jsonb) as x(metric text, period text, value float8, n int)`,
      [contributor, cohort, read.s.category, read.t.is_demo, JSON.stringify(rows)],
    );
    return rows.length;
  });
  return { ok: true as const, optedIn: true, category: read.s.category, periods, rows: written };
}

/** Delete every contribution row this tenant ever made (opt-out). Returns the number removed. */
export async function deleteContributions(tenantId: string) {
  const r = await sys<{ n: number }>(`with d as (delete from bench_contributions where contributor = $1 and not synthetic returning 1) select count(*)::int n from d`, [contributorId(tenantId)]);
  return r[0]?.n ?? 0;
}

// ─────────────────────────── settings (tenant admin) ───────────────────────────

export class BenchmarkSettingsError extends Error {}

export async function setBenchmarkSettings(tenantId: string, actor: { userId: string; email: string }, input: { optIn: boolean; category?: CategoryKey | null }) {
  const change = await tx([tenantId], async (q) => {
    const t = await q.one<TenantRow>(`select settings, is_demo, agency_id from tenants where id = $1`, [tenantId]);
    const prev = readSettings(t);
    const category = (input.category ?? prev.category) as CategoryKey | null;
    if (input.optIn && !category) throw new BenchmarkSettingsError("Pick a category before opting in");
    const now = new Date().toISOString();
    const next: BenchSettings = input.optIn
      ? { optIn: true, category, optedInBy: prev.optIn && prev.category === category ? prev.optedInBy : actor.email, optedInAt: prev.optIn && prev.category === category ? prev.optedInAt : now, optedOutAt: null }
      : { optIn: false, category, optedInBy: null, optedInAt: null, optedOutAt: prev.optIn ? now : prev.optedOutAt ?? null };
    await q.q(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{benchmarks}', $2::jsonb) where id = $1`, [tenantId, JSON.stringify(next)]);
    const action = input.optIn && !prev.optIn ? "benchmarks.opt_in" : !input.optIn && prev.optIn ? "benchmarks.opt_out" : input.optIn && prev.category !== category ? "benchmarks.category_changed" : "benchmarks.settings_saved";
    await audit(q, actor, tenantId, action, "benchmarks", { from: { optIn: prev.optIn, category: prev.category }, to: { optIn: next.optIn, category: next.category } });
    return { prev, next, action };
  });
  // System work happens after the settings tx commits (PGlite serializes transactions).
  let contribution: Awaited<ReturnType<typeof computeContributions>> | null = null;
  let deleted = 0;
  if (change.next.optIn) contribution = await computeContributions(tenantId);
  else deleted = await deleteContributions(tenantId);
  return { settings: change.next, action: change.action, contribution, deleted };
}

// ─────────────────────────── read model (GET /api/benchmarks) ───────────────────────────

type PeerRow = { metric: string; period: string; peers: number; eligible: number; published: boolean; reason: string | null; p25: number | null; p50: number | null; p75: number | null; demo_pool: boolean; category: string };

export type LockReason = "not_opted_in" | "k" | "min_n" | "dominance" | "no_peers";

export type BenchmarkMetric = {
  key: string; label: string; group: MetricDef["group"]; unit: MetricDef["unit"]; direction: MetricDef["direction"]; directionLabel: string;
  description: string; minN: number; nLabel: string;
  own: { value: number | null; n: number; enough: boolean };
  status: "unlocked" | "locked";
  lockReason: LockReason | null;
  peers: number; eligible: number; k: number;
  p25: number | null; p50: number | null; p75: number | null;
  band: Band | null;
  period: string | null;
  comparison: string;
};

export async function benchmarkView(tenantId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const [cur, prev] = recentPeriods(now, 2);
  const data = await tx([tenantId], async (q) => {
    const t = await q.one<TenantRow>(`select settings, is_demo, agency_id from tenants where id = $1`, [tenantId]);
    if (!t) return null;
    const s = readSettings(t);
    const cfg = (await q.one<{ k: number; max_share: number }>(`select k, max_share::float from bench_config where id`)) ?? { k: 5, max_share: 0.5 };
    const own: Record<string, MetricValues> = { [cur]: await computeMetrics(q, tenantId, cur, { currency: t.settings?.currency ?? "INR", now }) };
    const peers = s.optIn
      ? await q.q<PeerRow>(
          `select metric, period::text period, peers, eligible, published, reason, p25, p50, p75, demo_pool, category
             from bench_peer_stats($1, $2) where period in ($3::date, $4::date)`,
          [tenantId, cohortId(t.agency_id), cur, prev],
        )
      : [];
    // Fallback to last month's pool only when this month's has not published yet (e.g. the nightly
    // job has not run since the month rolled over) — then the own value is computed for that period too.
    const needPrev = peers.some((p) => p.period === prev && p.published) && METRICS.some((m) => !peers.find((p) => p.metric === m.key && p.period === cur)?.published);
    if (needPrev) own[prev] = await computeMetrics(q, tenantId, prev, { currency: t.settings?.currency ?? "INR", now });
    return { t, s, cfg, own, peers };
  });
  if (!data) return null;
  const { t, s, cfg, own, peers } = data;
  const catLabel = categoryLabel(s.category);

  const metrics: BenchmarkMetric[] = METRICS.map((m) => {
    const curRow = peers.find((p) => p.metric === m.key && p.period === cur);
    const prevRow = peers.find((p) => p.metric === m.key && p.period === prev);
    const row = curRow?.published ? curRow : prevRow?.published && own[prev] ? prevRow : curRow ?? null;
    const period = row?.period ?? cur;
    const ov = (own[period] ?? own[cur])[m.key];
    const ownVal = ov ? roundTo(ov.value, m.roundTo) : null;
    const enough = !!ov && ov.n >= m.minN;
    const published = !!row?.published && row.p25 != null && row.p50 != null && row.p75 != null;
    const lockReason: LockReason | null = published ? null : !s.optIn ? "not_opted_in" : !row ? "no_peers" : ((row.reason as LockReason) ?? "k");
    const band = published && ownVal != null && enough ? bandOf(ownVal, row!.p25!, row!.p50!, row!.p75!, m.direction) : null;
    const base = {
      key: m.key, label: m.label, group: m.group, unit: m.unit, direction: m.direction,
      directionLabel: m.direction === "higher" ? "Higher is better" : m.direction === "lower" ? "Lower is better" : "Context, not a score",
      description: m.description, minN: m.minN, nLabel: m.nLabel,
      own: { value: ownVal, n: ov?.n ?? 0, enough },
      status: published ? ("unlocked" as const) : ("locked" as const),
      lockReason, peers: row?.peers ?? 0, eligible: row?.eligible ?? 0, k: cfg.k,
      p25: published ? row!.p25 : null, p50: published ? row!.p50 : null, p75: published ? row!.p75 : null,
      band, period: row ? period : null,
    };
    return { ...base, comparison: explain(m, base, catLabel) };
  });

  const w = periodWindow(cur, now);
  return {
    optIn: s.optIn,
    category: s.category,
    categoryLabel: catLabel,
    optedInBy: s.optedInBy ?? null,
    optedInAt: s.optedInAt ?? null,
    isDemo: t.is_demo,
    demoPool: s.optIn && t.is_demo,
    rules: { k: cfg.k, maxShare: cfg.max_share, windowMonths: WINDOW_MONTHS, minN: Math.min(...METRICS.map((m) => m.minN)) },
    window: { from: w.start, to: w.end, period: cur },
    // Pool size shown on the page = the best-covered metric (brands contributing at all).
    pool: { peers: Math.max(0, ...metrics.map((m) => m.peers)), eligible: Math.max(0, ...metrics.map((m) => m.eligible)), unlocked: metrics.filter((m) => m.status === "unlocked").length, total: metrics.length },
    metrics,
  };
}

// ─────────────────────────── plain-English comparisons ───────────────────────────

function explain(m: MetricDef, r: Omit<BenchmarkMetric, "comparison">, cat: string | null): string {
  const f = (v: number | null) => formatValue(v, m.unit);
  const catName = cat ?? "your category";
  if (r.status === "locked") {
    switch (r.lockReason) {
      case "not_opted_in":
        return "Opt in to benchmarking to compare this with peer brands.";
      case "min_n":
        return `${r.peers} peer brands contribute, but only ${r.eligible} have enough data (${m.minN}+ ${m.nLabel}) — unlocks at ${r.k}.`;
      case "dominance":
        return "Hidden for privacy: one brand would make up more than half of the pooled data, which could reveal its numbers.";
      default:
        return `${r.eligible} of ${r.k} peer brands in ${catName} contributing — unlocks when ${r.k} brands with enough data join.`;
    }
  }
  const range = `Middle half of peers: ${f(r.p25)}–${f(r.p75)}.`;
  if (r.own.value == null) return `Category median is ${f(r.p50)}. You don't have data for this yet. ${range}`;
  if (!r.own.enough) return `Category median is ${f(r.p50)}. Your ${f(r.own.value)} rests on only ${r.own.n} ${m.nLabel} (need ${m.minN}), so it isn't ranked yet. ${range}`;
  const own = f(r.own.value);
  if (m.direction === "neutral") {
    const rel = r.band === "above_median" ? "higher than" : r.band === "below_median" ? "lower than" : "in line with";
    return `${own} of your lost deals — ${rel} the category median of ${f(r.p50)}. ${range}`;
  }
  const phrase: Record<Band, string> = {
    top_quartile: "in the top quarter of peers — better than the median of",
    above_median: "better than the category median of",
    at_median: "right at the category median of",
    below_median: "behind the category median of",
    bottom_quartile: "in the bottom quarter of peers — behind the median of",
  };
  return `You're at ${own}, ${phrase[r.band!]} ${f(r.p50)} (${m.direction === "higher" ? "higher" : "lower"} is better). ${range}`;
}
