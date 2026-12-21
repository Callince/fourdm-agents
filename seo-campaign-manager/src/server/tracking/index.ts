import "server-only";
import { tx } from "../db";
import { breathe } from "../lag";
import { brandDomain, CAMPAIGN_COLS, type Campaign } from "../campaigns";
import { asArr, asNum, asStr, obj, strList } from "../agents/shared";

/**
 * Live tracking (Agent 21's engine). `tick` is called by the scheduler:
 *   hourly  — GA4 organic funnel (first-party pull, then the funnel snapshot)
 *   report  — every second hour: the dashboard snapshot (funnel + keyword status board) and the alert pass
 *   daily   — Search Console + tracked positions, critical-page check, algorithm change log alerts
 *   weekly  — share of voice, backlinks, AI visibility, technical health (readings recomputed from the stored rows)
 * Free refreshes (the brand's own accounts, its own site, stored rows) run for every built campaign.
 * PAID refreshes run only when campaigns.status = 'live'. Today the one scheduled paid refresh is the daily DataForSEO
 * position check inside the Keywords slice's refreshRanks (it checks the status itself). No scheduled paid re-pull exists
 * for share of voice / backlinks / AI probes — no cross-slice interface is defined for one — so those weekly readings are
 * recomputed from stored rows and say so.
 * Everything is written to tracking_snapshots; alerts carry a reason and an action and are de-duplicated.
 */
export type SnapKind = "funnel" | "ranks" | "sov" | "backlinks" | "ai" | "technical" | "status_board";
export type TickKind = "hourly" | "report" | "daily" | "weekly";
export const GSC_LAG_NOTE = "Search Console data arrives two to three days late — the newest days are missing or incomplete until Google publishes them.";
export const SCHEDULE = [
  { source: "GA4 organic sessions and key events", every: "hourly", lag: "about an hour", paid: false },
  { source: "Dashboard snapshot (funnel, keyword status board, alerts)", every: "2 hours", lag: "—", paid: false },
  { source: "Search Console clicks and impressions", every: "daily", lag: "2–3 days (Google's own delay)", paid: false },
  { source: "Tracked keyword positions", every: "daily", lag: "Search Console: 2–3 days; DataForSEO: same day (live campaigns only)", paid: true },
  { source: "Critical pages (robots.txt, sitemap, priority pages)", every: "daily", lag: "—", paid: false },
  { source: "Algorithm change log", every: "daily", lag: "as published by the search engines", paid: false },
  { source: "Share of voice", every: "weekly", lag: "recomputed from the stored ranking rows; the paid re-pull happens when the competitive intelligence agent is re-run", paid: false },
  { source: "Backlinks", every: "weekly", lag: "recomputed from the stored link rows; the paid re-pull happens when the backlinks agent is re-run", paid: false },
  { source: "AI visibility", every: "weekly", lag: "recomputed from the stored probes (rates with the sample size); new probes are run when the AI visibility agent is re-run", paid: false },
  { source: "Technical health crawl", every: "weekly", lag: "—", paid: false },
];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(new Date(+new Date(s + "T00:00:00Z") + n * 864e5));
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || !b ? null : a / b);
const r1 = (v: number) => Math.round(v * 10) / 10;

// Interfaces owned by other slices. They are loaded lazily and every call is guarded: a missing or failing module
// never stops tracking — the snapshot is then built from the stored rows and says so.
type W = { from?: string; to?: string; prev_from?: string; prev_to?: string; counts?: Record<string, number>; clicks_at_stake?: Record<string, number>; keywords?: Record<string, unknown>[] };
type KeywordsMod = { statusBoard?: (t: string, c: string, w: 30 | 60, o?: { fresh?: boolean }) => Promise<W>; refreshRanks?: (t: string, c: string) => Promise<unknown> };
type CrawlMod = { quickHealth?: (t: string, c: string) => Promise<{ score?: number | null; changed?: unknown[] }> };
type ConnectMod = { pullFirstParty?: (t: string) => Promise<unknown> };
const lazy = async <T,>(load: () => Promise<unknown>): Promise<T | null> => {
  try {
    return (await load()) as T;
  } catch {
    return null;
  }
};
const keywordsMod = () => lazy<KeywordsMod>(() => import("../keywords" as string));
const crawlMod = () => lazy<CrawlMod>(() => import("../crawl" as string));
const connectMod = () => lazy<ConnectMod>(() => import("../connect" as string));

async function priorOutput(tenantId: string, campaignId: string, agent: string): Promise<Record<string, unknown>> {
  const r = await tx([tenantId], (q) => q.one<{ output: Record<string, unknown> | null }>(`select output from agent_runs where campaign_id = $1 and agent = $2 and status = 'done'`, [campaignId, agent]));
  return obj(r?.output);
}

// ───────────────────────── snapshots ─────────────────────────

// ponytail: each brand's 90-day daily sums, kept per process until the source's newest week is pulled again or a new
// day arrives. The hourly tick builds the funnel once per campaign and the report tick once more; each read ~2 M rows
// for the biggest brand. Ceiling: a pull that rewrote only older days shows from the next new day.
const funnelDays = new Map<string, { stamp: string; rows: unknown[] }>();
async function kept<T>(key: string, stamp: string, read: () => Promise<T[]>): Promise<T[]> {
  const hit = funnelDays.get(key);
  if (hit?.stamp === stamp) return hit.rows as T[];
  const rows = await read();
  funnelDays.set(key, { stamp, rows });
  return rows;
}

// ponytail: the 90 days are read SLICE days at a time, each slice in its own transaction with a pause between, so a
// request waits for one slice rather than the whole read (~14 s for the biggest brand on the server after a Search
// Console refresh; 3.2 s at ten-day slices). Same sums: every day is read whole. `$2`/`$3` are the slice's first and
// last day.
const SLICE = 5;
async function byDay<T>(tenantId: string, to: string, sql: string, openEnd = false): Promise<T[]> {
  const out: T[] = [];
  for (let back = 89; back >= 0; back -= SLICE) {
    const last = back < SLICE && openEnd ? "9999-12-31" : addDays(to, SLICE - 1 - back); // GA4 runs past Search Console's newest day
    out.push(...(await tx([tenantId], (q) => q.q<T>(sql, [tenantId, addDays(to, -back), last]))));
    await breathe();
  }
  return out;
}

