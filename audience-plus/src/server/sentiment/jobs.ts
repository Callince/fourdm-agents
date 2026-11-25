import "server-only";
import { sys, tx } from "@/server/db";
import { MarketUnavailable, dfsCredentials } from "@/server/connectors/market";
import { computeReport } from "./engine";
import { fetchDataForSEO, planDataForSEO } from "./dataforseo";
import { ApifyUnavailable, apifyToken, fetchApify } from "./apify";
import { getConfig, purgeSamples } from "./store";
import type { ConfigPayload, MentionSource, OverviewPayload, SentimentReport, SourceStatus } from "./types";

/**
 * Orchestration: cached report, "Fetch now" (+ dry run), the scheduler tick, the Settings payload and the
 * Overview card. Network calls (DataForSEO / Apify / model) always run outside a tx.
 */

const TTL_MS = 3 * 3600_000;
const g = globalThis as unknown as { __apSentimentRunning?: Set<string> };
const running = (g.__apSentimentRunning ??= new Set());

/** Recompute and store (keeps the last 10). CPU-only work inside one tx. */
export async function recompute(tenantId: string): Promise<SentimentReport> {
  const rep = await tx([tenantId], (q) => computeReport(q, tenantId));
  await tx([tenantId], async (q) => {
    await q.q(`insert into sentiment_results (tenant_id, computed_at, payload) values ($1, now(), $2)`, [tenantId, JSON.stringify(rep)]);
    await q.q(`delete from sentiment_results where tenant_id = $1 and computed_at not in (select computed_at from sentiment_results where tenant_id = $1 order by computed_at desc limit 10)`, [tenantId]);
  });
  return rep;
}

/** Cached report unless mentions changed since, it is older than 3h, or a refresh is forced. */
export async function getReport(tenantId: string, o: { refresh?: boolean } = {}): Promise<SentimentReport & { cached: boolean }> {
  if (!o.refresh) {
    const hit = await tx([tenantId], (q) =>
      q.one<{ payload: SentimentReport; computed_at: Date; fresh: boolean }>(
        `select payload, computed_at, computed_at >= coalesce((select max(fetched_at) from brand_mentions_daily where tenant_id = $1), 'epoch') fresh
           from sentiment_results where tenant_id = $1 order by computed_at desc limit 1`,
        [tenantId],
      ),
    );
    if (hit && hit.fresh && Date.now() - new Date(hit.computed_at).getTime() < TTL_MS) return { ...hit.payload, cached: true };
  }
  return { ...(await recompute(tenantId)), cached: false };
}

export async function dryRun(tenantId: string) {
  const { config } = await tx([tenantId], (q) => getConfig(q, tenantId));
  const dfs = config.sources.dataforseo ? await planDataForSEO(tenantId, config) : null;
  const apify = config.sources.apifyNews || config.sources.apifyReviews ? { configured: !!(await apifyToken(tenantId)), runs: Number(config.sources.apifyNews) + Number(config.sources.apifyReviews), maxItems: config.apify.maxItems, note: "Billed by Apify per actor run (compute units); not included in the estimate." } : null;
  return { dryRun: true, dataforseo: dfs, apify, estimatedCostUsd: dfs?.estimatedCostUsd ?? 0, enabled: config.sources };
}

export type FetchResult = { source: MentionSource; ok: boolean; rows?: number; samples?: number; costUsd?: number; error?: string; hint?: string };

/** Fetch every enabled source once, then recompute. Never runs twice at once for a tenant. */
export async function fetchNow(tenantId: string): Promise<{ results: FetchResult[]; report: SentimentReport | null }> {
  if (running.has(tenantId)) throw new Error("A mentions fetch is already running for this brand");
  running.add(tenantId);
  try {
    const { config } = await tx([tenantId], (q) => getConfig(q, tenantId));
    const results: FetchResult[] = [];
    const guard = async (source: MentionSource, fn: () => Promise<{ rows: number; samples: number; costUsd: number }>) => {
      try {
        const r = await fn();
        results.push({ source, ok: true, rows: r.rows, samples: r.samples, costUsd: r.costUsd });
      } catch (e) {
        const hint = e instanceof MarketUnavailable || e instanceof ApifyUnavailable ? e.hint : undefined;
        results.push({ source, ok: false, error: (e as Error).message, hint });
      }
    };
    if (config.sources.dataforseo) await guard("dataforseo_content", () => fetchDataForSEO(tenantId, config));
    if (config.sources.apifyNews) await guard("apify_news", () => fetchApify(tenantId, config, "news"));
    if (config.sources.apifyReviews) await guard("apify_reviews", () => fetchApify(tenantId, config, "reviews"));
    const report = await recompute(tenantId).catch(() => null);
    return { results, report };
  } finally {
    running.delete(tenantId);
  }
}

