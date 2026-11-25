import "server-only";
import { tx, type Q } from "@/server/db";
import {
  DEFAULT_FRICTION_WEIGHTS, ENGAGED_EQI, FRICTION_KINDS, MIN_CELL_SESSIONS, MIN_HEATMAP_CLICKS, MIN_PATTERN_SESSIONS, READ_WPM,
  REFIT_MIN_CONVERSIONS, STUDY_CHANNELS, parseExperienceSettings, zoneOf,
  type AttentionZone, type FrictionKind, type StudyChannel,
} from "@/lib/experience";
import { benjaminiHochberg, logistic, mannWhitney, markovRemoval, median, mixAdjusted, twoPropZ } from "./stats";

/**
 * Science engine, step 2: the seven measures (spec §5) over any window × cohort × device, read from
 * the derived tables (bx_sessions, bx_session_pages) plus section attention and the heatmap tables.
 * Every rate below the 385-session gate is withheld ("insufficient sample"), never shown as a number.
 */

export type Filters = { days: number; channel?: StudyChannel | "all"; device?: "all" | "mobile" | "tablet" | "desktop"; includeSynthetic?: boolean };
const DAYS = (d: number) => Math.min(365, Math.max(1, Math.round(d || 90)));

function where(f: Filters, alias = "", first = 2): { sql: string; params: unknown[] } {
  const a = alias ? `${alias}.` : "";
  const parts = [`${a}started_at >= now() - ($${first} || ' days')::interval`];
  const params: unknown[] = [String(DAYS(f.days))];
  if (f.channel && f.channel !== "all") {
    params.push(f.channel);
    parts.push(`${a}channel = $${first + params.length - 1}`);
  }
  if (f.device && f.device !== "all") {
    params.push(f.device);
    parts.push(`${a}device = $${first + params.length - 1}`);
  }
  return { sql: parts.join(" and "), params };
}

// ───────────── friction weights ─────────────

export type Weights = { weights: Record<FrictionKind, number>; method: "default" | "fitted"; nSessions: number; nConversions: number; fittedAt: string | null };

export async function getWeights(q: Q, tenantId: string): Promise<Weights> {
  const r = await q.one<{ weights: Record<FrictionKind, number>; method: string; n_sessions: number; n_conversions: number; fitted_at: Date }>(
    `select weights, method, n_sessions, n_conversions, fitted_at from bx_weights where tenant_id = $1`,
    [tenantId],
  );
  if (!r || r.method !== "fitted") return { weights: { ...DEFAULT_FRICTION_WEIGHTS }, method: "default", nSessions: r?.n_sessions ?? 0, nConversions: r?.n_conversions ?? 0, fittedAt: r ? new Date(r.fitted_at).toISOString() : null };
  return { weights: r.weights, method: "fitted", nSessions: r.n_sessions, nConversions: r.n_conversions, fittedAt: new Date(r.fitted_at).toISOString() };
}

/**
 * Refit from the last 90 days once there are ≥300 conversions: logistic regression of conversion on the
 * five session-level friction indicators; weight_k ∝ max(0, −β_k) (friction that lowers conversion
 * weighs more), normalised to 1. If no indicator lowers conversion the defaults stay.
 */
export async function refitWeights(tenantId: string) {
  return tx([tenantId], async (q) => {
    const rows = await q.q<{ rage: boolean; dead: boolean; err: boolean; uturn: boolean; fab: boolean; conv: boolean }>(
      `select rage > 0 rage, dead > 0 dead, err > 0 err, uturn > 0 uturn, form_abandon fab, converted conv
         from bx_sessions where tenant_id = $1 and started_at >= now() - interval '90 days' and not synthetic`,
      [tenantId],
    );
    const conv = rows.filter((r) => r.conv).length;
    if (conv < REFIT_MIN_CONVERSIONS) {
      await q.q(
        `insert into bx_weights (tenant_id, weights, method, n_sessions, n_conversions) values ($1,$2,'default',$3,$4)
         on conflict (tenant_id) do update set weights = excluded.weights, method = 'default', n_sessions = excluded.n_sessions, n_conversions = excluded.n_conversions, fitted_at = now()`,
        [tenantId, JSON.stringify(DEFAULT_FRICTION_WEIGHTS), rows.length, conv],
      );
      return { method: "default" as const, conversions: conv };
    }
    const X = rows.map((r) => [r.rage, r.err, r.dead, r.uturn, r.fab].map((b) => (b ? 1 : 0)));
    const beta = logistic(X, rows.map((r) => (r.conv ? 1 : 0))).slice(1);
    const raw = beta.map((b) => Math.max(0, -b));
    const sum = raw.reduce((s, v) => s + v, 0);
    const keys: FrictionKind[] = ["rage", "err", "dead", "uturn", "fab"];
    const weights = sum > 0 ? Object.fromEntries(keys.map((k, i) => [k, Math.round((raw[i] / sum) * 1000) / 1000])) : { ...DEFAULT_FRICTION_WEIGHTS };
    await q.q(
      `insert into bx_weights (tenant_id, weights, method, n_sessions, n_conversions) values ($1,$2,$3,$4,$5)
       on conflict (tenant_id) do update set weights = excluded.weights, method = excluded.method, n_sessions = excluded.n_sessions, n_conversions = excluded.n_conversions, fitted_at = now()`,
      [tenantId, JSON.stringify(weights), sum > 0 ? "fitted" : "default", rows.length, conv],
    );
    return { method: sum > 0 ? ("fitted" as const) : ("default" as const), conversions: conv };
  });
}

