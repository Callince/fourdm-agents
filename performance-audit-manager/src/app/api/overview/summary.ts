import "server-only";
import { tx, sysOne } from "@/server/db";
import { listCampaigns } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { AGENT_META, AGENT_ORDER, type AgentKey, type Gate } from "@/server/agents/types";
import { demoSeedStatus } from "@/server/demo";
import { windowDays } from "@/lib/audit";

/**
 * The overview of the active brand: its audits with where each one stands, the headline Performance Audit Score once the
 * indices stage (S5) has finished, the verdict counts from the forensics stage (S6), connections, row counts and the demo
 * brand's state. Every figure is read from what the stages stored — nothing is computed or defaulted here; a value that
 * does not exist yet is `null`.
 */
export type Who = { agencyId: string; tenantId: string | null; role: string; tenants: { id: string; name: string; isDemo: boolean }[] };

const VERDICT_KEYS = ["scale", "fix", "stop", "insufficient"] as const;
type VerdictKey = (typeof VERDICT_KEYS)[number];
type RunRow = { campaign_id: string; agent: string; status: string; gate: Gate | null; score: unknown; verdicts: unknown };
type LastRun = { started_at?: string; finished_at?: string; spent_usd?: number; estimate_usd?: number; cap_usd?: number; partial?: boolean; depth?: string };
const numOrNull = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);