async function alert(tenantId: string, title: string, detail: string, key: string) {
  await sys(
    `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'sentiment_fetch','warning',$2,$3,'/settings?tab=data',$4)
     on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
    [tenantId, title, detail, key],
  ).catch(() => {});
}

/**
 * Scheduler hook. nightly/daily: incremental fetch for enabled + configured sources, sample retention purge,
 * recompute. hourly: recompute only when the cache is stale and mention data exists.
 */
export async function tick(tenantId: string, kind: string) {
  if (kind === "nightly" || kind === "daily") {
    const { config, isDefault } = await tx([tenantId], (q) => getConfig(q, tenantId));
    const has = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from brand_mentions_daily where tenant_id = $1 and source <> 'demo'`, [tenantId]));
    // Only fetch automatically once someone has saved a config or fetched before — never spend credits on a default.
    if (!isDefault || (has?.n ?? 0) > 0) {
      if (config.sources.dataforseo) {
        if (!(await dfsCredentials(tenantId))) await alert(tenantId, "Mentions: DataForSEO not connected", "Brand-mention fetching is on but no DataForSEO credentials are set. Add them in Settings → Credentials.", "sentiment:dfs_creds");
        else {
          try { await fetchDataForSEO(tenantId, config); } catch (e) { await alert(tenantId, "Mentions fetch failed (DataForSEO)", (e as Error).message, `sentiment:dfs:${new Date().toISOString().slice(0, 10)}`); }
        }
      }
      for (const k of ["news", "reviews"] as const) {
        if (!(k === "news" ? config.sources.apifyNews : config.sources.apifyReviews)) continue;
        try { await fetchApify(tenantId, config, k); } catch (e) { await alert(tenantId, `Mentions fetch failed (Apify ${k})`, (e as Error).message, `sentiment:apify_${k}:${new Date().toISOString().slice(0, 10)}`); }
      }
    }
    await tx([tenantId], (q) => purgeSamples(q, tenantId));
    const any = await tx([tenantId], (q) => q.one(`select 1 from brand_mentions_daily where tenant_id = $1 limit 1`, [tenantId]));
    if (any) await recompute(tenantId);
    return;
  }
  if (kind === "hourly") {
    const st = await tx([tenantId], (q) =>
      q.one<{ has: boolean; last: Date | null }>(`select exists(select 1 from brand_mentions_daily where tenant_id = $1) has, (select max(computed_at) from sentiment_results where tenant_id = $1) last`, [tenantId]),
    );
    if (st?.has && (!st.last || Date.now() - new Date(st.last).getTime() > 6 * 3600_000)) await recompute(tenantId);
  }
}

const LABELS: Record<MentionSource, string> = {
  dataforseo_content: "DataForSEO Content Analysis",
  apify_news: "Apify — Google News",
  apify_reviews: "Apify — dealer reviews",
  csv: "CSV import (listening tool)",
  manual: "Manual entry",
  demo: "Demo mentions (synthetic)",
};