// ───────────── pages: friction, conversion, priority ─────────────

type PageAgg = { path_t: string; channel: string; device: string; n: number; conv: number; qual: number; rage: number; dead: number; err: number; uturn: number; fab: number; anyf: number; eqi_sum: number };

async function pageAggs(q: Q, tenantId: string, f: Filters) {
  const w = where(f, "", 2);
  await q.q(`set local enable_nestloop = off`);
  return q.q<PageAgg>(
    `select path_t, channel, device, count(*)::int n, count(*) filter (where conv)::int conv, count(*) filter (where qualified)::int qual,
            count(*) filter (where rage)::int rage, count(*) filter (where dead)::int dead, count(*) filter (where err)::int err,
            count(*) filter (where uturn)::int uturn, count(*) filter (where fab)::int fab,
            count(*) filter (where rage or dead or err or uturn or fab)::int anyf, coalesce(sum(eqi), 0)::float eqi_sum
       from bx_session_pages where tenant_id = $1 and ${w.sql} ${f.includeSynthetic === false ? "and not synthetic" : ""}
      group by 1,2,3`,
    [tenantId, ...w.params],
  );
}

export function frictionScore(c: { n: number; rage: number; dead: number; err: number; uturn: number; fab: number }, w: Record<FrictionKind, number>) {
  if (!c.n) return { F: 0, rates: { rage: 0, err: 0, dead: 0, uturn: 0, fab: 0 } as Record<FrictionKind, number> };
  const rates = { rage: c.rage / c.n, err: c.err / c.n, dead: c.dead / c.n, uturn: c.uturn / c.n, fab: c.fab / c.n } as Record<FrictionKind, number>;
  const F = 100 * FRICTION_KINDS.reduce((s, k) => s + w[k] * rates[k], 0);
  return { F: Math.round(F * 10) / 10, rates };
}

function sumAgg(rows: PageAgg[]) {
  return rows.reduce(
    (a, r) => ({ n: a.n + r.n, conv: a.conv + r.conv, qual: a.qual + r.qual, rage: a.rage + r.rage, dead: a.dead + r.dead, err: a.err + r.err, uturn: a.uturn + r.uturn, fab: a.fab + r.fab, anyf: a.anyf + r.anyf, eqi_sum: a.eqi_sum + r.eqi_sum }),
    { n: 0, conv: 0, qual: 0, rage: 0, dead: 0, err: 0, uturn: 0, fab: 0, anyf: 0, eqi_sum: 0 },
  );
}

export type PageRow = {
  path_t: string; sessions: number; enough: boolean;
  cr: number | null; qualRate: number | null; F: number | null; rates: Record<FrictionKind, number> | null; eqiAvg: number | null;
  crTarget: number | null; bestChannel: string | null; priority: number;
};

