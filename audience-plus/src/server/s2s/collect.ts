import "server-only";
import { tx } from "@/server/db";
import { MarketUnavailable, LOCATION_CODES, ahrefsGet, ahrefsKey, dfsCredentials, dfsPost, isPlaceholderDomain } from "@/server/connectors/market";
import { effectiveConfig, patchStoredConfig } from "./config";
import { addWeeks, mondayOf, rankScore, todayIn } from "./visibility";
import type { CollectPlan, EffectiveConfig } from "./types";

/**
 * Market-visibility collector. Network calls happen OUTSIDE any transaction:
 *   read config (tx) → plan → [dry run: return the plan + cost estimate] → insert run row (tx)
 *   → DataForSEO / Ahrefs calls (no tx) → upsert rows + close run with the billed cost (tx).
 *
 *  - Google Trends explore (keywords_data/google_trends/explore/live): weekly interest for India (location 2356)
 *    plus interest by subregion (google_trends_map), 5 keywords per call. One call returns up to 5 years, so every
 *    run re-pulls 52 weeks (a first run backfills a year; later runs keep one consistent normalisation).
 *    With regionalTrends on, one call per state × keyword group (state location codes resolved once via
 *    keywords_data/google_trends/locations and cached in the config).
 *  - SERP (serp/google/organic/live/advanced): the brand's national position per keyword this week, capped at
 *    maxSerpKeywords.
 *  - Ahrefs site-explorer/organic-keywords: alternative national position source (positionSource 'ahrefs', or
 *    'auto' without DataForSEO).
 * No credentials → nothing is called; the index keeps running on first-party organic demand.
 */

export const UNIT_COST = { trends: 0.009, serp: 0.002, ahrefsUnitsPerCall: 1000 };
const BACKFILL_WEEKS = 52;
const TIMEOUT = 30_000;

export type CollectDeps = {
  /** Override credential discovery (tests / no-keys fallback). */
  credentials?: () => Promise<{ dfs: boolean; ahrefs: boolean }>;
};

type Ctx = { cfg: EffectiveConfig; domain: string | null; hasTrends: boolean; dfs: boolean; ahrefs: boolean; today: string };
type Row = { source: string; topic: string; keyword: string; region: string; week: string; position: number | null; visibility: number | null; interest: number | null; search_volume: number | null };

