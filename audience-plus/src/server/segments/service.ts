import "server-only";
import crypto from "node:crypto";
import { tx, type Q } from "@/server/db";
import { bad, notFound } from "@/server/http";
import { buildModel, fitClusters, describeClusters, assignToCentroids, type VFRow, type Model, type Deviation, type KScore } from "./cluster";
import { compileRules, describeRules, RuleError, type RuleGroup } from "./rules";
import { computeProfile, segmentProfile, type Profile } from "./profile";
import { nameSegments, ruleSummary, type Naming, type NamingMeta } from "./naming";

/**
 * Segment lifecycle: define (rules | clusters) → preview → save (+ members) → refresh → sync.
 * Heavy maths runs outside any tx; each tx is short and DB-only.
 */

export type RefreshSchedule = "manual" | "hourly" | "nightly";
export type ClusterDefinition = { kind: "cluster"; index: number; k: number; silhouette: number; fittedAt: string; seed: number; model: Model; centroids: number[][] };
export type StoredProfile = Profile & { deviations?: Deviation[]; who?: string; naming?: NamingMeta; ruleText?: string; summary?: string };

export function compileOrBad(def: RuleGroup, offset: number) {
  try {
    return compileRules(def, offset);
  } catch (e) {
    if (e instanceof RuleError) throw bad(e.message, "Fix the highlighted rule and try again.", { [e.path]: e.message });
    throw e;
  }
}

// ───────────── visitor feature rows ─────────────

export async function loadRows(q: Q, tenantId: string): Promise<VFRow[]> {
  return q.q<VFRow>(
    `select anon_id, sessions, page_views, total_time_s, avg_scroll::float avg_scroll, video_completes, downloads, high_intent_actions,
            comparisons, recency_days, engagement_score::float engagement_score, affinity, funnel_stage, primary_device, geo_region, geo_city,
            converted, has_marketing_consent
       from visitor_features where tenant_id = $1 order by anon_id`,
    [tenantId],
  );
}

// ───────────── rule preview ─────────────

export async function previewRules(tenantId: string, def: RuleGroup) {
  const { where, params } = compileOrBad(def, 1);
  const t0 = Date.now();
  const { profile, sample } = await tx([tenantId], async (q) => {
    const profile = await computeProfile(q, tenantId, where, params);
    // top members by engagement for the live cohort table (truncated ids, no PII)
    const sample = await q.q<MemberRow>(
      `select vf.anon_id, vf.engagement_score::float engagement_score, vf.funnel_stage, vf.geo_region, vf.geo_city, vf.primary_device, vf.last_seen,
              vf.has_marketing_consent, vf.sessions
         from visitor_features vf where vf.tenant_id = $1 and (${where})
        order by vf.engagement_score desc, vf.anon_id limit 10`,
      [tenantId, ...params],
    );
    return { profile, sample: sample.map(memberOut) };
  });
  return { kind: "rule" as const, ruleText: describeRules(def), profile, summary: ruleSummary(profile), sample, ms: Date.now() - t0 };
}

// ───────────── cluster discovery ─────────────

export type ClusterCard = {
  index: number;
  size: number;
  share: number;
  consented: number;
  excludedNoConsent: number;
  conversionRate: number;
  avgEngagement: number;
  deviations: Deviation[];
  profile: Profile;
  naming: Naming;
};
export type DiscoveryResult = {
  runId: string;
  k: number;
  auto: boolean;
  silhouette: number;
  scores: KScore[];
  n: number;
  ms: number;
  fitMs: number;
  sample: { fit: number; silhouette: number };
  features: { key: string; label: string; group: string }[];
  naming: NamingMeta;
  clusters: ClusterCard[];
};
type Run = { tenantId: string; at: number; seed: number; model: Model; centroids: number[][]; anonIds: string[]; labels: Int32Array; result: DiscoveryResult };

const g = globalThis as unknown as { __apClusterRuns?: Map<string, Run> };
const runs: Map<string, Run> = (g.__apClusterRuns ??= new Map<string, Run>());
const SEED = 42;