/** Pages ranked by expected lead gain: sessions × F/100 × (CR_target − CR), CR_target = best mix-adjusted cohort CR on that page. */
export async function pages(tenantId: string, f: Filters): Promise<{ weights: Weights; pages: PageRow[] }> {
  return tx([tenantId], async (q) => {
    const weights = await getWeights(q, tenantId);
    const all = await pageAggs(q, tenantId, { ...f, channel: "all" });
    const scoped = f.channel && f.channel !== "all" ? all.filter((r) => r.channel === f.channel) : all;
    const byPage = new Map<string, PageAgg[]>();
    for (const r of scoped) (byPage.get(r.path_t) ?? byPage.set(r.path_t, []).get(r.path_t)!).push(r);
    const allByPage = new Map<string, PageAgg[]>();
    for (const r of all) (allByPage.get(r.path_t) ?? allByPage.set(r.path_t, []).get(r.path_t)!).push(r);
    const out: PageRow[] = [];
    for (const [path_t, rows] of byPage) {
      const s = sumAgg(rows);
      const enough = s.n >= MIN_CELL_SESSIONS;
      const fr = frictionScore(s, weights.weights);
      // CR target: best mix-adjusted CR any cohort with enough sessions reaches on this page.
      const pageAll = allByPage.get(path_t) ?? [];
      const devTot = new Map<string, number>();
      for (const r of pageAll) devTot.set(r.device, (devTot.get(r.device) ?? 0) + r.n);
      let best: { ch: string; cr: number } | null = null;
      for (const ch of STUDY_CHANNELS) {
        const cells = pageAll.filter((r) => r.channel === ch);
        if (cells.reduce((a, c) => a + c.n, 0) < MIN_CELL_SESSIONS) continue;
        const adj = mixAdjusted(cells.map((c) => ({ device: c.device, x: c.conv, n: c.n })), devTot);
        if (adj !== null && (!best || adj > best.cr)) best = { ch, cr: adj };
      }
      const cr = enough ? s.conv / s.n : null;
      const priority = enough && best && cr !== null ? Math.max(0, s.n * (fr.F / 100) * (best.cr - cr)) : 0;
      out.push({
        path_t, sessions: s.n, enough, cr, qualRate: enough ? s.qual / s.n : null, F: enough ? fr.F : null, rates: enough ? fr.rates : null,
        eqiAvg: enough ? Math.round((s.eqi_sum / s.n) * 10) / 10 : null, crTarget: best?.cr ?? null, bestChannel: best?.ch ?? null,
        priority: Math.round(priority * 100) / 100,
      });
    }
    out.sort((a, b) => b.priority - a.priority || b.sessions - a.sessions);
    return { weights, pages: out };
  });
}

// ───────────── attention ─────────────

export type SectionRow = { section: string; sessions: number; reached: number; reach: number | null; readDepth: number | null; words: number; zone: AttentionZone | null; isKey: boolean; enough: boolean };

export async function attention(tenantId: string, pathT: string, f: Filters): Promise<{ sessions: number; sections: SectionRow[] }> {
  return tx([tenantId], async (q) => {
    const w = where(f, "s", 3);
    const cohort = !!((f.channel && f.channel !== "all") || (f.device && f.device !== "all"));
    await q.q(`set local enable_nestloop = off`);
    const inCohort = (col: string) => (cohort ? `and ${col} in (select s.session_id from bx_sessions s where s.tenant_id = $1 and ${w.sql})` : "");
    const params = [tenantId, pathT, ...(cohort ? w.params : [w.params[0]])];
    const base = await q.one<{ n: number }>(
      `select count(distinct p.session_id)::int n from bx_pageviews p
        where p.tenant_id = $1 and p.path_t = $2 and p.ts_start >= now() - ($3 || ' days')::interval ${inCohort("p.session_id")}`,
      params,
    );
    const n = base?.n ?? 0;
    const rows = await q.q<{ section: string; reached: number; med_ms: number | null; words: number; is_key: boolean }>(
      `with per as (
         select x.session_id, x.section, max(x.visible_ms) ms, max(x.words) words, bool_or(x.is_key) is_key
           from bx_sections x
          where x.tenant_id = $1 and x.path_t = $2 and x.ts >= now() - ($3 || ' days')::interval ${inCohort("x.session_id")}
          group by 1, 2)
       select section, count(*) filter (where ms > 0)::int reached,
              (percentile_cont(0.5) within group (order by ms) filter (where ms > 0))::float med_ms,
              max(words)::int words, bool_or(is_key) is_key
         from per group by section`,
      params,
    );
    const enough = n >= MIN_CELL_SESSIONS;
    const sections = rows.map((r) => {
      const reach = n ? r.reached / n : null;
      const expectedMs = r.words > 0 ? (r.words / READ_WPM) * 60_000 : null;
      const readDepth = r.med_ms != null && expectedMs ? Math.min(1.5, r.med_ms / expectedMs) : null;
      return {
        section: r.section, sessions: n, reached: r.reached, words: r.words, isKey: r.is_key, enough,
        reach: enough ? reach : null, readDepth: enough ? readDepth : null,
        zone: enough && reach !== null && readDepth !== null ? zoneOf(reach, readDepth) : null,
      };
    });
    sections.sort((a, b) => (b.reach ?? 0) - (a.reach ?? 0));
    return { sessions: n, sections };
  });
}

// ───────────── heatmaps ─────────────

export type HeatKind = "click" | "rage" | "dead" | "move" | "scroll";
export type HeatResult = {
  kind: HeatKind; path_t: string; bp: string; total: number; enough: boolean; threshold: number; includesAnonymous: boolean;
  elements: { selector: string; label: string | null; n: number; points: { x: number; y: number; n: number }[] }[];
  move: { c: number; r: number; n: number }[];
  scroll: { depth: number; reach: number }[];
};