async function funnelSnap(tenantId: string) {
  const mx = await tx([tenantId], (q) => q.one<{ gsc: string | null; ga4: string | null; gsc_pulled: string | null; ga4_pulled: string | null }>(
    `select (select to_char(max(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $1 and search_type = 'web') gsc, (select to_char(max(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1 and channel = 'Organic Search') ga4,
            ${["gsc", "ga4"].map((s) => `(select max(pulled_at) from ${s}_rows where tenant_id = $1 and date >= (select max(date) from ${s}_rows where tenant_id = $1) - 7) ${s}_pulled`).join(", ")}`, [tenantId]));
  // ponytail: every pull rewrites the newest days, so the last week holds the latest pull; over all rows this read
  // millions of them and held the database for up to 48 s after each brand's hourly refresh.
  // The funnel covers one window for every stage. Search Console is the slower source, so its newest day sets the window.
  const to = mx?.gsc ?? mx?.ga4 ?? null;
  const d = !to ? { mx, to: null as string | null, gd: [], ad: [] } : {
    mx, to,
    gd: await kept(`gsc|${tenantId}`, JSON.stringify([to, mx?.gsc_pulled]), () => byDay<{ date: string; clicks: number; impressions: number }>(tenantId, to,
      `select to_char(date,'YYYY-MM-DD') date, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2::date and $3::date group by 1 order by 1`)),
    ad: await kept(`ga4|${tenantId}`, JSON.stringify([to, mx?.ga4_pulled]), () => byDay<{ date: string; sessions: number; engaged: number; key_events: number; leads: number; purchases: number; revenue: number }>(tenantId, to,
      `select to_char(date,'YYYY-MM-DD') date, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged, sum(key_events)::float8 key_events, sum(leads)::float8 leads, sum(purchases)::float8 purchases, sum(revenue)::float8 revenue
       from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date between $2::date and $3::date group by 1 order by 1`, true)),
  };
  const now = iso(new Date());
  if (!d.to) return { as_of: new Date().toISOString(), has_data: false, stages: [], daily: [], note: "Neither Search Console nor GA4 has stored organic rows — connect them on Connect accounts.", gsc_to: null, ga4_to: null, lag_days: null, lag_note: GSC_LAG_NOTE };
  const from = addDays(d.to, -27), pFrom = addDays(d.to, -55), pTo = addDays(d.to, -28);
  // The 28 days and the 28 before them, summed from the daily rows; a window with no stored day stays empty.
  const win = <K extends string>(rows: Record<K | "date", number | string>[], keys: K[], lo: string, hi: string) => {
    const r = rows.filter((x) => (x.date as string) >= lo && (x.date as string) <= hi);
    return r.length ? (Object.fromEntries(keys.map((k) => [k, r.reduce((s, x) => s + Number(x[k]), 0)])) as Record<K, number>) : undefined;
  };
  const G = ["clicks", "impressions"] as ("clicks" | "impressions")[], A = ["sessions", "engaged", "key_events", "leads", "purchases", "revenue"] as ("sessions" | "engaged" | "key_events" | "leads" | "purchases" | "revenue")[];
  const gc = win(d.gd, G, from, d.to), gp = win(d.gd, G, pFrom, pTo), ac = win(d.ad, A, from, d.to), ap = win(d.ad, A, pFrom, pTo);
  const st = (stage: string, label: string, source: string, v: number | undefined, p: number | undefined) => ({ stage, label, source, basis: "observed", value: v ?? null, prev: p ?? null, vs_baseline: v != null && p ? (v - p) / p : null });
  const stages = [
    st("impressions", "Impressions", "gsc", gc?.impressions, gp?.impressions), st("clicks", "Clicks", "gsc", gc?.clicks, gp?.clicks), st("sessions", "Organic sessions", "ga4", ac?.sessions, ap?.sessions),
    st("engaged_sessions", "Engaged sessions", "ga4", ac?.engaged, ap?.engaged), st("key_events", "Key events", "ga4", ac?.key_events, ap?.key_events),
    ...(ac?.leads ? [st("leads", "Leads", "ga4", ac.leads, ap?.leads)] : []), ...(ac?.purchases ? [st("sales", "Sales", "ga4", ac.purchases, ap?.purchases)] : []),
  ];
  const days = new Map<string, { date: string; clicks: number | null; impressions: number | null; sessions: number | null; key_events: number | null }>();
  for (const r of d.gd) days.set(r.date, { date: r.date, clicks: r.clicks, impressions: r.impressions, sessions: null, key_events: null });
  for (const r of d.ad) days.set(r.date, { ...(days.get(r.date) ?? { date: r.date, clicks: null, impressions: null }), sessions: r.sessions, key_events: r.key_events });
  return {
    as_of: new Date().toISOString(), has_data: true, window: { from, to: d.to, days: 28 }, prev: { from: pFrom, to: pTo }, stages,
    rates: { ctr: ratio(gc?.clicks, gc?.impressions), sessions_per_click: ratio(ac?.sessions, gc?.clicks), engagement_rate: ratio(ac?.engaged, ac?.sessions), key_event_rate: ratio(ac?.key_events, ac?.sessions) },
    revenue: ac?.revenue || null, daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    gsc_to: d.mx?.gsc ?? null, ga4_to: d.mx?.ga4 ?? null, gsc_pulled_at: d.mx?.gsc_pulled ?? null, ga4_pulled_at: d.mx?.ga4_pulled ?? null,
    lag_days: d.mx?.gsc ? Math.round((+new Date(now) - +new Date(d.mx.gsc)) / 864e5) : null, lag_note: GSC_LAG_NOTE,
    note: "All stages cover the same 28 days, ending on the newest day Search Console has published; the comparison is the 28 days before.",
  };
}

