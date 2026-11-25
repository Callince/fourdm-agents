import "server-only";
import { tx, type Q } from "@/server/db";
import { LLMUnavailable, parseJson, runLLM } from "@/server/llm";
import {
  ARCHETYPE_MIN_ARI, ARCHETYPE_MIN_CLUSTER, ARCHETYPE_MIN_PTS, ARCHETYPE_MIN_SESSIONS,
} from "@/lib/experience";
import { adjustedRandIndex, dbscan, epsFromKnee, silhouette, standardise } from "./models";

/**
 * Science engine, step 5: behaviour archetypes (spec §5.5). Each session becomes a feature vector
 * (page types, dwell, scroll, key interactions, friction), the vectors are clustered, and each
 * cluster is described by its centroid in the original units so a human can read it.
 *
 * Three rules from the spec hold here:
 *
 *  1. Clusters are refit weekly and compared with the previous run by Adjusted Rand Index. Below
 *     0.6 the run is stored with `stable = false` and never shown — the archetypes are "flagged
 *     unstable and held back", which is the opposite of quietly renaming everything each week.
 *  2. An LLM drafts a name from the centroid only. A strategist approves it before it appears
 *     anywhere; `name` stays null until then, and the UI shows the cluster by number meanwhile.
 *  3. Noise is never named. DBSCAN's unclustered sessions, and any cluster below the support
 *     threshold, are reported as "unclustered" instead of being dressed up as a segment.
 */

/** Feature order is part of the stored centroid — append only. */
export const VECTOR = [
  "pages", "page_types", "dur_s", "max_scroll", "key_actions", "key_reach", "read_depth", "eqi", "friction_types",
] as const;

export const VECTOR_LABEL: Record<(typeof VECTOR)[number], string> = {
  pages: "Pages viewed",
  page_types: "Distinct page types",
  dur_s: "Session length (s)",
  max_scroll: "Deepest scroll (%)",
  key_actions: "Key interactions",
  key_reach: "Key-section reach",
  read_depth: "Read depth",
  eqi: "EQI",
  friction_types: "Distinct friction types",
};

type Vec = { session_id: string; x: number[]; converted: boolean; qualified: boolean; eqi: number };

async function vectors(q: Q, tenantId: string, days: number, includeSynthetic: boolean): Promise<Vec[]> {
  await q.q(`set local enable_nestloop = off`);
  const syn = includeSynthetic ? "" : " and not s.synthetic";
  const rows = await q.q<{
    session_id: string; pages: number; page_types: number; dur_s: number; max_scroll: number; key_actions: number;
    key_reach: number | null; read_depth: number | null; eqi: number; friction_types: number;
    converted: boolean; qualified: boolean;
  }>(
    `with s as (select s.session_id, s.pages, s.dur_s, s.key_actions, s.key_reach, s.read_depth, s.eqi,
                      s.converted, s.qualified,
                      (case when s.rage > 0 then 1 else 0 end + case when s.dead > 0 then 1 else 0 end
                       + case when s.err > 0 then 1 else 0 end + case when s.uturn > 0 then 1 else 0 end
                       + case when s.form_abandon then 1 else 0 end) friction_types
                 from bx_sessions s
                where s.tenant_id = $1 and s.started_at >= now() - ($2 || ' days')::interval${syn}
                limit 20000)
     select s.*, coalesce(t.page_types, 0)::int page_types, coalesce(v.max_scroll, 0)::int max_scroll
       from s
       left join (select session_id, count(distinct path_t)::int page_types from bx_session_pages
                   where tenant_id = $1 group by 1) t on t.session_id = s.session_id
       left join (select session_id, max(max_scroll)::int max_scroll from bx_pageviews
                   where tenant_id = $1 group by 1) v on v.session_id = s.session_id`,
    [tenantId, String(days)],
  );
  return rows.map((r) => ({
    session_id: r.session_id,
    converted: r.converted,
    qualified: r.qualified,
    eqi: r.eqi,
    x: [
      r.pages, r.page_types, r.dur_s, r.max_scroll, r.key_actions,
      r.key_reach ?? 0, r.read_depth ?? 0, r.eqi, r.friction_types,
    ],
  }));
}