export async function heatmap(tenantId: string, pathT: string, bp: string, kind: HeatKind, f: Filters): Promise<HeatResult> {
  return tx([tenantId], async (q) => {
    await q.q(`set local enable_nestloop = off`);
    const base: HeatResult = { kind, path_t: pathT, bp, total: 0, enough: false, threshold: MIN_HEATMAP_CLICKS, includesAnonymous: false, elements: [], move: [], scroll: [] };
    const w = where(f, "s", 4);
    const cohort = !!((f.channel && f.channel !== "all") || (f.device && f.device !== "all"));
    if (kind === "click" || kind === "rage" || kind === "dead") {
      // No cohort filter → no join at all; with one → a hashed semi-join on the cohort's sessions.
      const sessFilter = cohort ? `and e.session_id in (select s.session_id from bx_sessions s where s.tenant_id = $1 and ${w.sql})` : "";
      const rows = await q.q<{ selector: string; label: string | null; x: number; y: number; n: number }>(
        `select e.selector, max(e.label) label, least(19, floor(coalesce(e.ox, 0.5) * 20))::int x, least(19, floor(coalesce(e.oy, 0.5) * 20))::int y, sum(e.n)::int n
           from bx_events e
          where e.tenant_id = $1 and e.path_t = $2 and e.bp = $3 and e.type = '${kind}' and e.selector is not null
            and e.ts >= now() - ($4 || ' days')::interval ${sessFilter}
          group by 1, 3, 4`,
        [tenantId, pathT, bp, ...(cohort ? w.params : [w.params[0]])],
      );
      // The anonymous tier carries no cohort: it only joins the "everyone" view.
      const anon = cohort ? [] : await q.q<{ selector: string; x: number; y: number; n: number }>(
        `select selector, (cx * 2 + 1)::int x, (cy * 2 + 1)::int y, sum(n)::int n from bx_heat_anon
          where tenant_id = $1 and path_t = $2 and bp = $3 and kind = $4 and day >= (now() - ($5 || ' days')::interval)::date group by 1,2,3`,
        [tenantId, pathT, bp, kind, String(DAYS(f.days))],
      );
      base.includesAnonymous = anon.length > 0;
      const by = new Map<string, HeatResult["elements"][number]>();
      for (const r of [...rows, ...anon.map((a) => ({ ...a, label: null }))]) {
        const e = by.get(r.selector) ?? { selector: r.selector, label: r.label, n: 0, points: [] };
        e.n += r.n;
        if (!e.label && r.label) e.label = r.label;
        e.points.push({ x: (r.x + 0.5) / 20, y: (r.y + 0.5) / 20, n: r.n });
        by.set(r.selector, e);
      }
      base.elements = [...by.values()].sort((a, b) => b.n - a.n).slice(0, 300);
      base.total = base.elements.reduce((s, e) => s + e.n, 0);
    } else if (kind === "move") {
      const rows = await q.q<{ cells: Record<string, number> }>(
        `select m.cells from bx_move m
          where m.tenant_id = $1 and m.path_t = $2 and m.bp = $3 and m.ts >= now() - ($4 || ' days')::interval
            ${cohort ? `and m.pageview_id in (select p.pageview_id from bx_pageviews p where p.tenant_id = $1 and p.path_t = $2 and p.session_id in (select s.session_id from bx_sessions s where s.tenant_id = $1 and ${w.sql}))` : ""}
          limit 5000`,
        [tenantId, pathT, bp, ...(cohort ? w.params : [w.params[0]])],
      );
      const grid = new Map<string, number>();
      for (const r of rows) for (const [k, v] of Object.entries(r.cells)) grid.set(k, (grid.get(k) ?? 0) + Number(v));
      base.move = [...grid.entries()].map(([k, n]) => {
        const [c, rr] = k.split(",").map(Number);
        return { c, r: rr, n };
      });
      base.total = rows.length;
    } else {
      const rows = await q.q<{ b: number; n: number }>(
        `select least(20, floor(p.max_scroll / 5))::int b, count(*)::int n
           from bx_pageviews p
          where p.tenant_id = $1 and p.path_t = $2 and p.bp = $3 and p.ts_start >= now() - ($4 || ' days')::interval
            ${cohort ? `and p.session_id in (select s.session_id from bx_sessions s where s.tenant_id = $1 and ${w.sql})` : ""}
          group by 1`,
        [tenantId, pathT, bp, ...(cohort ? w.params : [w.params[0]])],
      );
      const anon = cohort ? [] : await q.q<{ b: number; n: number }>(
        `select bucket b, sum(n)::int n from bx_scroll_anon where tenant_id = $1 and path_t = $2 and bp = $3 and day >= (now() - ($4 || ' days')::interval)::date group by 1`,
        [tenantId, pathT, bp, String(DAYS(f.days))],
      );
      base.includesAnonymous = anon.length > 0;
      const hist = new Array<number>(21).fill(0);
      for (const r of [...rows, ...anon]) hist[r.b] += r.n;
      const tot = hist.reduce((s, v) => s + v, 0);
      // reach(d) = share of page views that scrolled at least d%
      let acc = tot;
      base.scroll = hist.map((v, i) => {
        const reach = tot ? acc / tot : 0;
        acc -= v;
        return { depth: i * 5, reach };
      });
      base.total = tot;
    }
    base.enough = kind === "scroll" || kind === "move" ? base.total >= MIN_PATTERN_SESSIONS : base.total >= MIN_HEATMAP_CLICKS;
    return base;
  });
}