/** Winning / Lost / Retention from rank_history when the Keywords slice's statusBoard is not reachable. Tolerance: one position. */
async function fallbackBoard(tenantId: string, campaignId: string, window: 30 | 60): Promise<W & { fallback: true }> {
  const rows = await tx([tenantId], async (q) => {
    const mx = await q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from rank_history where campaign_id = $1`, [campaignId]);
    if (!mx?.d) return { to: null as string | null, rows: [] as { keyword: string; cluster: string; priority: number; url: string; pos_now: number | null; pos_prev: number | null }[] };
    const rows = await q.q<{ keyword: string; cluster: string; priority: number; url: string; pos_now: number | null; pos_prev: number | null }>(
      `select t.keyword, t.cluster, t.priority, t.target_url url,
              (select avg(position)::float8 from rank_history h where h.campaign_id = t.campaign_id and h.keyword = t.keyword and h.date > $2::date - $3::int) pos_now,
              (select avg(position)::float8 from rank_history h where h.campaign_id = t.campaign_id and h.keyword = t.keyword and h.date <= $2::date - $3::int and h.date > $2::date - 2 * $3::int) pos_prev
       from tracked_keywords t where t.campaign_id = $1`, [campaignId, mx.d, window]);
    return { to: mx.d, rows };
  });
  if (!rows.to) return { counts: { winning: 0, lost: 0, retention: 0, ai: 0 }, keywords: [], fallback: true };
  const keywords = rows.rows.map((r) => {
    const now = r.pos_now, prev = r.pos_prev;
    const delta = now != null && prev != null ? now - prev : null;
    const status = now == null ? (prev != null ? "lost" : "retention") : now <= 3 || (delta != null && delta < -1) || (prev == null) ? "winning" : delta != null && delta > 1 ? "lost" : "retention";
    return { keyword: r.keyword, cluster: r.cluster, status, ai: false, pos_prev: prev == null ? null : r1(prev), pos_now: now == null ? null : r1(now), delta: delta == null ? null : r1(delta), url: r.url, priority: r.priority };
  });
  const count = (s: string) => keywords.filter((k) => k.status === s).length;
  return { from: addDays(rows.to, -(window - 1)), to: rows.to, prev_from: addDays(rows.to, -(2 * window - 1)), prev_to: addDays(rows.to, -window), counts: { winning: count("winning"), lost: count("lost"), retention: count("retention"), ai: 0 }, keywords, fallback: true };
}

async function boardSnap(tenantId: string, campaignId: string) {
  const mod = await keywordsMod();
  const out: Record<string, unknown> = {};
  for (const w of [30, 60] as const) {
    let b: (W & { fallback?: boolean }) | null = null;
    if (mod?.statusBoard) {
      try {
        b = await mod.statusBoard(tenantId, campaignId, w, { fresh: true }); // a snapshot records the newest data, so it waits for a rebuild
      } catch (e) {
        console.error("[tracking] statusBoard:", (e as Error).message);
      }
    }
    if (!b) b = await fallbackBoard(tenantId, campaignId, w);
    const kws = asArr(b.keywords).map(obj);
    out[String(w)] = {
      from: b.from ?? null, to: b.to ?? null, prev_from: b.prev_from ?? null, prev_to: b.prev_to ?? null,
      counts: { winning: asNum(obj(b.counts).winning) ?? 0, lost: asNum(obj(b.counts).lost) ?? 0, retention: asNum(obj(b.counts).retention) ?? 0, ai: asNum(obj(b.counts).ai) ?? 0 },
      clicks_at_stake: b.clicks_at_stake ?? null, tracked: kws.length,
      keywords: [...kws].sort((x, y) => (asNum(x.priority) ?? 3) - (asNum(y.priority) ?? 3) || Math.abs(asNum(y.delta) ?? 0) - Math.abs(asNum(x.delta) ?? 0)).slice(0, 250),
      computed_by: b.fallback ? "tracking fallback (rank_history averages, tolerance one position) — the keyword analyser's board was not reachable" : "keyword status board",
    };
  }
  return { as_of: new Date().toISOString(), ...out };
}

async function ranksSnap(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const mx = await q.one<{ d: string | null }>(`select to_char(max(date),'YYYY-MM-DD') d from rank_history where campaign_id = $1`, [campaignId]);
    const tracked = await q.one<{ n: number }>(`select count(*)::int n from tracked_keywords where campaign_id = $1`, [campaignId]);
    if (!mx?.d) return { as_of: new Date().toISOString(), date: null, tracked: tracked?.n ?? 0, note: "No positions are stored yet for the tracked keywords." };
    const rows = await q.q<{ keyword: string; cluster: string; priority: number; url: string; pos: number | null; prev: number | null; sources: string }>(
      `select t.keyword, t.cluster, t.priority, t.target_url url,
              (select avg(position)::float8 from rank_history h where h.campaign_id = t.campaign_id and h.keyword = t.keyword and h.date > $2::date - 3) pos,
              (select avg(position)::float8 from rank_history h where h.campaign_id = t.campaign_id and h.keyword = t.keyword and h.date <= $2::date - 7 and h.date > $2::date - 10) prev,
              coalesce((select string_agg(distinct source, ',') from rank_history h where h.campaign_id = t.campaign_id and h.keyword = t.keyword and h.date > $2::date - 3), '') sources
       from tracked_keywords t where t.campaign_id = $1`, [campaignId, mx.d]);
    const ranked = rows.filter((r) => r.pos != null);
    const b = (lo: number, hi: number) => ranked.filter((r) => (r.pos as number) >= lo && (r.pos as number) <= hi).length;
    return {
      as_of: new Date().toISOString(), date: mx.d, tracked: tracked?.n ?? rows.length, ranking: ranked.length, not_ranking: rows.length - ranked.length,
      buckets: { top3: b(0, 3.49), top10: b(3.5, 10.49), top20: b(10.5, 20.49), beyond: b(20.5, 1000) },
      avg_position: ranked.length ? r1(ranked.reduce((s, r) => s + (r.pos as number), 0) / ranked.length) : null,
      priority: rows.filter((r) => r.priority <= 2).map((r) => ({ keyword: r.keyword, cluster: r.cluster, url: r.url, priority: r.priority, pos: r.pos == null ? null : r1(r.pos), prev: r.prev == null ? null : r1(r.prev) })).slice(0, 400),
      sources: [...new Set(rows.flatMap((r) => r.sources.split(",").filter(Boolean)))], note: "Position = average of the last three days on record; “previous” = the three days ending a week earlier.",
    };
  });
}

const GENERIC_CTR = [0, 0.28, 0.155, 0.11, 0.08, 0.06, 0.047, 0.038, 0.031, 0.026, 0.022];
async function sovSnap(tenantId: string, c: Campaign) {
  const comp = await priorOutput(tenantId, c.id, "competitors");
  const past = await priorOutput(tenantId, c.id, "past");
  const d = await tx([tenantId], async (q) => ({
    rows: await q.q<{ domain: string; is_brand: boolean; cluster: string; pos: number; volume: number }>(
      `select domain, bool_or(is_brand) is_brand, cluster, round(position)::int pos, sum(coalesce(volume,0))::float8 volume from domain_keywords where campaign_id = $1 and position is not null and position <= 20 group by domain, cluster, round(position)`, [c.id]),
    fresh: await q.one<{ at: string | null; n: number }>(`select max(fetched_at) at, count(*)::int n from domain_keywords where campaign_id = $1`, [c.id]),
    last: await q.one<{ at: string }>(`select at from tracking_snapshots where campaign_id = $1 and kind = 'sov' order by at desc limit 1`, [c.id]),
  }));
  const fromAgent = obj(comp.sov);
  // No newer ranking rows than the last reading → carry the competitive-intelligence agent's figures, so one metric never shows two values.
  if (asArr(fromAgent.overall).length && (!d.last || !d.fresh?.at || +new Date(d.fresh.at) <= +new Date(d.last.at) || !d.rows.length))
    return { as_of: new Date().toISOString(), source: "competitive intelligence agent (no newer ranking rows since it ran)", basis: asStr(fromAgent.basis) || "estimated", universe_keywords: asNum(fromAgent.universe_keywords), overall: asArr(fromAgent.overall).slice(0, 30), by_cluster: asArr(fromAgent.by_cluster).slice(0, 60), rows_fetched_at: d.fresh?.at ?? null };
  if (!d.rows.length) return { as_of: new Date().toISOString(), source: "none", basis: "estimated", overall: [], by_cluster: [], note: "No competitor ranking rows are stored — share of voice cannot be computed." };
  const curve = new Map<number, number>();
  for (const r of asArr(past.ctr_curve).map(obj)) if (asNum(r.position) != null && asNum(r.ctr) != null) curve.set(Math.round(asNum(r.position) as number), asNum(r.ctr) as number);
  const own = curve.size >= 5;
  const ctr = (p: number) => (own ? curve.get(p) ?? 0 : p <= 10 ? GENERIC_CTR[p] ?? 0 : 0.01);
  const tot = new Map<string, number>(), byC = new Map<string, Map<string, number>>(), brand = new Set<string>();
  for (const r of d.rows) {
    const v = r.volume * ctr(Math.max(1, r.pos));
    tot.set(r.domain, (tot.get(r.domain) ?? 0) + v);
    if (r.is_brand) brand.add(r.domain);
    const m = byC.get(r.cluster) ?? new Map<string, number>();
    m.set(r.domain, (m.get(r.domain) ?? 0) + v);
    byC.set(r.cluster, m);
  }
  const all = [...tot.values()].reduce((s, v) => s + v, 0);
  const bd = [...brand][0] ?? brandDomain(c);
  return {
    as_of: new Date().toISOString(), source: "recomputed from stored ranking rows", basis: "estimated", ctr_curve: own ? "the brand's own Search Console curve" : "generic curve — assumed, the brand's own curve was not available",
    overall: [...tot.entries()].map(([domain, v]) => ({ domain, sov: all ? v / all : null, is_brand: brand.has(domain) })).sort((a, b) => (b.sov ?? 0) - (a.sov ?? 0)).slice(0, 30),
    by_cluster: [...byC.entries()].filter(([k]) => k).map(([cluster, m]) => {
      const t = [...m.values()].reduce((s, v) => s + v, 0);
      const shares = Object.fromEntries([...m.entries()].map(([dm, v]) => [dm, t ? v / t : null]));
      const leader = [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      return { cluster, leader, brand_sov: (shares[bd] as number | null) ?? 0, shares };
    }).slice(0, 60),
    rows_fetched_at: d.fresh?.at ?? null,
  };
}

async function backlinksSnap(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const rows = await q.q<{ domain: string; is_brand: boolean; ref_domains: number; dofollow: number; lost: number; new30: number; avg_dr: number | null; fetched: string | null }>(
      `select domain, bool_or(is_brand) is_brand, count(distinct ref_domain) filter (where not lost)::int ref_domains, count(distinct ref_domain) filter (where not lost and dofollow)::int dofollow,
              count(distinct ref_domain) filter (where lost)::int lost, count(distinct ref_domain) filter (where not lost and first_seen > current_date - 30)::int new30, avg(dr) filter (where not lost)::float8 avg_dr, max(fetched_at) fetched
       from backlinks where campaign_id = $1 group by domain`, [campaignId]);
    const b = rows.find((r) => r.is_brand);
    return {
      as_of: new Date().toISOString(), basis: "estimated", has_data: rows.length > 0,
      brand: b ? { domain: b.domain, ref_domains: b.ref_domains, dofollow_share: ratio(b.dofollow, b.ref_domains), new_30d: b.new30, lost: b.lost, avg_dr: b.avg_dr == null ? null : r1(b.avg_dr) } : null,
      competitors: rows.filter((r) => !r.is_brand).map((r) => ({ domain: r.domain, ref_domains: r.ref_domains, gap: b ? r.ref_domains - b.ref_domains : null })).sort((x, y) => y.ref_domains - x.ref_domains).slice(0, 12),
      fetched_at: rows.map((r) => r.fetched).filter(Boolean).sort().pop() ?? null, note: rows.length ? "Counts come from the stored link index rows (third-party crawl — an estimate of the real link graph)." : "No backlink rows are stored for this campaign.",
    };
  });
}

async function aiSnap(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const engines = await q.q<{ engine: string; prompts: number; runs: number; mentioned: number; cited: number; last: string | null }>(
      `select engine, count(distinct prompt)::int prompts, count(*)::int runs, count(*) filter (where mentioned)::int mentioned, count(*) filter (where cited)::int cited, max(at) last from ai_probes where campaign_id = $1 group by engine order by engine`, [campaignId]);
    const prompts = await q.q<{ engine: string; prompt: string; cluster: string; runs: number; cited: number; mentioned: number }>(
      `select engine, prompt, max(cluster) cluster, count(*)::int runs, count(*) filter (where cited)::int cited, count(*) filter (where mentioned)::int mentioned from ai_probes where campaign_id = $1 group by engine, prompt order by cited desc, engine limit 600`, [campaignId]);
    return {
      as_of: new Date().toISOString(), has_data: engines.length > 0,
      engines: engines.map((e) => ({ engine: e.engine, prompts: e.prompts, runs: e.runs, mention_rate: ratio(e.mentioned, e.runs), citation_rate: ratio(e.cited, e.runs), last_probe: e.last })),
      prompts: prompts.map((p) => ({ engine: p.engine, prompt: p.prompt, cluster: p.cluster, runs: p.runs, citation_rate: ratio(p.cited, p.runs), mention_rate: ratio(p.mentioned, p.runs) })),
      note: engines.length ? "AI answers vary between runs: every figure is a rate over the number of runs shown, never a yes/no." : "No AI probe rows are stored for this campaign.",
    };
  });
}

async function technicalSnap(tenantId: string, c: Campaign, live: boolean) {
  const tech = await priorOutput(tenantId, c.id, "technical");
  let health: { score?: number | null; changed?: unknown[] } | null = null, healthError: string | null = null;
  if (c.is_demo) healthError = "demo brand — the live re-check of robots.txt, the sitemap and the priority pages is not run against a synthetic site";
  else {
    const mod = await crawlMod();
    if (mod?.quickHealth) {
      try {
        health = await mod.quickHealth(tenantId, c.id);
      } catch (e) {
        healthError = `the live re-check failed: ${(e as Error).message}`;
      }
    } else healthError = "the site-check module is not available";
  }
  const d = await tx([tenantId], async (q) => ({
    agg: await q.one<{ pages: number; indexable: number; errors: number; crawled: string | null }>(
      `select count(*)::int pages, count(*) filter (where indexable)::int indexable, count(*) filter (where status >= 400)::int errors, max(crawled_at) crawled from crawl_pages where campaign_id = $1 and is_own`, [c.id]),
    blocked: await q.q<{ url: string; robots: string; status: number | null }>(`select url, robots, status from crawl_pages where campaign_id = $1 and is_own and (indexable = false or robots ~* 'noindex' or status >= 400) order by url limit 300`, [c.id]),
  }));
  const issues = asArr(tech.issues).map(obj);
  const sev = (s: string) => issues.filter((i) => asStr(i.severity) === s).length;
  return {
    as_of: new Date().toISOString(), live, score: asNum(health?.score) ?? asNum(tech.score), score_source: asNum(health?.score) != null ? "live re-check" : asNum(tech.score) != null ? "technical agent (last crawl)" : null,
    changed: asArr(health?.changed).slice(0, 50), recheck: health ? "ok" : healthError,
    pages: d.agg?.pages ?? 0, indexable: d.agg?.indexable ?? 0, errors: d.agg?.errors ?? 0, crawled_at: d.agg?.crawled ?? null, not_indexable: d.blocked.map((b) => b.url),
    priority_blocked: d.blocked.filter((b) => c.priority_pages.some((p) => p.replace(/\/+$/, "") === b.url.replace(/\/+$/, ""))).map((b) => ({ url: b.url, robots: b.robots, status: b.status })),
    open_issues: { critical: sev("critical"), high: sev("high"), medium: sev("medium"), low: sev("low"), total: issues.length },
    top_issues: issues.filter((i) => ["critical", "high"].includes(asStr(i.severity))).slice(0, 12).map((i) => ({ id: asStr(i.id, 30), check: asStr(i.check, 200), severity: asStr(i.severity), urls_affected: asNum(i.urls_affected), area: asStr(i.area, 60) })),
  };
}

export async function snapshot(tenantId: string, c: Campaign, kinds: SnapKind[]): Promise<Partial<Record<SnapKind, Record<string, unknown>>>> {
  const out: Partial<Record<SnapKind, Record<string, unknown>>> = {};
  for (const k of kinds) {
    try {
      const data: Record<string, unknown> =
        k === "funnel" ? await funnelSnap(tenantId) : k === "status_board" ? await boardSnap(tenantId, c.id) : k === "ranks" ? await ranksSnap(tenantId, c.id) : k === "sov" ? await sovSnap(tenantId, c)
        : k === "backlinks" ? await backlinksSnap(tenantId, c.id) : k === "ai" ? await aiSnap(tenantId, c.id) : await technicalSnap(tenantId, c, c.status === "live");
      await tx([tenantId], (q) => q.q(`insert into tracking_snapshots (tenant_id, campaign_id, kind, data) values ($1,$2,$3,$4::jsonb)`, [tenantId, c.id, k, JSON.stringify(data)]));
      out[k] = data;
    } catch (e) {
      console.error(`[tracking] ${k} snapshot for ${c.id}:`, (e as Error).message);
    }
  }
  // Keep the series readable: at most ~400 readings of each kind per campaign.
  await tx([tenantId], (q) => q.q(
    `delete from tracking_snapshots where campaign_id = $1 and id in (select id from (select id, row_number() over (partition by kind order by at desc) rn from tracking_snapshots where campaign_id = $1) x where rn > 400)`, [c.id])).catch(() => {});
  return out;
}

export async function latestSnaps(tenantId: string, campaignId: string, n = 2): Promise<Record<string, { at: string; data: Record<string, unknown> }[]>> {
  const rows = await tx([tenantId], (q) => q.q<{ kind: string; at: string; data: Record<string, unknown> }>(
    `select kind, at, data from (select kind, at, data, row_number() over (partition by kind order by at desc) rn from tracking_snapshots where campaign_id = $1) x where rn <= $2 order by kind, at desc`, [campaignId, n]));
  const out: Record<string, { at: string; data: Record<string, unknown> }[]> = {};
  for (const r of rows) (out[r.kind] ??= []).push({ at: r.at, data: r.data });
  return out;
}

// ───────────────────────── alerts ─────────────────────────

export type AlertRow = { id: string; kind: string; severity: "info" | "warning" | "critical"; title: string; detail: string | null; reason: string | null; action: string | null; link: string | null; created_at: string; resolved_at: string | null };
type NewAlert = { kind: string; severity: "info" | "warning" | "critical"; title: string; detail: string; reason: string; action: string; subject: string; link?: string };

/** One open alert per (campaign, kind, subject): a repeat of the same condition is not raised twice. */
async function raise(tenantId: string, campaignId: string, alerts: NewAlert[]): Promise<number> {
  if (!alerts.length) return 0;
  let n = 0;
  await tx([tenantId], async (q) => {
    for (const a of alerts.slice(0, 80)) {
      const r = await q.q(
        `insert into alerts (tenant_id, campaign_id, kind, severity, title, detail, reason, action, link, dedupe_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing returning id`,
        [tenantId, campaignId, a.kind, a.severity, a.title.slice(0, 300), a.detail.slice(0, 2000), a.reason.slice(0, 1500), a.action.slice(0, 1500), a.link ?? "/live", `${campaignId}:${a.kind}:${a.subject}`.slice(0, 400)]);
      n += r.length;
    }
  });
  return n;
}

const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

/** Compare the newest readings with the ones before and with the forecast band; write alerts with a reason and an action. */
export async function evaluateAlerts(tenantId: string, c: Campaign): Promise<number> {
  const [snaps, forecast, updates, priority] = await Promise.all([
    latestSnaps(tenantId, c.id, 2), priorOutput(tenantId, c.id, "forecast"),
    tx([tenantId], (q) => q.q<{ id: number; engine: string; date: string | null; title: string; url: string; kind: string; official: boolean }>(
      `select id, engine, to_char(date,'YYYY-MM-DD') date, title, url, kind, official from algo_updates where coalesce(date, fetched_at::date) > current_date - 14 order by coalesce(date, fetched_at::date) desc limit 20`)).catch(() => []),
    tx([tenantId], (q) => q.q<{ cluster: string }>(`select distinct cluster from tracked_keywords where campaign_id = $1 and priority <= 2 and cluster <> ''`, [c.id])).catch(() => []),
  ]);
  const out: NewAlert[] = [];
  const recentUpdate = updates.find((u) => u.kind === "core" || u.kind === "spam") ?? null;
  const updateNote = recentUpdate ? `It follows “${recentUpdate.title}” (${recentUpdate.engine}, ${recentUpdate.date ?? "date not published"}) — a likely cause, not a proven one.` : "No search-engine update is on record in the last 14 days, so a change on the page, on the site or by a competitor is the more likely cause.";

  // 1. Ranking drops on priority keywords
  for (const k of asArr(snaps.ranks?.[0]?.data.priority).map(obj)) {
    const pos = asNum(k.pos), prev = asNum(k.prev);
    if (prev == null) continue;
    const gone = pos == null, drop = pos != null ? pos - prev : null;
    if (!gone && !((drop as number) >= 3 || (prev <= 10 && (pos as number) > 10))) continue;
    out.push({ kind: "rank_drop", severity: gone || (prev <= 3 && (pos as number) > 10) ? "critical" : "warning", subject: asStr(k.keyword, 200),
      title: gone ? `“${asStr(k.keyword)}” is no longer ranking (was ${prev})` : `“${asStr(k.keyword)}” fell from position ${prev} to ${pos}`,
      detail: `Priority ${asNum(k.priority) ?? "?"} keyword in the “${asStr(k.cluster) || "unclustered"}” cluster${asStr(k.url) ? `; target page ${asStr(k.url)}` : ""}. Positions are three-day averages a week apart.`,
      reason: updateNote, action: `${asStr(k.url) ? `Open ${asStr(k.url)}: confirm it returns 200, is indexable and still carries the keyword in the title and H1. ` : ""}Search the keyword and note who now holds the position and what their page offers that ours does not; then re-run the Keyword analyser for the reason and the fix.`, link: "/keywords" });
  }

  // 2. Traffic against the forecast band (last 7 published days vs the month's band, pro rata)
  const fu = snaps.funnel?.[0]?.data;
  const daily = asArr(fu?.daily).map(obj);
  const month = asStr(fu?.gsc_to).slice(0, 7);
  for (const [series, key, label] of [["clicks", "clicks", "organic clicks"], ["sessions", "sessions", "organic sessions"]] as const) {
    const band = asArr(obj(forecast.series)[series]).map(obj).find((r) => asStr(r.month) === month);
    const last7 = daily.filter((d) => asNum(d[key]) != null).slice(-7);
    if (!band || last7.length < 7 || asNum(band.low) == null || asNum(band.high) == null) continue;
    const actual = last7.reduce((s, d) => s + (asNum(d[key]) as number), 0);
    const lo = ((asNum(band.low) as number) / daysIn(month)) * 7, hi = ((asNum(band.high) as number) / daysIn(month)) * 7;
    if (actual >= lo && actual <= hi) continue;
    const below = actual < lo;
    out.push({ kind: "traffic_anomaly", severity: below ? (actual < lo * 0.8 ? "critical" : "warning") : "info", subject: `${series}:${asStr(last7[6].date)}`,
      title: `${below ? "Below" : "Above"} the forecast range: ${Math.round(actual).toLocaleString("en-IN")} ${label} in the last 7 published days`,
      detail: `The forecast range for ${month}, pro rata for 7 days, is ${Math.round(lo).toLocaleString("en-IN")}–${Math.round(hi).toLocaleString("en-IN")}. Days ${asStr(last7[0].date)} to ${asStr(last7[6].date)}.`,
      reason: below ? `${updateNote} Also check that tracking did not break: a drop in GA4 sessions without a drop in Search Console clicks points at the tag, not at rankings.` : "Traffic is running ahead of the forecast range — seasonality, a ranking gain or a news event. If it holds for a month the forecast should be refitted.",
      action: below ? "On the keyword status board (30 days) sort by clicks lost to see which keywords and pages carry the fall; check the alert feed for index or robots changes on those pages; fix the cause before publishing new content." : "Note which pages gained in Search Console and re-run the Forecast agent at month end so the range reflects the new level." });
  }

  // 3. Pages dropping out of the index + 4. robots.txt / noindex changes
  const tNow = snaps.technical?.[0]?.data, tPrev = snaps.technical?.[1]?.data;
  if (tNow && tPrev) {
    const before = new Set(strList(tPrev.not_indexable, 400, 500));
    for (const url of strList(tNow.not_indexable, 400, 500).filter((u) => !before.has(u)).slice(0, 15))
      out.push({ kind: "deindexed", severity: c.priority_pages.some((p) => p.replace(/\/+$/, "") === url.replace(/\/+$/, "")) ? "critical" : "warning", subject: url, title: `Page can no longer be indexed: ${url}`,
        detail: "On the latest site check this URL is non-indexable (noindex, blocked, or an error status); on the check before it was indexable.", reason: "A template, plugin or deployment changed the page's robots directive or status since the previous check.",
        action: `Fetch ${url} and read the <meta name="robots"> tag, the X-Robots-Tag header and the HTTP status. Remove the noindex / restore the page, then request indexing in Search Console.` });
  }
  for (const b of asArr(tNow?.priority_blocked).map(obj).slice(0, 10))
    out.push({ kind: "deindexed", severity: "critical", subject: `priority:${asStr(b.url)}`, title: `Priority page is not indexable: ${asStr(b.url)}`, detail: `robots: “${asStr(b.robots) || "—"}”, status ${asNum(b.status) ?? "unknown"}. This is one of the priority pages named in the brief.`,
      reason: "The page carries a noindex directive, is blocked, or returns an error.", action: `Remove the noindex directive (or fix the status) on ${asStr(b.url)} and request indexing in Search Console.` });
  for (const ch of asArr(tNow?.changed).slice(0, 15)) {
    // The site-check module reports {kind, url, was, now, severity, note}; older / other shapes ({what, from, to}) are read too.
    const x = typeof ch === "string" ? { kind: ch } : obj(ch);
    const what = (asStr(x.kind ?? x.what ?? x.check ?? x.title, 200) || "site check changed").replace(/_/g, " "), url = asStr(x.url ?? x.page, 400);
    const was = asStr(x.was ?? x.from, 400), now = asStr(x.now ?? x.to, 400);
    const robots = /robots|noindex|disallow/i.test(`${what} ${was} ${now}`);
    const sev = asStr(x.severity);
    out.push({ kind: robots ? "robots_change" : "site_change", severity: robots || sev === "critical" || sev === "high" ? "critical" : sev === "low" ? "info" : "warning", subject: `${what}:${url}:${now.slice(0, 80)}`, title: `${what.charAt(0).toUpperCase()}${what.slice(1)}${url ? ` — ${url}` : ""}`,
      detail: [was && `Before: ${was}`, now && `Now: ${now}`, asStr(x.note ?? x.detail, 400)].filter(Boolean).join(" · ") || "Detected by the scheduled check of robots.txt, the sitemap and the priority pages.",
      reason: robots ? "robots.txt or a robots directive changed since the previous check — usually a deployment or a CMS setting." : "The site changed since the previous check.",
      action: robots ? "Compare robots.txt and the page's robots meta tag with the previous version. If the block is not intended, revert it today: blocked pages fall out of the index within days." : "Confirm the change was intended; if not, revert it." });
  }

  // 5. Lost AI citation
  const aNow = snaps.ai?.[0]?.data, aPrev = snaps.ai?.[1]?.data;
  if (aNow && aPrev) {
    const cur = new Map(asArr(aNow.prompts).map(obj).map((p) => [`${asStr(p.engine)}|${asStr(p.prompt)}`, p]));
    for (const p of asArr(aPrev.prompts).map(obj)) {
      const n = cur.get(`${asStr(p.engine)}|${asStr(p.prompt)}`);
      if (!n || !(asNum(p.citation_rate) as number > 0) || (asNum(n.citation_rate) ?? 0) > 0 || (asNum(n.runs) ?? 0) <= (asNum(p.runs) ?? 0)) continue;
      out.push({ kind: "ai_citation_lost", severity: "warning", subject: `${asStr(p.engine)}:${asStr(p.prompt, 200)}`, title: `${asStr(p.engine)} no longer cites the brand for “${asStr(p.prompt, 140)}”`,
        detail: `Citation rate was ${(((asNum(p.citation_rate) as number) ?? 0) * 100).toFixed(0)}% over ${asNum(p.runs)} run(s); it is now 0% over ${asNum(n.runs)} run(s). AI answers vary — treat one reading as a signal, not a verdict.`,
        reason: "The engine now draws on other sources for this answer, or the cited page changed, moved or lost freshness.", action: "Check the page that was cited still exists, is indexable and states the answer plainly near the top; see which sources the engine cites now (AI visibility report) and add the missing facts or get mentioned on those sources.", link: "/live" });
      if (out.length > 60) break;
    }
  }

  // 6. A competitor overtaking on a priority cluster
  const sNow = snaps.sov?.[0]?.data, sPrev = snaps.sov?.[1]?.data;
  if (sNow && sPrev) {
    const pri = new Set(priority.map((p) => p.cluster));
    const before = new Map(asArr(sPrev.by_cluster).map(obj).map((x) => [asStr(x.cluster), x]));
    const bd = brandDomain(c);
    for (const x of asArr(sNow.by_cluster).map(obj)) {
      const cl = asStr(x.cluster), p = before.get(cl);
      if (!p || (pri.size && !pri.has(cl))) continue;
      const lead = asStr(x.leader), was = asStr(p.leader);
      if (!lead || lead === was || lead === bd || was !== bd) continue;
      out.push({ kind: "competitor_overtake", severity: "warning", subject: `${cl}:${lead}`, title: `${lead} has overtaken the brand in “${cl}”`, detail: `The brand led this cluster's share of voice at the previous weekly reading; ${lead} leads it now. Share of voice is an estimate built on third-party volumes.`,
        reason: `${lead} gained positions on this cluster's keywords, or the brand lost them. ${updateNote}`, action: `Open the keyword status board filtered to “${cl}” to see which keywords moved, compare ${lead}'s ranking pages with ours, and bring forward this cluster's content and link items in the work plan.`, link: "/keywords" });
    }
  }

  // 7. A new algorithm update on record
  for (const u of updates.filter((u) => u.kind === "core" || u.kind === "spam" || u.official).slice(0, 5))
    out.push({ kind: "algo_update", severity: u.kind === "core" ? "warning" : "info", subject: String(u.id), title: `${u.engine}: ${u.title}`, detail: `${u.kind || "update"}${u.date ? `, ${u.date}` : ""}${u.official ? " — from the search engine's own channel" : " — reported, not confirmed by the search engine"}.`,
      reason: "Recorded by the daily check of the search engines' official sources.", action: "Hold large template or URL changes while the update rolls out. Watch the keyword status board for two weeks; if priority keywords move, re-run the Algorithm intelligence and Keyword analyser agents.", link: u.url || "/live" });

  return raise(tenantId, c.id, out);
}

