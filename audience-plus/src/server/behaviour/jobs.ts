import "server-only";
import { tx } from "@/server/db";
import { deriveSessions } from "./derive";
import { refitWeights } from "./science";
import { scoreSessions, trainPropensity } from "./propensity";
import { draftArchetypeNames, refitArchetypes } from "./archetypes";
import { deleteReplayFiles } from "./replay";

/**
 * Scheduler hook (src/server/scheduler.ts → module "behaviour").
 *  hourly  — derive sessions / page facts from new behaviour.
 *  nightly — derive, refit friction weights, purge expired recordings (files + rows), and keep the
 *            behaviour tables inside their retention windows (spec: raw 90 days, scores 13 months).
 */

export const RETENTION_DEFAULTS = { behaviour_raw: 90, behaviour_derived: 395 } as const;

async function hasBehaviour(tenantId: string) {
  const r = await tx([tenantId], (q) =>
    q.one<{ on: boolean }>(
      `select ('experience' = any(coalesce((select enabled_categories from tenant_event_config where tenant_id = $1), '{}')))
              or exists (select 1 from bx_pageviews where tenant_id = $1) "on"`,
      [tenantId],
    ),
  );
  return !!r?.on;
}

export async function purgeBehaviour(tenantId: string) {
  const files: string[] = [];
  const out = await tx([tenantId], async (q) => {
    for (const [cat, days] of Object.entries(RETENTION_DEFAULTS))
      await q.q(`insert into retention_policies (tenant_id, data_category, days) values ($1,$2,$3) on conflict (tenant_id, data_category) do nothing`, [tenantId, cat, days]);
    const pol = await q.q<{ data_category: string; days: number }>(`select data_category, days from retention_policies where tenant_id = $1 and data_category like 'behaviour_%'`, [tenantId]);
    const raw = String(pol.find((p) => p.data_category === "behaviour_raw")?.days ?? RETENTION_DEFAULTS.behaviour_raw);
    const der = String(pol.find((p) => p.data_category === "behaviour_derived")?.days ?? RETENTION_DEFAULTS.behaviour_derived);
    const n = async (sql: string, p: unknown[]) => (await q.q<{ n: number }>(`with d as (${sql} returning 1) select count(*)::int n from d`, p))[0].n;
    files.push(...(await q.q<{ file: string }>(`select file from bx_replay_chunks where tenant_id = $1 and expires_at <= now()`, [tenantId])).map((r) => r.file));
    return {
      replay_chunks: await n(`delete from bx_replay_chunks where tenant_id = $1 and expires_at <= now()`, [tenantId]),
      bx_events: await n(`delete from bx_events where tenant_id = $1 and ts < now() - ($2 || ' days')::interval`, [tenantId, raw]),
      bx_sections: await n(`delete from bx_sections where tenant_id = $1 and ts < now() - ($2 || ' days')::interval`, [tenantId, raw]),
      bx_move: await n(`delete from bx_move where tenant_id = $1 and ts < now() - ($2 || ' days')::interval`, [tenantId, raw]),
      bx_pageviews: await n(`delete from bx_pageviews where tenant_id = $1 and ts_start < now() - ($2 || ' days')::interval`, [tenantId, raw]),
      bx_session_pages: await n(`delete from bx_session_pages where tenant_id = $1 and started_at < now() - ($2 || ' days')::interval`, [tenantId, der]),
      bx_sessions: await n(`delete from bx_sessions where tenant_id = $1 and started_at < now() - ($2 || ' days')::interval`, [tenantId, der]),
      bx_propensity: await n(`delete from bx_propensity p where p.tenant_id = $1 and not exists (select 1 from bx_sessions s where s.tenant_id = $1 and s.session_id = p.session_id)`, [tenantId]),
      bx_session_archetype: await n(`delete from bx_session_archetype a where a.tenant_id = $1 and not exists (select 1 from bx_sessions s where s.tenant_id = $1 and s.session_id = a.session_id)`, [tenantId]),
      bx_heat_anon: await n(`delete from bx_heat_anon where tenant_id = $1 and day < (now() - ($2 || ' days')::interval)::date`, [tenantId, der]),
      bx_scroll_anon: await n(`delete from bx_scroll_anon where tenant_id = $1 and day < (now() - ($2 || ' days')::interval)::date`, [tenantId, der]),
    };
  });
  return { ...out, replay_files: deleteReplayFiles(files) };
}

/**
 * Phase 4 runs after the nightly derive, in gate order: train, then score only if a model passed.
 * Archetypes refit weekly (spec §5.5), on Mondays, so the ARI comparison is week against week
 * rather than night against night. Each step is isolated: a model that cannot train must not stop
 * retention from running.
 */
async function phase4(tenantId: string) {
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error(`[behaviour] ${name} failed for ${tenantId}:`, e instanceof Error ? e.message : e);
    }
  };
  await step("propensity train", () => trainPropensity(tenantId));
  await step("propensity score", () => scoreSessions(tenantId, { kind: "propensity" }));
  await step("propensity score (pre-form)", () => scoreSessions(tenantId, { kind: "propensity_preform" }));
  if (new Date().getDay() === 1)
    await step("archetype refit", async () => {
      const run = await refitArchetypes(tenantId);
      // Draft names only for a run we would actually show; an unstable run gets no names.
      if (run.runId && run.stable) await draftArchetypeNames(tenantId, run.runId);
    });
}

export async function tick(tenantId: string, kind: "minute" | "hourly" | "nightly") {
  if (kind === "minute") return;
  if (!(await hasBehaviour(tenantId))) return;
  await deriveSessions(tenantId);
  if (kind === "nightly") {
    await refitWeights(tenantId);
    await phase4(tenantId);
    await purgeBehaviour(tenantId);
  }
}