/** Page templates with data for a picker: page views and clicks per breakpoint in the window. */
export async function pageList(tenantId: string, days: number) {
  return tx([tenantId], (q) =>
    q.q<{ path_t: string; views: number; desktop: number; tablet: number; mobile: number }>(
      `select path_t, count(*)::int views, count(*) filter (where bp = 'desktop')::int desktop, count(*) filter (where bp = 'tablet')::int tablet, count(*) filter (where bp = 'mobile')::int mobile
         from bx_pageviews where tenant_id = $1 and ts_start >= now() - ($2 || ' days')::interval group by 1
       union all
       select path_t, 0, 0, 0, 0 from bx_heat_anon a where tenant_id = $1 and day >= (now() - ($2 || ' days')::interval)::date
         and not exists (select 1 from bx_pageviews p where p.tenant_id = a.tenant_id and p.path_t = a.path_t) group by 1
       order by views desc limit 300`,
      [tenantId, String(DAYS(days))],
    ),
  );
}

// ───────────── journeys ─────────────

export async function journeys(tenantId: string, f: Filters) {
  return tx([tenantId], async (q) => {
    const w = where(f, "s", 2);
    // Set-based: hash the cohort's sessions, then one pass over page views (never a nested loop).
    await q.q(`set local enable_nestloop = off`);
    const rows = await q.q<{ session_id: string; converted: boolean; pages: string[] }>(
      `with s as (select s.session_id, s.converted from bx_sessions s where s.tenant_id = $1 and ${w.sql} limit 50000)
       select p.session_id, s.converted, array_agg(p.path_t order by p.ts_start) pages
         from bx_pageviews p join s on s.session_id = p.session_id
        where p.tenant_id = $1 and p.ts_start >= now() - ($2 || ' days')::interval - interval '1 day'
        group by 1, 2`,
      [tenantId, ...w.params],
    );
    const enough = rows.length >= MIN_CELL_SESSIONS;
    const m = markovRemoval(rows.map((r) => ({ pages: r.pages, converted: r.converted })), MIN_PATTERN_SESSIONS);
    const paths = new Map<string, { n: number; conv: number }>();
    for (const r of rows) {
      const seq: string[] = [];
      for (const p of r.pages) if (seq[seq.length - 1] !== p) seq.push(p);
      const key = seq.slice(0, 3).join(" → ");
      const e = paths.get(key) ?? { n: 0, conv: 0 };
      e.n++;
      if (r.converted) e.conv++;
      paths.set(key, e);
    }
    return {
      sessions: rows.length,
      enough,
      baseConversion: enough ? m.baseConversion : null,
      pages: enough ? m.pages.slice(0, 25) : [],
      topPaths: [...paths.entries()].filter(([, v]) => v.n >= MIN_PATTERN_SESSIONS).map(([path, v]) => ({ path, sessions: v.n, cr: v.conv / v.n })).sort((a, b) => b.sessions - a.sessions).slice(0, 15),
    };
  });
}

// ───────────── studies ─────────────

export type StudyConfig = {
  channels: StudyChannel[];
  days: number;
  device: "all" | "mobile" | "tablet" | "desktop";
  pages: string[];
  includeSynthetic: boolean;
};

type Cmp = { page: string | null; metric: "cr" | "friction" | "eqi"; a: StudyChannel; b: StudyChannel; valueA: number; valueB: number; rel: number | null; p: number; q?: number; significant?: boolean; meaningful?: boolean };