export const openAlerts = (tenantId: string, campaignId: string, limit = 60) =>
  tx([tenantId], (q) => q.q<AlertRow>(`select id, kind, severity, title, detail, reason, action, link, created_at, resolved_at from alerts where campaign_id = $1 order by (resolved_at is null) desc, created_at desc limit $2`, [campaignId, limit]));
// The true count of open alerts: openAlerts() above is capped for display, so a campaign with more open
// alerts than that cap must not show the capped list's length as if it were the total (honesty rule 3).
export const openAlertCount = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.one<{ total: number; critical: number }>(`select count(*)::int total, count(*) filter (where severity = 'critical')::int critical from alerts where campaign_id = $1 and resolved_at is null`, [campaignId]));
export const resolveAlert = (tenantId: string, campaignId: string, id: string) =>
  tx([tenantId], (q) => q.one<{ id: string }>(`update alerts set resolved_at = now() where id = $1 and campaign_id = $2 and resolved_at is null returning id`, [id, campaignId]));

// ───────────────────────── scheduler entry point ─────────────────────────

const g = globalThis as unknown as { __scmTrack?: { at: string; tenant: string; kind: string; msg: string }[] };
const tickLog = (g.__scmTrack ??= []);
const note = (tenant: string, kind: string, msg: string) => {
  tickLog.unshift({ at: new Date().toISOString(), tenant, kind, msg });
  tickLog.length = Math.min(tickLog.length, 200);
};
export const trackingLog = (tenantId: string) => tickLog.filter((l) => l.tenant === tenantId).slice(0, 40);