export async function discoverClusters(tenantId: string, opts: { k?: number } = {}): Promise<DiscoveryResult> {
  const t0 = Date.now();
  const rows = await tx([tenantId], (q) => loadRows(q, tenantId));
  if (rows.length < 20) throw bad(`Only ${rows.length} visitor profiles so far — clustering needs at least 20.`, "Install the tag and let the rollup build visitor features first.");
  const model = buildModel(rows);
  const fit = fitClusters(model, rows, { k: opts.k, seed: SEED });
  const descs = describeClusters(model, rows, fit.labels, fit.k);
  const idsBy: string[][] = Array.from({ length: fit.k }, () => []);
  rows.forEach((r, i) => idsBy[fit.labels[i]].push(r.anon_id));

  const profiles = await tx([tenantId], async (q) => {
    const out: Profile[] = [];
    for (let c = 0; c < fit.k; c++) out.push(await computeProfile(q, tenantId, "vf.anon_id = any($2::text[])", [idsBy[c]]));
    return out;
  });
  const { names, meta } = await nameSegments(
    tenantId,
    descs.map((d) => ({ index: d.index, profile: profiles[d.index], deviations: d.deviations })),
    { kind: "cluster" },
  );
  const runId = crypto.randomUUID();
  const result: DiscoveryResult = {
    runId,
    k: fit.k,
    auto: fit.auto,
    silhouette: fit.silhouette,
    scores: fit.scores,
    n: rows.length,
    ms: Date.now() - t0,
    fitMs: fit.ms,
    sample: fit.sample,
    features: model.features.map((f) => ({ key: f.key, label: f.label, group: f.group })),
    naming: meta,
    clusters: descs.map((d) => {
      const p = profiles[d.index];
      return {
        index: d.index,
        size: p.size,
        share: p.share,
        consented: p.consented,
        excludedNoConsent: p.excludedNoConsent,
        conversionRate: p.conversionRate,
        avgEngagement: p.avgEngagement,
        deviations: d.deviations,
        profile: p,
        naming: names.get(d.index)!,
      };
    }),
  };
  runs.set(runId, { tenantId, at: Date.now(), seed: SEED, model, centroids: fit.centroids, anonIds: rows.map((r) => r.anon_id), labels: fit.labels, result });
  // keep the cache small
  for (const [id, r] of runs) if (Date.now() - r.at > 3600_000 || runs.size > 12) runs.delete(id);
  return result;
}

// ───────────── save ─────────────

type Actor = { userId: string };

export async function saveRuleSegment(tenantId: string, actor: Actor, input: { name: string; description?: string; definition: RuleGroup; refresh_schedule: RefreshSchedule }) {
  const { where, params } = compileOrBad(input.definition, 2);
  const ruleText = describeRules(input.definition);
  // profile first (read-only) so the LLM can describe it outside any tx
  const p1 = compileOrBad(input.definition, 1);
  const pre = await tx([tenantId], (q) => computeProfile(q, tenantId, p1.where, p1.params));
  const { names, meta } = await nameSegments(tenantId, [{ index: 0, profile: pre, deviations: [] }], { kind: "rule", ruleText });
  const n = names.get(0)!;
  const description = input.description?.trim() || (meta.named_by === "llm" ? n.description : ruleSummary(pre));
  return tx([tenantId], async (q) => {
    const seg = await q.one<{ id: string }>(
      `insert into segments (tenant_id, name, description, kind, definition, suggested_actions, refresh_schedule, named_by, created_by, last_refreshed_at)
       values ($1,$2,$3,'rule',$4,$5,$6,$7,$8,now()) returning id`,
      [tenantId, input.name.trim(), description, JSON.stringify(input.definition), JSON.stringify(n.suggested_actions), input.refresh_schedule, meta.named_by, actor.userId],
    );
    await q.q(
      `insert into segment_members (tenant_id, segment_id, anon_id)
       select $1, $2, vf.anon_id from visitor_features vf where vf.tenant_id = $1 and (${where})`,
      [tenantId, seg!.id, ...params],
    );
    const profile = await segmentProfile(q, tenantId, seg!.id);
    await writeProfile(q, seg!.id, { ...profile, who: n.who, naming: meta, ruleText, summary: ruleSummary(profile) });
    return { id: seg!.id, size: profile.size, consented: profile.consented, named_by: meta.named_by, naming: meta };
  });
}