export async function runStudy(tenantId: string, cfg: StudyConfig) {
  const days = DAYS(cfg.days);
  return tx([tenantId], async (q) => {
    await q.q(`set local enable_nestloop = off`);
    const settings = parseExperienceSettings((await q.one<{ e: unknown }>(`select settings->'experience' e from tenants where id = $1`, [tenantId]))?.e);
    const weights = await getWeights(q, tenantId);
    const f: Filters = { days, device: cfg.device, includeSynthetic: cfg.includeSynthetic };
    const aggs = (await pageAggs(q, tenantId, f)).filter((r) => (cfg.channels as string[]).includes(r.channel));
    const synth = await q.one<{ n: number }>(`select count(*)::int n from bx_sessions where tenant_id = $1 and synthetic and started_at >= now() - ($2 || ' days')::interval`, [tenantId, String(days)]);

    // Cohort-level (sessions, not page views)
    const sess = await q.q<{ channel: string; eqi: number; converted: boolean; qualified: boolean; lead: boolean; anyf: boolean; campaign: string | null; landing_t: string | null; is_new: boolean | null }>(
      `select s.channel, s.eqi, s.converted, s.qualified, s.lead_id is not null lead,
              (s.rage > 0 or s.dead > 0 or s.err > 0 or s.uturn > 0 or s.form_abandon) anyf, s.campaign, s.landing_t, r.is_new
         from bx_sessions s left join session_rollup r on r.tenant_id = s.tenant_id and r.session_id = s.session_id
        where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval and s.channel = any($3::text[])
          ${cfg.device !== "all" ? "and s.device = $4" : ""} ${cfg.includeSynthetic ? "" : "and not s.synthetic"}`,
      cfg.device !== "all" ? [tenantId, String(days), cfg.channels, cfg.device] : [tenantId, String(days), cfg.channels],
    );
    const spend = await q.one<{ spend: number }>(`select coalesce(sum(spend), 0)::float spend from ad_performance where tenant_id = $1 and date >= (now() - ($2 || ' days')::interval)::date`, [tenantId, String(days)]);
    const campSpend = await q.q<{ campaign: string; spend: number }>(
      `select lower(campaign) campaign, sum(spend)::float spend from ad_performance where tenant_id = $1 and date >= (now() - ($2 || ' days')::interval)::date group by 1`,
      [tenantId, String(days)],
    );

    const cohorts = cfg.channels.map((ch) => {
      const s = sess.filter((x) => x.channel === ch);
      const n = s.length, enough = n >= MIN_CELL_SESSIONS;
      const conv = s.filter((x) => x.converted).length, qual = s.filter((x) => x.qualified).length;
      const engaged = s.filter((x) => x.eqi >= ENGAGED_EQI).length;
      const pa = sumAgg(aggs.filter((r) => r.channel === ch));
      const fr = frictionScore(pa, weights.weights);
      let sqi: Record<string, unknown> = {};
      if (ch === "paid") {
        const sp = spend?.spend ?? 0;
        const byCamp = new Map<string, { n: number; engaged: number; qual: number }>();
        for (const x of s) {
          const k = (x.campaign ?? "(not set)").toLowerCase();
          const e = byCamp.get(k) ?? { n: 0, engaged: 0, qual: 0 };
          e.n++;
          if (x.eqi >= ENGAGED_EQI) e.engaged++;
          if (x.qualified) e.qual++;
          byCamp.set(k, e);
        }
        sqi = {
          spend: sp,
          spendConnected: sp > 0,
          costPerEngagedSession: enough && sp > 0 && engaged ? sp / engaged : null,
          costPerQualifiedLead: enough && sp > 0 && qual ? sp / qual : null,
          campaigns: [...byCamp.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 10).map(([campaign, v]) => {
            const cs = campSpend.find((c) => c.campaign === campaign)?.spend ?? null;
            return { campaign, sessions: v.n, enough: v.n >= MIN_CELL_SESSIONS, engagedShare: v.n >= MIN_CELL_SESSIONS ? v.engaged / v.n : null, qualified: v.qual, spend: cs, costPerQualifiedLead: cs && v.qual ? cs / v.qual : null };
          }),
        };
      } else if (ch === "seo") {
        const byLp = new Map<string, { n: number; conv: number; qual: number; eqi: number[] }>();
        for (const x of s) {
          const k = x.landing_t ?? "/";
          const e = byLp.get(k) ?? { n: 0, conv: 0, qual: 0, eqi: [] };
          e.n++;
          if (x.converted) e.conv++;
          if (x.qualified) e.qual++;
          e.eqi.push(x.eqi);
          byLp.set(k, e);
        }
        sqi = {
          landingPages: [...byLp.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 10).map(([page, v]) => {
            const ok = v.n >= MIN_CELL_SESSIONS;
            return { page, sessions: v.n, enough: ok, cr: ok ? v.conv / v.n : null, qualRate: ok ? v.qual / v.n : null, eqiMedian: ok ? median(v.eqi) : null };
          }),
        };
      } else if (ch === "direct") {
        const ret = s.filter((x) => x.is_new === false), fresh = s.filter((x) => x.is_new !== false);
        sqi = {
          returning: { sessions: ret.length, cr: ret.length >= MIN_CELL_SESSIONS ? ret.filter((x) => x.converted).length / ret.length : null },
          newVisitors: { sessions: fresh.length, cr: fresh.length >= MIN_CELL_SESSIONS ? fresh.filter((x) => x.converted).length / fresh.length : null },
        };
      }
      return {
        channel: ch, sessions: n, enough,
        cr: enough ? conv / n : null, qualRate: enough ? qual / n : null, leads: s.filter((x) => x.lead).length, qualified: qual,
        eqiMedian: enough ? median(s.map((x) => x.eqi)) : null, engagedShare: enough ? engaged / n : null,
        friction: enough ? fr : null, frictionShare: enough ? s.filter((x) => x.anyf).length / n : null,
        sqi,
      };
    });

    // Per-page cells by cohort, mix-adjusted by device, with comparisons
    const pagesAll = [...new Set(aggs.map((r) => r.path_t))];
    const pageTotals = pagesAll.map((p) => ({ p, n: aggs.filter((r) => r.path_t === p).reduce((s, r) => s + r.n, 0) })).sort((a, b) => b.n - a.n);
    const chosen = cfg.pages.length ? pageTotals.filter((x) => cfg.pages.includes(x.p)) : pageTotals.slice(0, 25);
    const cmps: Cmp[] = [];
    const pageOut = chosen.map(({ p }) => {
      const rows = aggs.filter((r) => r.path_t === p);
      const devTot = new Map<string, number>();
      for (const r of rows) devTot.set(r.device, (devTot.get(r.device) ?? 0) + r.n);
      const cells = cfg.channels.map((ch) => {
        const cr = rows.filter((r) => r.channel === ch);
        const s = sumAgg(cr);
        const enough = s.n >= MIN_CELL_SESSIONS;
        const fr = frictionScore(s, weights.weights);
        return {
          channel: ch, sessions: s.n, enough, conv: s.conv, anyf: s.anyf,
          cr: enough ? s.conv / s.n : null,
          crAdj: enough ? mixAdjusted(cr.map((c) => ({ device: c.device, x: c.conv, n: c.n })), devTot) : null,
          F: enough ? fr.F : null, rates: enough ? fr.rates : null, frictionShare: enough ? s.anyf / s.n : null,
          eqiAvg: enough ? s.eqi_sum / s.n : null,
        };
      });
      for (let i = 0; i < cells.length; i++)
        for (let j = i + 1; j < cells.length; j++) {
          const a = cells[i], b = cells[j];
          if (!a.enough || !b.enough) continue;
          const t = twoPropZ(a.conv, a.sessions, b.conv, b.sessions);
          cmps.push({ page: p, metric: "cr", a: a.channel, b: b.channel, valueA: a.crAdj ?? t.p1, valueB: b.crAdj ?? t.p2, rel: (b.crAdj ?? t.p2) > 0 ? ((a.crAdj ?? t.p1) - (b.crAdj ?? t.p2)) / (b.crAdj ?? t.p2) : null, p: t.p });
          const tf = twoPropZ(a.anyf, a.sessions, b.anyf, b.sessions);
          cmps.push({ page: p, metric: "friction", a: a.channel, b: b.channel, valueA: tf.p1, valueB: tf.p2, rel: tf.rel, p: tf.p });
        }
      const best = cells.filter((c) => c.crAdj !== null).sort((x, y) => (y.crAdj ?? 0) - (x.crAdj ?? 0))[0] ?? null;
      const tot = sumAgg(rows);
      const fr = frictionScore(tot, weights.weights);
      const crAll = tot.n ? tot.conv / tot.n : 0;
      return {
        path_t: p, sessions: tot.n, cells,
        best: best ? { channel: best.channel, crAdj: best.crAdj } : null,
        priority: tot.n >= MIN_CELL_SESSIONS && best?.crAdj != null ? Math.round(Math.max(0, tot.n * (fr.F / 100) * (best.crAdj - crAll)) * 100) / 100 : 0,
      };
    });
    // Session EQI between cohorts (Mann–Whitney; EQI is skewed)
    for (let i = 0; i < cfg.channels.length; i++)
      for (let j = i + 1; j < cfg.channels.length; j++) {
        const A = sess.filter((x) => x.channel === cfg.channels[i]).map((x) => x.eqi), B = sess.filter((x) => x.channel === cfg.channels[j]).map((x) => x.eqi);
        if (A.length < MIN_CELL_SESSIONS || B.length < MIN_CELL_SESSIONS) continue;
        const t = mannWhitney(A, B);
        const ma = median(A) ?? 0, mb = median(B) ?? 0;
        cmps.push({ page: null, metric: "eqi", a: cfg.channels[i], b: cfg.channels[j], valueA: ma, valueB: mb, rel: mb ? (ma - mb) / mb : null, p: t.p });
      }
    const qs = benjaminiHochberg(cmps.map((c) => c.p));
    cmps.forEach((c, i) => {
      c.q = qs[i];
      c.significant = qs[i] < 0.05;
      c.meaningful = c.rel !== null && Math.abs(c.rel) >= settings.minEffect;
    });

    const notes = [
      "Rates below 385 sessions per cell are withheld (95% confidence, ±5 points).",
      "Conversion rates are mix-adjusted to each page's device mix; significance uses a two-proportion z-test on the raw counts, corrected for multiple pages with Benjamini–Hochberg.",
      `A difference is reported as a finding only when it is significant after correction AND at least ${Math.round(settings.minEffect * 100)}% relative.`,
    ];
    if (cfg.channels.includes("direct")) notes.push("Direct always includes some untagged traffic (WhatsApp shares, app links, bookmarks).");
    if (cfg.channels.includes("seo")) notes.push("Search Console does not expose queries per session, so SEO quality is reported per landing page, never per visitor.");
    if (cfg.channels.includes("paid") && !(spend?.spend)) notes.push("No ad spend in the window (connect Windsor.ai on Campaigns) — cost metrics are not available.");
    if ((synth?.n ?? 0) > 0) notes.push(cfg.includeSynthetic ? `Includes ${synth!.n} synthetic demo sessions — not real behaviour.` : `${synth!.n} synthetic demo sessions excluded.`);

    return {
      generatedAt: new Date().toISOString(),
      window: { days, from: new Date(Date.now() - days * 86400_000).toISOString(), to: new Date().toISOString() },
      gate: MIN_CELL_SESSIONS,
      minEffect: settings.minEffect,
      weights,
      cohorts,
      pages: pageOut,
      comparisons: cmps.sort((a, b) => (a.q ?? 1) - (b.q ?? 1)),
      findings: cmps.filter((c) => c.significant && c.meaningful),
      notes,
    };
  });
}