export async function configPayload(tenantId: string): Promise<ConfigPayload> {
  const creds = { dfs: !!(await dfsCredentials(tenantId)), apify: !!(await apifyToken(tenantId)) };
  return tx([tenantId], async (q) => {
    const { config, isDefault, brand } = await getConfig(q, tenantId);
    const cov = await q.q<{ source: MentionSource; days: number; mentions: number; first: string | null; last: string | null }>(
      `select source, count(distinct date)::int days, sum(mentions)::int mentions, to_char(min(date),'YYYY-MM-DD') first, to_char(max(date),'YYYY-MM-DD') last
         from brand_mentions_daily where tenant_id = $1 group by 1`,
      [tenantId],
    );
    const runs = await q.q<{ source: MentionSource; at: Date; status: string; cost_usd: number; rows: number; error: string | null }>(
      `select distinct on (source) source, started_at at, status, cost_usd::float cost_usd, rows, error from sentiment_runs where tenant_id = $1 order by source, started_at desc`,
      [tenantId],
    );
    const cost = await q.q<{ source: MentionSource; c: number }>(`select source, sum(cost_usd)::float c from sentiment_runs where tenant_id = $1 and started_at > now() - interval '30 days' group by 1`, [tenantId]);
    const daily = await q.q<{ date: string; mentions: number; net: number | null }>(
      `select to_char(date,'YYYY-MM-DD') date, sum(mentions)::int mentions,
              case when sum(mentions) > 0 then round((100.0 * (sum(positive) - sum(negative)) / sum(mentions))::numeric, 1)::float end net
         from brand_mentions_daily where tenant_id = $1 and date >= current_date - 90
          and (source <> 'demo' or not exists (select 1 from brand_mentions_daily where tenant_id = $1 and source <> 'demo'))
        group by 1 order by 1`,
      [tenantId],
    );
    const status = (source: MentionSource, enabled: boolean, configured: boolean, hint?: string): SourceStatus => {
      const c = cov.find((x) => x.source === source), r = runs.find((x) => x.source === source);
      return {
        source, label: LABELS[source], enabled, configured, hint,
        days: c?.days ?? 0, mentions: c?.mentions ?? 0, first: c?.first ?? null, last: c?.last ?? null,
        lastRun: r ? { at: new Date(r.at).toISOString(), status: r.status, costUsd: r.cost_usd, rows: r.rows, error: r.error } : null,
        costUsd30d: cost.find((x) => x.source === source)?.c ?? 0,
      };
    };
    const sources: SourceStatus[] = [
      status("dataforseo_content", config.sources.dataforseo, creds.dfs, creds.dfs ? undefined : "Add DataForSEO in Settings → Credentials"),
      status("apify_news", config.sources.apifyNews, creds.apify, creds.apify ? undefined : "Needs an Apify API token (credential kind 'apify')"),
      status("apify_reviews", config.sources.apifyReviews, creds.apify, creds.apify ? undefined : "Needs an Apify API token (credential kind 'apify')"),
      status("csv", true, true),
      ...(cov.some((c) => c.source === "manual") ? [status("manual", true, true)] : []),
      ...(cov.some((c) => c.source === "demo") ? [status("demo", true, true)] : []),
    ];
    const demo = cov.length > 0 && cov.every((c) => c.source === "demo");
    return { config, isDefault, brand, sources, daily, demo };
  });
}

export async function overview(tenantId: string): Promise<OverviewPayload> {
  const rows = await tx([tenantId], (q) =>
    q.q<{ date: string; m: number; p: number; n: number }>(
      `select to_char(date,'YYYY-MM-DD') date, sum(mentions)::int m, sum(positive)::int p, sum(negative)::int n
         from brand_mentions_daily where tenant_id = $1 and date >= current_date - 29
          and (source <> 'demo' or not exists (select 1 from brand_mentions_daily where tenant_id = $1 and source <> 'demo'))
        group by 1 order by 1`,
      [tenantId],
    ),
  );
  if (!rows.length) return { ready: false, demo: false, net7: null, netPrev7: null, mentions7: 0, spark: [], headline: null, lagWeeks: null, p: null, latestSpike: null, maturity: "none" };
  const rep = await getReport(tenantId);
  const cut = (a: number, b: number) => {
    const s = rows.filter((r) => r.date >= new Date(Date.now() - a * 864e5).toISOString().slice(0, 10) && r.date < new Date(Date.now() - b * 864e5).toISOString().slice(0, 10));
    const m = s.reduce((x, r) => x + r.m, 0);
    return { m, net: m ? Math.round((1000 * (s.reduce((x, r) => x + r.p, 0) - s.reduce((x, r) => x + r.n, 0))) / m) / 10 : null };
  };
  const w = cut(8, 1), pw = cut(15, 8);
  const last = rep.spikes[rep.spikes.length - 1];
  return {
    ready: true,
    demo: rep.demo,
    net7: w.net,
    netPrev7: pw.net,
    mentions7: w.m,
    spark: rows.map((r) => r.m),
    headline: rep.headline?.text ?? null,
    lagWeeks: rep.headline?.lagWeeks ?? null,
    p: rep.headline?.p ?? null,
    latestSpike: last ? { kind: last.kind, peak: last.peak } : null,
    maturity: rep.maturity.level,
  };
}
