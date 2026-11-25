import "server-only";
import { tx, type Q } from "@/server/db";
import { effectiveConfig } from "./config";
import { loadInputs } from "./data";
import { computeS2S, type EngineOpts } from "./engine";
import type { CollectionInfo, S2SPayload } from "./types";

/**
 * Orchestration: read (one tx) → compute (no tx: the permutation tests are CPU-bound and must not hold
 * PGlite's transaction lock) → write (one tx). Results are cached in s2s_results; the last 30 are kept
 * for the trend line.
 */

const g = globalThis as unknown as { __apS2S?: Map<string, Promise<S2SPayload>> };
const inflight = (g.__apS2S ??= new Map());
const KEEP = 30;

export async function lastCollection(q: Q): Promise<CollectionInfo | null> {
  const r = await q.one<{ id: string; started_at: Date; finished_at: Date | null; status: string; cost_usd: number; notes: Record<string, unknown> }>(
    `select id, started_at, finished_at, status, cost_usd::float cost_usd, notes from s2s_runs where kind = 'collect' order by started_at desc limit 1`,
  );
  return r ? { id: r.id, at: new Date(r.started_at).toISOString(), finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null, status: r.status, costUsd: r.cost_usd, notes: r.notes } : null;
}

export function recompute(tenantId: string, opts: EngineOpts = {}): Promise<S2SPayload> {
  const running = inflight.get(tenantId);
  if (running) return running;
  const p = (async () => {
    const { inputs, last } = await tx([tenantId], async (q) => {
      const cfg = await effectiveConfig(q, tenantId);
      return { inputs: await loadInputs(q, tenantId, cfg), last: await lastCollection(q) };
    });
    const payload = computeS2S(inputs, opts);
    payload.lastCollection = last;
    await tx([tenantId], async (q) => {
      await q.q(`insert into s2s_results (tenant_id, computed_at, payload) values ($1, $2, $3)`, [tenantId, payload.computedAt, JSON.stringify(payload)]);
      await q.q(
        `delete from s2s_results where tenant_id = $1 and computed_at < (select min(computed_at) from (select computed_at from s2s_results where tenant_id = $1 order by computed_at desc limit ${KEEP}) k)`,
        [tenantId],
      );
    });
    return payload;
  })().finally(() => inflight.delete(tenantId));
  inflight.set(tenantId, p);
  return p;
}

/** Latest stored payload (with the collection status refreshed), or null if never computed. */
export async function latest(tenantId: string): Promise<(S2SPayload & { history: { at: string; index: number | null }[] }) | null> {
  return tx([tenantId], async (q) => {
    const row = await q.one<{ payload: S2SPayload }>(`select payload from s2s_results where tenant_id = $1 order by computed_at desc limit 1`, [tenantId]);
    if (!row) return null;
    const hist = await q.q<{ at: Date; idx: number | null }>(
      `select computed_at at, (payload->'headline'->>'index')::float idx from s2s_results where tenant_id = $1 order by computed_at desc limit ${KEEP}`,
      [tenantId],
    );
    return {
      ...row.payload,
      lastCollection: await lastCollection(q),
      history: hist.reverse().map((h) => ({ at: new Date(h.at).toISOString(), index: h.idx })),
    };
  });
}

/** Latest, computing on first use or when older than maxAgeMs. */
export async function latestOrCompute(tenantId: string, maxAgeMs = 26 * 3600_000) {
  const cur = await latest(tenantId);
  if (cur && Date.now() - new Date(cur.computedAt).getTime() < maxAgeMs && cur.version === 1) return { payload: cur, fresh: false };
  await recompute(tenantId);
  return { payload: (await latest(tenantId))!, fresh: true };
}

/** Tiny payload for the Overview hero card. */
export async function overview(tenantId: string) {
  const { payload: p } = await latestOrCompute(tenantId);
  const hist = p.history.filter((h) => h.index != null).map((h) => h.index as number);
  const prev = hist.length > 1 ? hist[hist.length - 2] : null;
  const topRegion = [...p.regions].filter((r) => r.index != null).sort((a, b) => (b.index ?? 0) - (a.index ?? 0))[0] ?? null;
  const topTopic = [...p.topics].filter((t) => t.index != null).sort((a, b) => (b.index ?? 0) - (a.index ?? 0))[0] ?? null;
  return {
    index: p.headline.index,
    lag: p.headline.lag,
    yield: p.headline.yield,
    status: p.headline.status,
    confidence: p.headline.confidence,
    trend: { values: hist.slice(-12), delta: p.headline.index != null && prev != null ? p.headline.index - prev : null },
    insight: p.headline.sentence,
    topRegion: topRegion ? { name: topRegion.label, index: topRegion.index, lag: topRegion.lag } : null,
    topTopic: topTopic ? { name: topTopic.label, index: topTopic.index, lag: topTopic.lag } : null,
    maturity: { level: p.maturity.level, progress: p.maturity.progress, weeks: p.maturity.weeks, deals: p.maturity.deals },
    driver: p.driver,
    demo: p.demo,
    computedAt: p.computedAt,
    href: "/search-to-sale",
  };
}