export async function saveClusterSegments(
  tenantId: string,
  actor: Actor,
  input: { runId?: string; k?: number; clusters: number[]; names?: Record<string, string>; refresh_schedule: RefreshSchedule },
) {
  let run = input.runId ? runs.get(input.runId) : undefined;
  if (run && run.tenantId !== tenantId) run = undefined;
  if (!run) {
    // Cache miss (server restarted or run expired): refit deterministically with the same seed and k.
    const r = await discoverClusters(tenantId, { k: input.k });
    run = runs.get(r.runId)!;
  }
  const res = run.result;
  const bad_ = input.clusters.filter((c) => !res.clusters[c]);
  if (bad_.length) throw bad(`Cluster ${bad_.join(", ")} doesn't exist in this run (k = ${res.k})`, "Re-run discovery and pick again.");
  const fittedAt = new Date(run.at).toISOString();
  const r = run;
  return tx([tenantId], async (q) => {
    const out: { id: string; name: string; size: number; consented: number }[] = [];
    for (const c of input.clusters) {
      const card = res.clusters[c];
      const ids = r.anonIds.filter((_, i) => r.labels[i] === c);
      const name = (input.names?.[String(c)] ?? card.naming.name).trim().slice(0, 120) || card.naming.name;
      const def: ClusterDefinition = { kind: "cluster", index: c, k: res.k, silhouette: res.silhouette, fittedAt, seed: r.seed, model: r.model, centroids: r.centroids };
      const seg = await q.one<{ id: string }>(
        `insert into segments (tenant_id, name, description, kind, definition, suggested_actions, refresh_schedule, named_by, created_by, last_refreshed_at)
         values ($1,$2,$3,'cluster',$4,$5,$6,$7,$8,now()) returning id`,
        [tenantId, name, card.naming.description, JSON.stringify(def), JSON.stringify(card.naming.suggested_actions), input.refresh_schedule, res.naming.named_by, actor.userId],
      );
      await q.q(`insert into segment_members (tenant_id, segment_id, anon_id) select $1, $2, x from unnest($3::text[]) x on conflict do nothing`, [tenantId, seg!.id, ids]);
      const profile = await segmentProfile(q, tenantId, seg!.id);
      await writeProfile(q, seg!.id, { ...profile, deviations: card.deviations, who: card.naming.who, naming: res.naming, summary: ruleSummary(profile) });
      out.push({ id: seg!.id, name, size: profile.size, consented: profile.consented });
    }
    return { saved: out };
  });
}

async function writeProfile(q: Q, segmentId: string, p: StoredProfile) {
  await q.q(`update segments set profile = $2, size = $3, consented_size = $4, last_refreshed_at = now() where id = $1`, [segmentId, JSON.stringify(p), p.size, p.consented]);
}

// ───────────── refresh ─────────────

type SegRow = { id: string; name: string; kind: "rule" | "cluster"; definition: RuleGroup | ClusterDefinition; profile: StoredProfile; status: string };