async function context(tenantId: string, deps: CollectDeps): Promise<Ctx> {
  const { cfg, hasTrends } = await tx([tenantId], async (q) => {
    const cfg = await effectiveConfig(q, tenantId);
    const h = await q.one<{ n: number }>(`select count(*)::int n from search_visibility where tenant_id = $1 and source = 'dataforseo_trends'`, [tenantId]);
    return { cfg, hasTrends: (h?.n ?? 0) > 0 };
  });
  const creds = deps.credentials
    ? await deps.credentials()
    : { dfs: !!(await dfsCredentials(tenantId).catch(() => null)), ahrefs: !!(await ahrefsKey(tenantId).catch(() => null)) };
  const domain = (cfg.domain || cfg.tenantDomain || "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").toLowerCase() || null;
  return { cfg, domain, hasTrends, ...creds, today: todayIn(cfg.timezone) };
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

function headKeywords(cfg: EffectiveConfig) {
  return Object.entries(cfg.topics).map(([topic, kws]) => ({ topic, keyword: (kws[0] ?? topic).toLowerCase() }));
}
function allKeywords(cfg: EffectiveConfig) {
  const seen = new Set<string>();
  const out: { topic: string; keyword: string }[] = [];
  // Round-robin across topics so a cap keeps every topic represented.
  const lists = Object.entries(cfg.topics).map(([t, kws]) => kws.map((k) => ({ topic: t, keyword: k.toLowerCase() })));
  for (let i = 0; lists.some((l) => l[i]); i++) for (const l of lists) if (l[i] && !seen.has(l[i].keyword)) { seen.add(l[i].keyword); out.push(l[i]); }
  return out;
}

function makePlan(c: Ctx): CollectPlan {
  const calls: CollectPlan["calls"] = [];
  const missing: string[] = [];
  const sources: string[] = [];
  const groups = chunk(headKeywords(c.cfg), 5);
  const placeholder = isPlaceholderDomain(c.domain);
  if (c.dfs) {
    const national = groups.length;
    const regional = c.cfg.regionalTrends ? Math.max(0, Math.min(c.cfg.regions.length * groups.length, c.cfg.maxTrendsCalls - national)) : 0;
    calls.push({ provider: "dataforseo", endpoint: "keywords_data/google_trends/explore/live", purpose: `India weekly interest + interest by state (${BACKFILL_WEEKS} weeks${c.hasTrends ? "" : ", first-run backfill"})`, count: national, unitCostUsd: UNIT_COST.trends, costUsd: national * UNIT_COST.trends });
    if (regional) calls.push({ provider: "dataforseo", endpoint: "keywords_data/google_trends/explore/live", purpose: `Weekly interest per state (${Math.min(c.cfg.regions.length, Math.ceil(regional / Math.max(1, groups.length)))} states)`, count: regional, unitCostUsd: UNIT_COST.trends, costUsd: regional * UNIT_COST.trends });
    if (c.cfg.regionalTrends && c.cfg.regions.length * groups.length > regional) missing.push(`Trends call cap (${c.cfg.maxTrendsCalls}) reached — some states use the national series scaled by their share of interest.`);
    sources.push("dataforseo_trends");
  } else missing.push("No DataForSEO credentials — Google Trends interest and SERP positions are skipped. Add them in Settings → Credentials → DataForSEO.");

  const wantDfsRank = c.dfs && (c.cfg.positionSource === "auto" || c.cfg.positionSource === "dataforseo");
  const wantAhrefs = c.ahrefs && (c.cfg.positionSource === "ahrefs" || (c.cfg.positionSource === "auto" && !c.dfs));
  if (c.cfg.positionSource !== "none" && placeholder) missing.push(`Rank lookups skipped: the brand domain (${c.domain ?? "not set"}) is a placeholder. Set the real domain in the S2S settings or Settings → Brand.`);
  else if (wantDfsRank && c.cfg.maxSerpKeywords > 0) {
    const n = Math.min(c.cfg.maxSerpKeywords, allKeywords(c.cfg).length);
    calls.push({ provider: "dataforseo", endpoint: "serp/google/organic/live/advanced", purpose: `This week's national Google position for ${n} keyword${n === 1 ? "" : "s"} (cap ${c.cfg.maxSerpKeywords})`, count: n, unitCostUsd: UNIT_COST.serp, costUsd: n * UNIT_COST.serp });
    sources.push("dataforseo_serp");
  } else if (wantAhrefs) {
    calls.push({ provider: "ahrefs", endpoint: "site-explorer/organic-keywords", purpose: "National positions for tracked keywords (Ahrefs units, not dollars)", count: 1, unitCostUsd: 0, costUsd: 0 });
    sources.push("ahrefs");
  } else if (c.cfg.positionSource !== "none" && !c.dfs && !c.ahrefs) missing.push("No rank source: connect DataForSEO or Ahrefs to weight demand by the brand's position.");

  const estCostUsd = Math.round(calls.reduce((s, x) => s + x.costUsd, 0) * 10000) / 10000;
  return {
    calls,
    estCostUsd,
    ahrefsUnits: calls.some((x) => x.provider === "ahrefs") ? UNIT_COST.ahrefsUnitsPerCall : 0,
    missing,
    sources,
    backfillWeeks: c.hasTrends ? 0 : BACKFILL_WEEKS,
    keywords: allKeywords(c.cfg).length,
    regions: c.cfg.regions.length,
  };
}

export async function planCollection(tenantId: string, deps: CollectDeps = {}) {
  return makePlan(await context(tenantId, deps));
}

// ── DataForSEO helpers ─────────────────────────────────────────────
type TrendsItem = { type?: string; keywords?: string[]; data?: { date_from?: string; date_to?: string; timestamp?: number; missing_data?: boolean; values?: (number | null)[]; geo_id?: string; geo_name?: string }[] };

async function trendsExplore(tenantId: string, keywords: string[], locationCode: number, from: string, to: string, withMap: boolean) {
  const r = await dfsPost<{ items?: TrendsItem[] | null }>(tenantId, "keywords_data/google_trends/explore/live", [
    { keywords, location_code: locationCode, date_from: from, date_to: to, type: "web", item_types: withMap ? ["google_trends_graph", "google_trends_map"] : ["google_trends_graph"] },
  ]);
  const items = r.result[0]?.items ?? [];
  const graph = items.find((i) => i.type === "google_trends_graph");
  const map = items.find((i) => i.type === "google_trends_map");
  const series: { keyword: string; week: string; interest: number }[] = [];
  for (const d of graph?.data ?? []) {
    if (d.missing_data || !d.date_from) continue;
    // Google Trends weeks start on Sunday; the Monday after is our week key.
    const week = mondayOf(new Date(new Date(`${d.date_from}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10));
    (d.values ?? []).forEach((v, i) => { if (v != null && keywords[i]) series.push({ keyword: keywords[i], week, interest: v }); });
  }
  const regions: { region: string; keyword: string; interest: number }[] = [];
  for (const d of map?.data ?? []) {
    if (!d.geo_name) continue;
    (d.values ?? []).forEach((v, i) => { if (v != null && keywords[i]) regions.push({ region: d.geo_name!, keyword: keywords[i], interest: v }); });
  }
  return { series, regions, cost: r.cost };
}

async function dfsGet<T>(tenantId: string, endpoint: string): Promise<T[]> {
  const c = await dfsCredentials(tenantId);
  if (!c) throw new MarketUnavailable("dataforseo", "No DataForSEO credentials configured", "Add them in Settings → Credentials → DataForSEO.");
  const res = await fetch(`https://api.dataforseo.com/v3/${endpoint}`, {
    headers: { authorization: "Basic " + Buffer.from(`${c.login}:${c.password}`).toString("base64") },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const j = (await res.json().catch(() => ({}))) as { status_code?: number; status_message?: string; tasks?: { result?: T[] | null }[] };
  if (!res.ok || (j.status_code && j.status_code !== 20000)) throw new Error(`DataForSEO ${endpoint}: ${j.status_message ?? res.status}`);
  return j.tasks?.[0]?.result ?? [];
}

/** State → Google Trends location code (India), cached in the config after the first lookup. */
async function stateCodes(tenantId: string, cfg: EffectiveConfig) {
  const known = { ...(cfg.locationCodes ?? {}) };
  const missing = cfg.regions.filter((r) => !known[r]);
  if (!missing.length) return { codes: known, fetched: false };
  let list = await dfsGet<{ location_code: number; location_name: string; country_iso_code?: string; location_type?: string }>(tenantId, "keywords_data/google_trends/locations/in").catch(() => []);
  if (!list.length) list = (await dfsGet<{ location_code: number; location_name: string; country_iso_code?: string }>(tenantId, "keywords_data/google_trends/locations")).filter((l) => l.country_iso_code === "IN");
  const byName = new Map(list.map((l) => [l.location_name.split(",")[0].trim().toLowerCase(), l.location_code]));
  for (const r of missing) {
    const code = byName.get(r.toLowerCase()) ?? byName.get(r.toLowerCase().replace(/^nct of /, ""));
    if (code) known[r] = code;
  }
  return { codes: known, fetched: true };
}

type SerpItem = { type?: string; rank_group?: number; rank_absolute?: number; domain?: string; url?: string };
async function serpPosition(tenantId: string, keyword: string, domain: string) {
  const r = await dfsPost<{ items?: SerpItem[] | null }>(tenantId, "serp/google/organic/live/advanced", [{ keyword, location_code: LOCATION_CODES.IN, language_code: "en", depth: 100 }]);
  const items = r.result[0]?.items ?? [];
  const hit = items.find((i) => i.type === "organic" && !!i.domain && (i.domain.replace(/^www\./, "") === domain || i.domain.endsWith(`.${domain}`)));
  return { position: hit?.rank_group ?? null, cost: r.cost };
}

// ── collection ─────────────────────────────────────────────
export type CollectResult = { runId: string | null; status: "ok" | "partial" | "failed" | "skipped"; plan: CollectPlan; rows: number; costUsd: number; errors: string[]; dryRun: boolean };

export async function collect(tenantId: string, opts: { dryRun?: boolean; kind?: "manual" | "scheduled"; deps?: CollectDeps } = {}): Promise<CollectResult> {
  const ctx = await context(tenantId, opts.deps ?? {});
  const plan = makePlan(ctx);
  if (opts.dryRun) return { runId: null, status: plan.calls.length ? "ok" : "skipped", plan, rows: 0, costUsd: 0, errors: [], dryRun: true };
  if (!plan.calls.length) {
    const run = await tx([tenantId], (q) =>
      q.one<{ id: string }>(`insert into s2s_runs (tenant_id, kind, status, finished_at, notes) values ($1, 'collect', 'skipped', now(), $2) returning id`, [tenantId, JSON.stringify({ missing: plan.missing, trigger: opts.kind ?? "manual" })]),
    );
    return { runId: run!.id, status: "skipped", plan, rows: 0, costUsd: 0, errors: [], dryRun: false };
  }
  const run = (await tx([tenantId], (q) =>
    q.one<{ id: string }>(`insert into s2s_runs (tenant_id, kind, notes) values ($1, 'collect', $2) returning id`, [tenantId, JSON.stringify({ plan, trigger: opts.kind ?? "manual" })]),
  ))!;

  const rows: Row[] = [];
  const errors: string[] = [];
  let cost = 0;
  let calls = 0;
  const cfg = ctx.cfg;
  const week = mondayOf(ctx.today);
  const from = addWeeks(week, -BACKFILL_WEEKS);
  const note = (e: unknown, what: string) => errors.push(`${what}: ${e instanceof MarketUnavailable ? `${e.message}. ${e.hint}` : (e as Error).message}`);

  // 1 ── Google Trends
  if (plan.sources.includes("dataforseo_trends")) {
    const groups = chunk(headKeywords(cfg), 5);
    const topicOf = new Map(headKeywords(cfg).map((h) => [h.keyword, h.topic]));
    const stateShare = new Map<string, number>(); // `${keyword}|${region}` → map interest
    const nationalByKw = new Map<string, { week: string; interest: number }[]>();
    for (const g of groups) {
      try {
        const kws = g.map((x) => x.keyword);
        const r = await trendsExplore(tenantId, kws, LOCATION_CODES.IN, from, ctx.today, true);
        calls++;
        cost += r.cost;
        for (const s of r.series) {
          rows.push({ source: "dataforseo_trends", topic: topicOf.get(s.keyword)!, keyword: s.keyword, region: "IN", week: s.week, position: null, visibility: s.interest, interest: s.interest, search_volume: null });
          nationalByKw.set(s.keyword, [...(nationalByKw.get(s.keyword) ?? []), { week: s.week, interest: s.interest }]);
        }
        for (const m of r.regions) stateShare.set(`${m.keyword}|${m.region.toLowerCase()}`, m.interest);
      } catch (e) {
        note(e, "Google Trends (India)");
      }
    }
    // Per-state weekly series, within the call cap; the rest fall back to national × state share.
    const regionalBudget = plan.calls.filter((c) => c.endpoint.includes("google_trends") && c.purpose.startsWith("Weekly interest per state")).reduce((s, c) => s + c.count, 0);
    let codes: Record<string, number> = cfg.locationCodes ?? {};
    if (regionalBudget) {
      try {
        const sc = await stateCodes(tenantId, cfg);
        codes = sc.codes;
        if (sc.fetched) await tx([tenantId], (q) => patchStoredConfig(q, tenantId, { locationCodes: codes }));
      } catch (e) {
        note(e, "Trends state location codes");
      }
    }
    let used = 0;
    for (const region of cfg.regions) {
      for (const g of groups) {
        const kws = g.map((x) => x.keyword);
        if (used < regionalBudget && codes[region]) {
          used++;
          try {
            const r = await trendsExplore(tenantId, kws, codes[region], from, ctx.today, false);
            calls++;
            cost += r.cost;
            for (const s of r.series) rows.push({ source: "dataforseo_trends", topic: topicOf.get(s.keyword)!, keyword: s.keyword, region, week: s.week, position: null, visibility: s.interest, interest: s.interest, search_volume: null });
            continue;
          } catch (e) {
            note(e, `Google Trends (${region})`);
          }
        }
        // Fallback: national weekly series scaled by the state's share of interest (no state-specific timing).
        for (const kw of kws) {
          const share = stateShare.get(`${kw}|${region.toLowerCase()}`);
          if (share == null) continue;
          for (const s of nationalByKw.get(kw) ?? []) {
            const v = Math.round(s.interest * share) / 100;
            rows.push({ source: "dataforseo_trends", topic: topicOf.get(kw)!, keyword: kw, region, week: s.week, position: null, visibility: v, interest: v, search_volume: null });
          }
        }
      }
    }
  }

  // 2 ── rank: DataForSEO SERP (cost-capped) or Ahrefs
  if (plan.sources.includes("dataforseo_serp") && ctx.domain) {
    for (const k of allKeywords(cfg).slice(0, cfg.maxSerpKeywords)) {
      try {
        const r = await serpPosition(tenantId, k.keyword, ctx.domain);
        calls++;
        cost += r.cost;
        rows.push({ source: "dataforseo_serp", topic: k.topic, keyword: k.keyword, region: "IN", week, position: r.position, visibility: rankScore(r.position), interest: null, search_volume: null });
      } catch (e) {
        note(e, `SERP "${k.keyword}"`);
        if (e instanceof MarketUnavailable) break;
      }
    }
  }
  if (plan.sources.includes("ahrefs") && ctx.domain) {
    try {
      const { data } = await ahrefsGet<{ keywords?: { keyword: string; best_position?: number | null; volume?: number | null }[] }>(tenantId, "site-explorer/organic-keywords", {
        target: ctx.domain,
        country: "in",
        // Ahrefs' calendar is UTC: the India date runs ahead of it until 05:30 IST (the nightly pull runs at ~02:30)
        // and Ahrefs refuses that future day with "bad 'date'".
        date: new Date().toISOString().slice(0, 10),
        select: "keyword,best_position,volume",
        limit: "1000",
        order_by: "volume:desc",
      });
      calls++;
      const byKw = new Map((data.keywords ?? []).map((k) => [k.keyword.toLowerCase(), k]));
      for (const k of allKeywords(cfg)) {
        const hit = byKw.get(k.keyword);
        rows.push({ source: "ahrefs", topic: k.topic, keyword: k.keyword, region: "IN", week, position: hit?.best_position ?? null, visibility: rankScore(hit?.best_position ?? null), interest: null, search_volume: hit?.volume ?? null });
      }
    } catch (e) {
      note(e, "Ahrefs organic keywords");
    }
  }

  // 3 ── write
  const dedup = new Map(rows.filter((r) => r.topic).map((r) => [`${r.source}|${r.keyword}|${r.region}|${r.week}`, r]));
  const final = [...dedup.values()];
  const status: CollectResult["status"] = !errors.length ? "ok" : final.length ? "partial" : "failed";
  cost = Math.round(cost * 10000) / 10000;
  await tx([tenantId], async (q) => {
    for (let i = 0; i < final.length; i += 3000) {
      await q.q(
        `insert into search_visibility (tenant_id, source, topic, keyword, region, week, position, visibility, interest, search_volume, fetched_at)
         select $1::uuid, source, topic, keyword, region, week, position, visibility, interest, search_volume, now()
           from jsonb_to_recordset($2::jsonb) as x(source text, topic text, keyword text, region text, week date, position float8, visibility float8, interest float8, search_volume float8)
         on conflict (tenant_id, source, keyword, region, week) do update set topic = excluded.topic, position = excluded.position, visibility = excluded.visibility,
            interest = excluded.interest, search_volume = coalesce(excluded.search_volume, search_visibility.search_volume), fetched_at = now()`,
        [tenantId, JSON.stringify(final.slice(i, i + 3000))],
      );
    }
    await q.q(`update s2s_runs set status = $2, finished_at = now(), cost_usd = $3, notes = notes || $4::jsonb where id = $1`, [
      run.id,
      status,
      cost,
      JSON.stringify({ calls, rows: final.length, errors: errors.slice(0, 20), sources: plan.sources, missing: plan.missing, estCostUsd: plan.estCostUsd, ahrefsUnitsEst: plan.ahrefsUnits }),
    ]);
    if (status === "failed") {
      await q.q(
        `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1, 's2s_collect', 'warning', 'Search-to-Sale market data collection failed', $2, '/search-to-sale', $3)
         on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
        [tenantId, errors.slice(0, 3).join(" · ").slice(0, 900), `s2s_collect:${week}`],
      );
    }
  });
  return { runId: run.id, status, plan, rows: final.length, costUsd: cost, errors, dryRun: false };
}

/** Whether a scheduled collection is due for this cadence (based on the last non-skipped run). */
export async function collectionDue(tenantId: string, cadence: EffectiveConfig["cadence"]) {
  if (cadence === "manual") return false;
  const last = await tx([tenantId], (q) =>
    q.one<{ at: Date }>(`select started_at at from s2s_runs where tenant_id = $1 and kind = 'collect' and status in ('ok','partial','running') order by started_at desc limit 1`, [tenantId]),
  );
  if (!last) return true;
  const age = Date.now() - new Date(last.at).getTime();
  return age > (cadence === "daily" ? 20 * 3600_000 : 6.5 * 86400_000);
}