const MIN_GAP_MIN: Record<TickKind, number> = { hourly: 45, report: 100, daily: 20 * 60, weekly: 6 * 24 * 60 };
const MARK: Record<TickKind, SnapKind> = { hourly: "funnel", report: "status_board", daily: "ranks", weekly: "sov" };

export async function tick(tenantId: string, kind: TickKind): Promise<void> {
  const campaigns = await tx([tenantId], (q) => q.q<Campaign>(
    `select ${CAMPAIGN_COLS} from campaigns c where tenant_id = $1 and status in ('built','live') and exists (select 1 from agent_runs r where r.campaign_id = c.id and r.agent = 'architect' and r.status = 'done')`, [tenantId]));
  if (!campaigns.length) return;
  let pulled = false;
  for (const c of campaigns) {
    try {
      // Due? A restart or an overlapping call must not repeat work that has just been done.
      const last = await tx([tenantId], (q) => q.one<{ mins: number }>(`select (extract(epoch from now() - max(at)) / 60)::float8 mins from tracking_snapshots where campaign_id = $1 and kind = $2`, [c.id, MARK[kind]]));
      if (last?.mins != null && last.mins < MIN_GAP_MIN[kind]) continue;
      const live = c.status === "live";
      if (kind === "hourly") {
        if (!c.is_demo && !pulled) {
          pulled = true;
          const m = await connectMod();
          try {
            await m?.pullFirstParty?.(tenantId);
          } catch (e) {
            note(tenantId, kind, `GA4 / Search Console pull failed (${(e as Error).message}) — the funnel is built from the rows already stored`);
          }
        }
        await snapshot(tenantId, c, ["funnel"]);
      } else if (kind === "report") {
        await snapshot(tenantId, c, ["funnel", "status_board"]);
        const n = await evaluateAlerts(tenantId, c);
        note(tenantId, kind, `${c.name}: dashboard snapshot written${n ? `, ${n} new alert(s)` : ""}`);
      } else if (kind === "daily") {
        // refreshRanks reads Search Console always and DataForSEO only when the campaign is live (it checks the status itself).
        const m = await keywordsMod();
        try {
          await m?.refreshRanks?.(tenantId, c.id);
        } catch (e) {
          note(tenantId, kind, `${c.name}: position refresh failed (${(e as Error).message}) — the last stored positions are kept`);
        }
        await snapshot(tenantId, c, ["ranks", "status_board", "technical"]);
        const n = await evaluateAlerts(tenantId, c);
        note(tenantId, kind, `${c.name}: positions and critical pages checked${n ? `, ${n} new alert(s)` : ""}`);
      } else {
        note(tenantId, kind, `${c.name}: weekly readings are recomputed from the stored rows${live ? " (live: the daily DataForSEO position check is the scheduled paid refresh; share of voice, backlinks and AI probes are re-pulled when their agents are re-run)" : " (not live: paid refreshes are off)"}`);
        await snapshot(tenantId, c, ["sov", "backlinks", "ai", "technical"]);
        const n = await evaluateAlerts(tenantId, c);
        note(tenantId, kind, `${c.name}: weekly readings written${n ? `, ${n} new alert(s)` : ""}`);
      }
    } catch (e) {
      console.error(`[tracking] ${kind} for campaign ${c.id}:`, (e as Error).message);
      note(tenantId, kind, `${c.name}: ${(e as Error).message}`);
    }
  }
}

/** "Go live" / "Pause": live = scheduled PAID refreshes are allowed for this campaign. */
export async function setLive(tenantId: string, campaignId: string, live: boolean): Promise<{ status: string } | null> {
  return tx([tenantId], (q) => q.one<{ status: string }>(
    `update campaigns set status = $2, updated_at = now() where id = $1 and status in ('built','live') returning status`, [campaignId, live ? "live" : "built"]));
}