export async function refreshSegment(tenantId: string, segmentId: string) {
  const t0 = Date.now();
  const seg = await tx([tenantId], (q) =>
    q.one<SegRow>(`select id, name, kind, definition, profile, status from segments where tenant_id = $1 and id = $2`, [tenantId, segmentId]),
  );
  if (!seg) throw notFound("Segment");
  if (seg.kind === "rule") {
    const { where, params } = compileOrBad(seg.definition as RuleGroup, 2);
    return tx([tenantId], async (q) => {
      const before = (await q.one<{ n: number }>(`select count(*)::int n from segment_members where segment_id = $1`, [segmentId]))!.n;
      const removed = await q.q(
        `delete from segment_members sm where sm.segment_id = $2 and sm.tenant_id = $1
            and not exists (select 1 from visitor_features vf where vf.tenant_id = $1 and vf.anon_id = sm.anon_id and (${where}))
         returning 1`,
        [tenantId, segmentId, ...params],
      );
      const added = await q.q(
        `insert into segment_members (tenant_id, segment_id, anon_id)
         select $1, $2, vf.anon_id from visitor_features vf where vf.tenant_id = $1 and (${where})
         on conflict do nothing returning 1`,
        [tenantId, segmentId, ...params],
      );
      const profile = await segmentProfile(q, tenantId, segmentId);
      await writeProfile(q, segmentId, { ...profile, who: seg.profile?.who, naming: seg.profile?.naming, ruleText: describeRules(seg.definition as RuleGroup), summary: ruleSummary(profile) });
      return { id: segmentId, before, size: profile.size, added: added.length, removed: removed.length, consented: profile.consented, ms: Date.now() - t0 };
    });
  }
  // cluster: re-assign every visitor to the nearest SAVED centroid (the model is frozen at save time)
  const def = seg.definition as ClusterDefinition;
  if (!def?.model || !def.centroids?.length) throw bad("This cluster segment has no saved model", "Re-run cluster discovery and save it again.");
  const rows = await tx([tenantId], (q) => loadRows(q, tenantId));
  const labels = assignToCentroids(def.model, def.centroids, rows);
  const ids = rows.filter((_, i) => labels[i] === def.index).map((r) => r.anon_id);
  const devs = describeClusters(def.model, rows, labels, def.centroids.length)[def.index]?.deviations ?? [];
  return tx([tenantId], async (q) => {
    const before = (await q.one<{ n: number }>(`select count(*)::int n from segment_members where segment_id = $1`, [segmentId]))!.n;
    const removed = await q.q(`delete from segment_members where tenant_id = $1 and segment_id = $2 and not (anon_id = any($3::text[])) returning 1`, [tenantId, segmentId, ids]);
    const added = await q.q(
      `insert into segment_members (tenant_id, segment_id, anon_id) select $1, $2, x from unnest($3::text[]) x on conflict do nothing returning 1`,
      [tenantId, segmentId, ids],
    );
    const profile = await segmentProfile(q, tenantId, segmentId);
    await writeProfile(q, segmentId, { ...profile, deviations: devs, who: seg.profile?.who, naming: seg.profile?.naming, summary: ruleSummary(profile) });
    return { id: segmentId, before, size: profile.size, added: added.length, removed: removed.length, consented: profile.consented, ms: Date.now() - t0 };
  });
}

// ───────────── read / update / delete ─────────────

export async function listSegments(tenantId: string) {
  return tx([tenantId], (q) =>
    q.q(
      `select s.id, s.name, s.description, s.kind, s.size, s.consented_size, s.refresh_schedule, s.status, s.named_by,
              s.last_refreshed_at, s.created_at, s.suggested_actions,
              case when s.kind = 'rule' then s.profile->>'ruleText' else null end as rule_text,
              (s.profile->>'conversionRate')::float as conversion_rate,
              (s.profile->>'avgEngagement')::float as avg_engagement,
              coalesce((select json_agg(json_build_object('id', d.id, 'platform', d.platform, 'status', d.status, 'last_sync_at', d.last_sync_at, 'match_rate', d.match_rate, 'last_error', d.last_error) order by d.platform)
                          from sync_destinations d where d.segment_id = s.id), '[]'::json) as destinations
         from segments s where s.tenant_id = $1 order by s.created_at desc`,
      [tenantId],
    ),
  );
}