export type ArchetypeRun = {
  runId: number | null;
  runAt: string;
  nSessions: number;
  nClusters: number;
  nNoise: number;
  eps: number | null;
  ari: number | null;
  silhouette: number | null;
  stable: boolean;
  reason: string | null;
  clusters: {
    label: number;
    draftName: string | null;
    name: string | null;
    approvedAt: string | null;
    nSessions: number;
    convRate: number | null;
    qualifiedRate: number | null;
    eqiMedian: number | null;
    centroid: Record<string, number>;
  }[];
};

/**
 * Refit the clustering. Stores the run whether or not it passes its gate, because an unstable run
 * is a finding about the tenant's traffic, not an error to swallow.
 */
export async function refitArchetypes(
  tenantId: string,
  opts: { days?: number; includeSynthetic?: boolean } = {},
): Promise<ArchetypeRun> {
  const days = Math.min(365, Math.max(7, opts.days ?? 90));
  const vs = await tx([tenantId], (q) => vectors(q, tenantId, days, !!opts.includeSynthetic));
  const now = new Date().toISOString();

  if (vs.length < ARCHETYPE_MIN_SESSIONS) {
    return {
      runId: null, runAt: now, nSessions: vs.length, nClusters: 0, nNoise: vs.length, eps: null, ari: null,
      silhouette: null, stable: false,
      reason: `${vs.length} sessions in ${days} days; needs ${ARCHETYPE_MIN_SESSIONS}`,
      clusters: [],
    };
  }

  const { Z } = standardise(vs.map((v) => v.x));
  const eps = epsFromKnee(Z, ARCHETYPE_MIN_PTS);
  let labels = dbscan(Z, eps, ARCHETYPE_MIN_PTS);

  // Fold under-supported clusters into noise, then renumber so labels are contiguous from 0.
  const counts = new Map<number, number>();
  for (const l of labels) if (l >= 0) counts.set(l, (counts.get(l) ?? 0) + 1);
  const keep = [...counts.entries()].filter(([, n]) => n >= ARCHETYPE_MIN_CLUSTER).map(([l]) => l);
  const renumber = new Map(keep.map((l, i) => [l, i]));
  labels = labels.map((l) => (l >= 0 && renumber.has(l) ? renumber.get(l)! : -1));

  const nClusters = renumber.size;
  const nNoise = labels.filter((l) => l < 0).length;
  const sil = silhouette(Z, labels);

  // Stability against the previous run, on the sessions both runs saw.
  const prev = await tx([tenantId], (q) =>
    q.q<{ session_id: string; label: number }>(
      `select a.session_id, a.label from bx_session_archetype a
        where a.tenant_id = $1 and a.run_id = (select max(run_id) from bx_archetype_runs where tenant_id = $1)`,
      [tenantId],
    ),
  );
  let ari: number | null = null;
  if (prev.length) {
    const prevBy = new Map(prev.map((r) => [r.session_id, r.label]));
    const a: number[] = [], b: number[] = [];
    vs.forEach((v, i) => {
      const p = prevBy.get(v.session_id);
      if (p !== undefined) { a.push(p); b.push(labels[i]); }
    });
    if (a.length >= ARCHETYPE_MIN_CLUSTER) ari = adjustedRandIndex(a, b);
  }

  const reasons: string[] = [];
  if (!nClusters) reasons.push("no cluster reached the support threshold");
  if (ari !== null && ari < ARCHETYPE_MIN_ARI) reasons.push(`ARI ${ari.toFixed(3)} against last run is below ${ARCHETYPE_MIN_ARI}`);
  // A first run has no ARI to check. It is held back too, so a human sees one comparison before
  // archetypes ever reach a client dashboard.
  if (ari === null && nClusters) reasons.push("first run: held back until a second run confirms the clusters are stable");
  const stable = !reasons.length;

  const median = (xs: number[]) => {
    if (!xs.length) return null;
    const s = [...xs].sort((p, r) => p - r);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  const clusters = [...renumber.values()].sort((x, y) => x - y).map((label) => {
    const mine = vs.filter((_, i) => labels[i] === label);
    const centroid: Record<string, number> = {};
    VECTOR.forEach((f, j) => { centroid[f] = mine.reduce((s, v) => s + v.x[j], 0) / mine.length; });
    return {
      label,
      nSessions: mine.length,
      convRate: mine.length ? mine.filter((v) => v.converted).length / mine.length : null,
      qualifiedRate: mine.length ? mine.filter((v) => v.qualified).length / mine.length : null,
      eqiMedian: median(mine.map((v) => v.eqi)),
      centroid,
    };
  });

  const runId = await tx([tenantId], async (q) => {
    const r = await q.one<{ run_id: number }>(
      `insert into bx_archetype_runs (tenant_id, n_sessions, n_clusters, n_noise, eps, min_pts, ari, silhouette, stable, reason)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning run_id`,
      [tenantId, vs.length, nClusters, nNoise, eps, ARCHETYPE_MIN_PTS, ari, sil, stable, reasons.join("; ") || null],
    );
    const id = r!.run_id;
    for (const c of clusters)
      await q.q(
        `insert into bx_archetypes (tenant_id, run_id, label, centroid, n_sessions, conv_rate, qualified_rate, eqi_median)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId, id, c.label, JSON.stringify(c.centroid), c.nSessions, c.convRate, c.qualifiedRate, c.eqiMedian],
      );
    for (let i = 0; i < vs.length; i++) {
      if (labels[i] < 0) continue;
      await q.q(
        `insert into bx_session_archetype (tenant_id, session_id, run_id, label) values ($1,$2,$3,$4)
         on conflict (tenant_id, session_id, run_id) do update set label = excluded.label`,
        [tenantId, vs[i].session_id, id, labels[i]],
      );
    }
    // Keep the last four runs: enough to see stability move, not enough to grow without bound.
    await q.q(
      `delete from bx_archetype_runs where tenant_id = $1
        and run_id not in (select run_id from bx_archetype_runs where tenant_id = $1 order by run_id desc limit 4)`,
      [tenantId],
    );
    await q.q(`delete from bx_archetypes a where a.tenant_id = $1 and not exists (select 1 from bx_archetype_runs r where r.tenant_id = $1 and r.run_id = a.run_id)`, [tenantId]);
    await q.q(`delete from bx_session_archetype a where a.tenant_id = $1 and not exists (select 1 from bx_archetype_runs r where r.tenant_id = $1 and r.run_id = a.run_id)`, [tenantId]);
    return id;
  });

  return {
    runId, runAt: now, nSessions: vs.length, nClusters, nNoise, eps, ari, silhouette: sil, stable,
    reason: reasons.join("; ") || null,
    clusters: clusters.map((c) => ({ ...c, draftName: null, name: null, approvedAt: null })),
  };
}

/** The latest run with its clusters, for the Experience UI and the API. */
export async function latestArchetypes(tenantId: string): Promise<ArchetypeRun | null> {
  return tx([tenantId], async (q) => {
    const run = await q.one<{
      run_id: number; run_at: string; n_sessions: number; n_clusters: number; n_noise: number; eps: number | null;
      ari: number | null; silhouette: number | null; stable: boolean; reason: string | null;
    }>(
      `select run_id, run_at, n_sessions, n_clusters, n_noise, eps, ari, silhouette, stable, reason
         from bx_archetype_runs where tenant_id = $1 order by run_id desc limit 1`,
      [tenantId],
    );
    if (!run) return null;
    const cs = await q.q<{
      label: number; draft_name: string | null; name: string | null; approved_at: string | null; n_sessions: number;
      conv_rate: number | null; qualified_rate: number | null; eqi_median: number | null; centroid: Record<string, number>;
    }>(
      `select label, draft_name, name, approved_at, n_sessions, conv_rate, qualified_rate, eqi_median, centroid
         from bx_archetypes where tenant_id = $1 and run_id = $2 order by n_sessions desc`,
      [tenantId, run.run_id],
    );
    return {
      runId: run.run_id,
      runAt: run.run_at,
      nSessions: run.n_sessions,
      nClusters: run.n_clusters,
      nNoise: run.n_noise,
      eps: run.eps,
      ari: run.ari,
      silhouette: run.silhouette,
      stable: run.stable,
      reason: run.reason,
      clusters: cs.map((c) => ({
        label: c.label,
        draftName: c.draft_name,
        name: c.name,
        approvedAt: c.approved_at,
        nSessions: c.n_sessions,
        convRate: c.conv_rate,
        qualifiedRate: c.qualified_rate,
        eqiMedian: c.eqi_median,
        centroid: c.centroid,
      })),
    };
  });
}

/**
 * Ask the LLM to draft a name per cluster from the centroid alone. The prompt carries only
 * aggregate numbers — no session ids, no raw events — and runLLM's own guard enforces that. A
 * failure here is not fatal: the clusters keep their numbers and a strategist can name them by hand.
 */
export async function draftArchetypeNames(tenantId: string, runId: number) {
  const run = await latestArchetypes(tenantId);
  if (!run || run.runId !== runId || !run.clusters.length) return { drafted: 0, reason: "no clusters to name" };

  const summary = run.clusters.map((c) => ({
    cluster: c.label,
    sessions: c.nSessions,
    conversion_rate: c.convRate === null ? null : Number(c.convRate.toFixed(4)),
    qualified_rate: c.qualifiedRate === null ? null : Number(c.qualifiedRate.toFixed(4)),
    eqi_median: c.eqiMedian === null ? null : Number(c.eqiMedian.toFixed(1)),
    averages: Object.fromEntries(Object.entries(c.centroid).map(([k, v]) => [VECTOR_LABEL[k as (typeof VECTOR)[number]] ?? k, Number(v.toFixed(2))])),
  }));

  try {
    const res = await runLLM({
      tenantId,
      task: "segment_naming",
      json: true,
      maxTokens: 1200,
      system:
        "You name clusters of website sessions for a marketing analyst. Each cluster is described only by averages. " +
        "Give each a short, plain, descriptive name (2–4 words) that a client would understand, based strictly on the numbers given. " +
        "Never invent a motive, a demographic or an intent the numbers do not show. Prefer 'Deep readers, no enquiry' over 'Bargain hunters'.",
      prompt:
        `Clusters:\n${JSON.stringify(summary, null, 2)}\n\n` +
        `Return {"names":[{"cluster":<number>,"name":"<2-4 words>","basis":"<the figures that justify it>"}]}`,
    });
    const parsed = (res.json ?? parseJson(res.text)) as { names?: { cluster: number; name: string }[] } | null;
    const names = parsed?.names ?? [];
    let drafted = 0;
    await tx([tenantId], async (q) => {
      for (const n of names) {
        if (typeof n?.cluster !== "number" || typeof n?.name !== "string") continue;
        const clean = n.name.trim().slice(0, 60);
        if (!clean) continue;
        await q.q(`update bx_archetypes set draft_name = $3 where tenant_id = $1 and run_id = $2 and label = $4`, [tenantId, runId, clean, n.cluster]);
        drafted++;
      }
    });
    return { drafted, reason: null as string | null, model: res.model };
  } catch (e) {
    if (e instanceof LLMUnavailable) return { drafted: 0, reason: e.message };
    return { drafted: 0, reason: e instanceof Error ? e.message : "naming failed" };
  }
}

/**
 * A strategist approves (or rewrites) a draft. Only after this does a name appear anywhere, and the
 * approving user is recorded — the spec asks for a human in this loop, so we keep the evidence.
 */
export async function approveArchetype(tenantId: string, runId: number, label: number, name: string, userId: string) {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new Error("A name is required");
  return tx([tenantId], async (q) => {
    const r = await q.q(
      `update bx_archetypes set name = $3, approved_by = $4, approved_at = now()
        where tenant_id = $1 and run_id = $2 and label = $5 returning label`,
      [tenantId, runId, clean, userId, label],
    );
    return r.length > 0;
  });
}
