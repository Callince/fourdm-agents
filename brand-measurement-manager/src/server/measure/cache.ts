import "server-only";
import { tx } from "@/server/db";
import type { Scope } from "./period";

/**
 * Results of a measurement module are kept per brief × period × variant and reused until the data underneath changes.
 * `dataVersion` is the newest pull / pipeline / plan edit of the brand: a new pull makes every cached result stale.
 */
export async function dataVersion(tenantId: string, campaignId: string): Promise<string> {
  const r = await tx([tenantId], (q) => q.one<{ v: string }>(
    `select concat_ws('|',
        (select coalesce(max(finished_at), max(started_at))::text from pull_runs where tenant_id = $1),
        (select max(updated_at)::text from campaigns where id = $2),
        (select max(updated_at)::text from audience_plan where campaign_id = $2),
        (select count(*)::text from dim_entity where campaign_id = $2),
        (select count(*)::text from narrative_map where campaign_id = $2),
        (select max(date)::text from seo_rank_history where campaign_id = $2),
        (select max(read_at)::text from site_pages where campaign_id = $2),
        (select md5(coalesce(string_agg(entity_key || ':' || coalesce(theme,'') || ':' || coalesce(method,''), ',' order by entity_key), '')) from narrative_map where campaign_id = $2),
        (select count(*)::text || ':' || coalesce(max(period_end)::text, '') from ad_reach where tenant_id = $1),
        (select count(*)::text from seo_keywords where campaign_id = $2),
        (select count(*)::text from seo_work_log where campaign_id = $2),
        (select count(*)::text || ':' || coalesce(max(at)::text, '') from seo_ai_probes where campaign_id = $2),
        (select coalesce(max(finished_at)::text, '') from seo_ai_runs where campaign_id = $2),
        (select coalesce(max(finished_at)::text, '') from agent_runs where campaign_id = $2 and agent = 'features')) v`, [tenantId, campaignId])).catch(() => null);
  return r?.v || "0";
}

/** Bump when a module's output shape changes, so old cached shapes are never served. */
const SHAPE = "4";

export async function cached<T>(s: Scope, module: string, variant: string, compute: () => Promise<T>, opts: { fresh?: boolean } = {}): Promise<T> {
  const version = `${SHAPE}|${await dataVersion(s.tenantId, s.campaignId)}`;
  if (!opts.fresh) {
    const hit = await tx([s.tenantId], (q) => q.one<{ result: T; version: string }>(
      `select result, version from measure_cache where campaign_id = $1 and module = $2 and from_date = $3 and to_date = $4 and variant = $5`,
      [s.campaignId, module, s.period.from, s.period.to, variant]));
    if (hit && hit.version === version) return hit.result;
  }
  const t0 = Date.now();
  const result = await compute();
  await tx([s.tenantId], (q) => q.q(
    `insert into measure_cache (tenant_id, campaign_id, module, from_date, to_date, variant, version, result, ms)
     values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
     on conflict (campaign_id, module, from_date, to_date, variant) do update set version = excluded.version, result = excluded.result, ms = excluded.ms, computed_at = now()`,
    [s.tenantId, s.campaignId, module, s.period.from, s.period.to, variant, version, JSON.stringify(result ?? null), Date.now() - t0])).catch(() => {});
  return result;
}

/** Drop cached results of the modules whose name starts with `prefix` (after an edit the version stamp cannot see). */
export const dropCached = (tenantId: string, campaignId: string, prefix: string) =>
  tx([tenantId], (q) => q.q(`delete from measure_cache where campaign_id = $1 and module like $2`, [campaignId, `${prefix.replace(/[%_]/g, "")}%`])).catch(() => {});

// ───────────── Background jobs (model training, the insight council) ─────────────
export type Job<T = unknown> = { id: string; kind: string; key: string; status: "running" | "done" | "failed"; log: string[]; result: T | null; error: string | null; started_at: string; finished_at: string | null };
const running = ((globalThis as unknown as { __bmmJobs?: Map<string, Promise<void>> }).__bmmJobs ??= new Map<string, Promise<void>>());
const JOB_COLS = `id, kind, key, status, log, result, error, started_at, finished_at`;

export const jobKey = (s: Scope, variant = "") => `${s.period.from}|${s.period.to}|${variant}`;

/** The newest job of this kind and key, or null. */
export const latestJob = <T>(s: Scope, kind: string, key: string) =>
  tx([s.tenantId], (q) => q.one<Job<T>>(`select ${JOB_COLS} from measure_jobs where campaign_id = $1 and kind = $2 and key = $3 order by started_at desc limit 1`, [s.campaignId, kind, key]));

/**
 * Start `work` in the background unless the same job is already running; returns the job row at once.
 * `work(log)` returns the result; lines passed to `log` are the live work log the page shows while it polls.
 */
export async function startJob<T>(s: Scope, kind: string, key: string, work: (log: (line: string) => void) => Promise<T>): Promise<Job<T>> {
  const mem = `${s.campaignId}|${kind}|${key}`;
  const existing = await latestJob<T>(s, kind, key);
  if (existing?.status === "running" && running.has(mem)) return existing;
  // A "running" row with no live promise belongs to a process that has since restarted: close it.
  if (existing?.status === "running") await tx([s.tenantId], (q) => q.q(`update measure_jobs set status = 'failed', error = 'Interrupted by a restart', finished_at = now() where id = $1`, [existing.id]));
  const row = await tx([s.tenantId], (q) => q.one<Job<T>>(`insert into measure_jobs (tenant_id, campaign_id, kind, key) values ($1,$2,$3,$4) returning ${JOB_COLS}`, [s.tenantId, s.campaignId, kind, key]));
  if (!row) throw new Error("Could not start the job");
  const lines: string[] = [];
  let flushing: Promise<unknown> = Promise.resolve();
  const log = (line: string) => {
    lines.push(String(line).slice(0, 400));
    if (lines.length > 400) lines.splice(0, lines.length - 400);
    flushing = flushing.then(() => tx([s.tenantId], (q) => q.q(`update measure_jobs set log = $2::jsonb where id = $1`, [row.id, JSON.stringify(lines)]))).catch(() => {});
  };
  const p = (async () => {
    try {
      const result = await work(log);
      await flushing;
      await tx([s.tenantId], (q) => q.q(`update measure_jobs set status = 'done', result = $2::jsonb, log = $3::jsonb, finished_at = now() where id = $1`, [row.id, JSON.stringify(result ?? null), JSON.stringify(lines)]));
    } catch (e) {
      await flushing;
      await tx([s.tenantId], (q) => q.q(`update measure_jobs set status = 'failed', error = $2, log = $3::jsonb, finished_at = now() where id = $1`, [row.id, (e instanceof Error ? e.message : String(e)).slice(0, 1000), JSON.stringify(lines)])).catch(() => {});
    } finally {
      running.delete(mem);
    }
  })();
  running.set(mem, p);
  return row;
}