// ───────────── overview ─────────────

export async function overview(tenantId: string, days: number) {
  const d = DAYS(days);
  const top = await pages(tenantId, { days: d });
  return tx([tenantId], async (q) => {
    const c = await q.one<{ sessions: number; pageviews: number; replays: number; synthetic: number; events: number }>(
      `select (select count(*)::int from bx_sessions where tenant_id = $1 and started_at >= now() - ($2 || ' days')::interval) sessions,
              (select count(*)::int from bx_pageviews where tenant_id = $1 and ts_start >= now() - ($2 || ' days')::interval) pageviews,
              (select count(distinct session_id)::int from bx_replay_chunks where tenant_id = $1 and expires_at > now()) replays,
              (select count(*)::int from bx_sessions where tenant_id = $1 and synthetic and started_at >= now() - ($2 || ' days')::interval) synthetic,
              (select count(*)::int from bx_events where tenant_id = $1 and ts >= now() - ($2 || ' days')::interval) events`,
      [tenantId, String(d)],
    );
    const consent = await q.one<{ analytics: number; experience: number }>(
      `with latest as (select distinct on (anon_id, category) anon_id, category, granted and withdrawn_at is null ok
                         from consent_records where tenant_id = $1 and granted_at >= now() - ($2 || ' days')::interval and category in ('analytics','experience')
                        order by anon_id, category, granted_at desc)
       select count(*) filter (where category = 'analytics' and ok)::int analytics, count(*) filter (where category = 'experience' and ok)::int experience from latest`,
      [tenantId, String(d)],
    );
    const ch = await q.q<{ channel: string; n: number; conv: number; eqi_med: number | null; anyf: number }>(
      `select channel, count(*)::int n, count(*) filter (where converted)::int conv, percentile_cont(0.5) within group (order by eqi)::float eqi_med,
              count(*) filter (where rage > 0 or dead > 0 or err > 0 or uturn > 0 or form_abandon)::int anyf
         from bx_sessions where tenant_id = $1 and started_at >= now() - ($2 || ' days')::interval group by 1`,
      [tenantId, String(d)],
    );
    const enabled = await q.one<{ on: boolean }>(`select 'experience' = any(enabled_categories) "on" from tenant_event_config where tenant_id = $1`, [tenantId]);
    return {
      days: d,
      enabled: !!enabled?.on,
      captured: c,
      consent: { analytics: consent?.analytics ?? 0, experience: consent?.experience ?? 0, rate: consent?.analytics ? (consent.experience ?? 0) / consent.analytics : null },
      channels: ch.map((r) => ({ channel: r.channel, sessions: r.n, enough: r.n >= MIN_CELL_SESSIONS, cr: r.n >= MIN_CELL_SESSIONS ? r.conv / r.n : null, eqiMedian: r.n >= MIN_CELL_SESSIONS ? r.eqi_med : null, frictionShare: r.n >= MIN_CELL_SESSIONS ? r.anyf / r.n : null })),
      weights: top.weights,
      fixes: top.pages.filter((p) => p.priority > 0).slice(0, 8),
      pagesWithData: top.pages.length,
      pagesEnough: top.pages.filter((p) => p.enough).length,
    };
  });
}