/** Is the demo brand there, and has its data been loaded? */
async function demoState(who: Who) {
  const job = demoSeedStatus(who.agencyId);
  const t = who.tenants.find((x) => x.isDemo) ?? null;
  let adRows: number | null = null;
  if (t) adRows = (await tx([t.id], (q) => q.one<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1`, [t.id])).catch(() => null))?.n ?? null;
  const state: "running" | "error" | "ready" | "empty" | "none" = job?.state === "running" ? "running" : job?.state === "error" ? "error" : t ? (adRows ? "ready" : "empty") : "none";
  return { state, step: job?.state === "running" ? job.step : null, error: job?.state === "error" ? job.error ?? "The demo brand could not be loaded." : null,
    tenant_id: t?.id ?? null, name: t?.name ?? null, ad_rows: adRows, active: !!t && t.id === who.tenantId, can_load: who.role === "agency_admin" };
}

export async function overviewFor(who: Who) {
  const demo = await demoState(who);
  const llmOff = process.env.PAM_LLM === "off";
  // A new workspace has no brand yet: the start state, not an error.
  if (!who.tenantId)
    return { brand: null, llm: { off: llmOff, openrouter: false, anthropic: false }, demo, stages_total: AGENT_ORDER.length,
      data: { ad_rows: 0, ga4_rows: 0, gsc_rows: 0, crm_leads: 0 }, connections: { ready: 0, total: 0, list: [] as { key: string; label: string; status: string }[], error: null as string | null }, audits: [] };
  const t = who.tenantId;
  let connError: string | null = null;
  const [campaigns, runs, exportsBy, counts, connections, llm, tenant] = await Promise.all([
    listCampaigns(t),
    tx([t], (q) => q.q<RunRow>(
      `select campaign_id, agent, status, gate,
              case when agent = 'indices' and status = 'done' then output->'score' end score,
              case when agent = 'forensics' and status = 'done' then jsonb_path_query_array(output, '$.campaigns[*].verdict') end verdicts
         from agent_runs where tenant_id = $1`, [t])),
    tx([t], (q) => q.q<{ campaign_id: string; n: number }>(`select campaign_id, count(*)::int n from exports where tenant_id = $1 group by 1`, [t])).catch(() => []),
    tx([t], (q) => q.one<{ ad_rows: number; ga4_rows: number; gsc_rows: number; crm_leads: number }>(
      `select (select count(*)::int from ad_rows where tenant_id = $1) ad_rows, (select count(*)::int from ga4_rows where tenant_id = $1) ga4_rows,
              (select count(*)::int from gsc_rows where tenant_id = $1) gsc_rows, (select count(*)::int from crm_leads where tenant_id = $1) crm_leads`, [t])),
    import("@/server/connect").then((m) => m.connectionSummary(t)).catch((e) => { connError = (e as Error).message; return [] as { key: string; label: string; status: string }[]; }),
    import("@/server/llm").then((m) => m.llmStatus(t)).catch(() => ({ off: llmOff, openrouter: false, anthropic: false })),
    sysOne<{ name: string; is_demo: boolean }>(`select name, is_demo from tenants where id = $1`, [t]),
  ]);
  const byCampaign = new Map<string, RunRow[]>();
  for (const r of runs) byCampaign.set(r.campaign_id, [...(byCampaign.get(r.campaign_id) ?? []), r]);
  const exportsN = new Map(exportsBy.map((x) => [x.campaign_id, x.n]));

  const audits = campaigns.map((c) => {
    const rows = (byCampaign.get(c.id) ?? []).filter((r) => (AGENT_ORDER as readonly string[]).includes(r.agent));
    const n = (s: string) => rows.filter((r) => r.status === s).length;
    const gates = { passed: 0, flagged: 0, failed: 0, overridden: 0 };
    for (const r of rows) {
      const g = r.gate;
      if (!g || typeof g !== "object") continue;
      if (g.overridden) gates.overridden++;
      else if (g.passed) gates.passed++;
      else if (g.hard) gates.failed++;
      else gates.flagged++;
    }
    // The headline score: the indices stage's own `output.score`, only once that stage is done.
    const sc = rows.find((r) => r.agent === "indices")?.score as { value?: unknown; objective_type?: unknown } | null | undefined;
    const scoreValue = sc && typeof sc === "object" ? numOrNull(sc.value) : null;
    const score = scoreValue == null ? null : { value: scoreValue, objective_type: typeof sc!.objective_type === "string" ? sc!.objective_type : c.objective_type };
    // Verdict counts: the forensics stage's `output.campaigns[].verdict`, only once that stage is done.
    const vr = rows.find((r) => r.agent === "forensics");
    let verdicts: (Record<VerdictKey, number> & { total: number }) | null = null;
    if (vr && vr.status === "done" && Array.isArray(vr.verdicts)) {
      verdicts = { scale: 0, fix: 0, stop: 0, insufficient: 0, total: vr.verdicts.length };
      for (const v of vr.verdicts) if ((VERDICT_KEYS as readonly string[]).includes(v as string)) verdicts[v as VerdictKey]++;
    }
    const rs = c.run_state as { state?: string; stage?: string; gate?: Gate | null; remaining?: string[]; reason?: string } | null;
    const stage = rs?.stage && rs.stage in AGENT_META ? AGENT_META[rs.stage as AgentKey] : null;
    const lr = c.last_run as LastRun | null;
    return {
      id: c.id, name: c.name, status: c.status, is_demo: c.is_demo, objective_type: c.objective_type, objective: c.objective, audit_question: c.audit_question,
      start_date: c.start_date, end_date: c.end_date, days: windowDays(c), depth: c.depth, cost_cap_usd: c.cost_cap_usd, competitors: c.competitors.length, updated_at: c.updated_at,
      building: isBuilding(c.id),
      run_state: rs?.state ? { state: rs.state, stage: rs.stage ?? null, stage_code: stage?.code ?? null, stage_label: stage?.label ?? null, gate_name: rs.gate?.name ?? stage?.gate ?? null, reason: rs.gate?.reason ?? null, why: rs.reason ?? null, remaining: rs.remaining?.length ?? 0 } : null,
      stages: { done: n("done"), failed: n("error"), gate_failed: n("gate_failed"), blocked: n("blocked"), stopped: n("stopped"), running: n("running") + n("queued") },
      gates,
      last_run: lr && (lr.started_at || lr.finished_at) ? { started_at: lr.started_at ?? null, finished_at: lr.finished_at ?? null, spent_usd: lr.finished_at ? numOrNull(lr.spent_usd) : null, estimate_usd: numOrNull(lr.estimate_usd), cap_usd: numOrNull(lr.cap_usd), partial: lr.finished_at ? !!lr.partial : null, depth: lr.depth ?? null } : null,
      score, score_ran: rows.some((r) => r.agent === "indices" && r.status === "done"), verdicts, exports: exportsN.get(c.id) ?? 0,
    };
  });

  return {
    brand: tenant, llm, demo, stages_total: AGENT_ORDER.length, data: counts ?? { ad_rows: 0, ga4_rows: 0, gsc_rows: 0, crm_leads: 0 },
    connections: { ready: connections.filter((x) => x.status === "ready").length, total: connections.length, list: connections.map((x) => ({ key: x.key, label: x.label, status: x.status })), error: connError },
    audits,
  };
}
export type OverviewPayload = Awaited<ReturnType<typeof overviewFor>>;