export async function getSegment(tenantId: string, id: string) {
  const row = await tx([tenantId], (q) =>
    q.one<Record<string, unknown> & { kind: string; definition: RuleGroup | ClusterDefinition }>(
      `select s.id, s.name, s.description, s.kind, s.definition, s.profile, s.suggested_actions, s.size, s.consented_size, s.refresh_schedule,
              s.last_refreshed_at, s.status, s.named_by, s.created_at,
              coalesce((select json_agg(json_build_object('id', d.id, 'platform', d.platform, 'status', d.status, 'last_sync_at', d.last_sync_at, 'match_rate', d.match_rate, 'uploaded', d.uploaded, 'last_error', d.last_error))
                          from sync_destinations d where d.segment_id = s.id), '[]'::json) as destinations
         from segments s where s.tenant_id = $1 and s.id = $2`,
      [tenantId, id],
    ),
  );
  if (!row) throw notFound("Segment");
  if (row.kind === "cluster") {
    const d = row.definition as ClusterDefinition;
    // the frozen model is internal — expose only what the UI needs
    row.definition = { kind: "cluster", index: d.index, k: d.k, silhouette: d.silhouette, fittedAt: d.fittedAt, features: d.model?.features?.length ?? 0 } as never;
  }
  return row;
}

export async function updateSegment(tenantId: string, id: string, patch: { name?: string; description?: string; refresh_schedule?: RefreshSchedule; status?: "active" | "paused"; definition?: RuleGroup }) {
  const cur = await tx([tenantId], (q) => q.one<{ kind: string }>(`select kind from segments where tenant_id = $1 and id = $2`, [tenantId, id]));
  if (!cur) throw notFound("Segment");
  if (patch.definition) {
    if (cur.kind !== "rule") throw bad("Only rule-based segments have editable rules", "Re-run discovery to change a cluster segment.");
    compileOrBad(patch.definition, 0);
  }
  await tx([tenantId], (q) =>
    q.q(
      `update segments set name = coalesce($3, name), description = coalesce($4, description), refresh_schedule = coalesce($5, refresh_schedule),
          status = coalesce($6, status), definition = coalesce($7::jsonb, definition)
        where tenant_id = $1 and id = $2`,
      [tenantId, id, patch.name?.trim() || null, patch.description ?? null, patch.refresh_schedule ?? null, patch.status ?? null, patch.definition ? JSON.stringify(patch.definition) : null],
    ),
  );
  if (patch.definition) await refreshSegment(tenantId, id);
  return getSegment(tenantId, id);
}

export async function deleteSegment(tenantId: string, id: string) {
  const r = await tx([tenantId], (q) => q.q<{ name: string }>(`delete from segments where tenant_id = $1 and id = $2 returning name`, [tenantId, id]));
  if (!r.length) throw notFound("Segment");
  return { ok: true, name: r[0].name };
}

export async function segmentMembers(tenantId: string, id: string, page: number, pageSize = 25) {
  return tx([tenantId], async (q) => {
    const seg = await q.one<{ size: number; consented_size: number }>(`select size, consented_size from segments where tenant_id = $1 and id = $2`, [tenantId, id]);
    if (!seg) throw notFound("Segment");
    const rows = await q.q<MemberRow>(
      `select sm.anon_id, vf.engagement_score::float engagement_score, vf.funnel_stage, vf.geo_region, vf.geo_city, vf.primary_device, vf.last_seen,
              coalesce(vf.has_marketing_consent, false) has_marketing_consent, vf.sessions
         from segment_members sm left join visitor_features vf on vf.tenant_id = sm.tenant_id and vf.anon_id = sm.anon_id
        where sm.tenant_id = $1 and sm.segment_id = $2
        order by vf.engagement_score desc nulls last, sm.anon_id
        limit $3 offset $4`,
      [tenantId, id, pageSize, (Math.max(1, page) - 1) * pageSize],
    );
    return {
      page: Math.max(1, page),
      pageSize,
      total: seg.size,
      consented: seg.consented_size,
      items: rows.map(memberOut),
    };
  });
}

type MemberRow = { anon_id: string; engagement_score: number; funnel_stage: string; geo_region: string | null; geo_city: string | null; primary_device: string | null; last_seen: Date; has_marketing_consent: boolean; sessions: number };
function memberOut(r: MemberRow) {
  return {
    visitor: `${r.anon_id.slice(0, 8)}…`,
    engagement: r.engagement_score,
    funnel_stage: r.funnel_stage,
    region: r.geo_region,
    city: r.geo_city,
    device: r.primary_device,
    sessions: r.sessions,
    last_seen: r.last_seen,
    consent: !!r.has_marketing_consent,
  };
}
