import "server-only";
import { tx } from "@/server/db";
import type { TaskKey } from "@/server/llm";
import { BY_KEY, computeInternal, enrich } from "@/server/assessments/registry";
import { dayLabel, minConf } from "@/server/assessments/helpers";
import type { AssessmentParams, AssessmentResult, Confidence } from "@/server/assessments/types";
import { narrate, rulesNarrative } from "./narrate";
import { routeQuestion } from "./route-question";
import { verifyNarrative } from "./verify";

/**
 * Research job runner. POST creates a queued row; the job runs in-process:
 *   plan (questions only) → compute rollup facts (tx) → market data (no tx) → model (no tx) → verify numbers.
 * Each step's status is written to research_jobs.steps so the UI can show live progress.
 */

export type StepKey = "plan" | "rollups" | "market" | "model" | "verify";
type Step = { key: StepKey; label: string; status: "pending" | "running" | "done" | "skipped" | "failed"; detail?: string; ms?: number };
export type Override = { provider: "openrouter" | "anthropic"; model: string };

const g = globalThis as unknown as { __apResearchRunning?: Set<string> };
const running = (g.__apResearchRunning ??= new Set());

export async function createJob(o: { tenantId: string; userId: string | null; assessment?: string; question?: string; params: AssessmentParams; override?: Override }) {
  const a = o.assessment ? BY_KEY.get(o.assessment) : null;
  const steps: Step[] = [
    ...(o.question && !a ? [{ key: "plan" as const, label: "Planning the research", status: "pending" as const }] : []),
    { key: "rollups", label: "Computing rollups", status: "pending" },
    { key: "market", label: "Market data", status: "pending" },
    { key: "model", label: "Writing the narrative", status: "pending" },
    { key: "verify", label: "Verifying numbers", status: "pending" },
  ];
  const title = a ? a.name : (o.question ?? "Research").slice(0, 140);
  const row = await tx([o.tenantId], (q) =>
    q.one<{ id: string }>(
      `insert into research_jobs (tenant_id, assessment, question, params, status, steps, title, override, created_by)
       values ($1,$2,$3,$4,'queued',$5,$6,$7,$8) returning id`,
      [o.tenantId, a ? a.key : "deep_research", o.question ?? a?.question ?? null, JSON.stringify(o.params), JSON.stringify(steps), title, o.override ? JSON.stringify(o.override) : null, o.userId],
    ),
  );
  const id = row!.id;
  setTimeout(() => void runJob(o.tenantId, id).catch((e) => console.error("[research] job crashed", id, e)), 0);
  return { id };
}

async function load(tenantId: string, id: string) {
  return tx([tenantId], (q) =>
    q.one<{ assessment: string; question: string | null; params: AssessmentParams; steps: Step[]; override: Override | null; title: string }>(
      `select assessment, question, params, steps, override, title from research_jobs where id = $1`,
      [id],
    ),
  );
}

export async function runJob(tenantId: string, id: string) {
  if (running.has(id)) return;
  running.add(id);
  const t0 = Date.now();
  try {
    const job = await load(tenantId, id);
    if (!job) return;
    let steps = job.steps;
    const save = async (patch: Record<string, unknown>) => {
      const cols = Object.keys(patch);
      await tx([tenantId], (q) =>
        q.q(
          `update research_jobs set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() where id = $1`,
          [id, ...cols.map((c) => { const v = patch[c]; return v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v; })],
        ),
      );
    };
    const step = async (key: StepKey, s: Partial<Step>) => {
      steps = steps.map((x) => (x.key === key ? { ...x, ...s } : x));
      await save({ steps });
    };
    const alive = async () => !!(await tx([tenantId], (q) => q.one(`select 1 from research_jobs where id = $1`, [id])));

    await save({ status: "running" });
    const params = job.params;
    const deep = job.assessment === "deep_research";
    let keys: string[] = deep ? [] : [job.assessment];
    let routeCost = 0;
    let planNote = "";

    if (deep) {
      const ts = Date.now();
      await step("plan", { status: "running" });
      const r = await routeQuestion(tenantId, job.question ?? "");
      keys = r.keys;
      if (r.focus) params.focus = r.focus;
      routeCost = r.llm?.costUsd ?? 0;
      planNote = r.reason;
      await step("plan", { status: "done", detail: `${keys.map((k) => BY_KEY.get(k)!.name).join(" · ")}${r.focus ? ` · focus: ${r.focus.city ?? r.focus.region}` : ""} — ${r.reason}`, ms: Date.now() - ts });
      await save({ params });
    }

    // 1 ── rollup facts, one short tx per assessment
    let ts = Date.now();
    await step("rollups", { status: "running", detail: `${keys.length} assessment${keys.length > 1 ? "s" : ""}` });
    const parts: { key: string; name: string; result: AssessmentResult }[] = [];
    for (const k of keys) parts.push({ key: k, name: BY_KEY.get(k)!.name, result: await computeInternal(tenantId, k, params) });
    await step("rollups", { status: "done", detail: `${parts.reduce((s, p) => s + p.result.facts.length, 0)} facts computed`, ms: Date.now() - ts });

    // 2 ── market data, outside any tx
    ts = Date.now();
    const needs = parts.filter((p) => BY_KEY.get(p.key)!.enrich);
    if (!needs.length) await step("market", { status: "skipped", detail: "Not needed for this analysis" });
    else {
      await step("market", { status: "running" });
      for (const p of needs) p.result = await enrich(tenantId, p.key, params, p.result);
      const gaps = needs.flatMap((p) => p.result.caveats.filter((c) => /not included|failed/i.test(c)));
      await step("market", { status: gaps.length ? "failed" : "done", detail: gaps.length ? "Gap recorded as a caveat" : "Market data added", ms: Date.now() - ts });
    }

    const merged = merge(parts);
    const task: TaskKey = deep ? "deep_research" : BY_KEY.get(keys[0])!.task;
    const period = `${dayLabel(params.from)} – ${dayLabel(params.to)}${params.compareFrom && params.compareTo ? ` (compared with ${dayLabel(params.compareFrom)} – ${dayLabel(params.compareTo)})` : ""}`;
    await save({ facts: merged.result.facts, charts: merged.result.charts, kpis: merged.result.kpis, caveats: merged.result.caveats, next_steps: merged.result.next, parts: parts.map((p) => ({ key: p.key, name: p.name, confidence: p.result.confidence })) });
    if (!(await alive())) return;

    // 3 ── model (or rules)
    ts = Date.now();
    await step("model", { status: "running" });
    const a = deep ? null : BY_KEY.get(keys[0])!;
    const n = await narrate({
      tenantId,
      task,
      deep,
      question: job.question ?? a?.question ?? job.title,
      title: deep ? `Deep Research across ${parts.map((p) => p.name).join(", ")}` : a!.name,
      method: deep ? `${planNote} ${parts.map((p) => `${p.name}: ${BY_KEY.get(p.key)!.method}`).join(" ")}` : a!.method,
      period,
      result: merged.result,
      override: job.override ?? undefined,
      rules: () => rulesNarrative({ title: job.title, result: merged.result, sections: deep ? merged.sections : undefined, question: job.question ?? undefined }),
    });
    await step("model", {
      status: n.llmError ? "failed" : "done",
      detail: n.narratedBy === "llm" ? `${n.llm!.provider} · ${n.llm!.model}` : n.llmError ? `Model failed — rule-based summary used: ${n.llmError}` : `Rule-based summary (${n.unavailable?.message ?? "no model key"})`,
      ms: Date.now() - ts,
    });

    // 4 ── verify numbers against the facts table
    ts = Date.now();
    await step("verify", { status: "running" });
    const v = verifyNarrative(n.narrative, merged.result.facts, [period, ...merged.result.caveats, ...merged.result.next]);
    await step("verify", { status: "done", detail: `${v.checked} numbers checked · ${v.unverified ? `${v.unverified} unverified` : "all match the facts"}${v.unknownRefs.length ? ` · ${v.unknownRefs.length} unknown citation${v.unknownRefs.length > 1 ? "s" : ""}` : ""}`, ms: Date.now() - ts });

    await save({
      status: "done",
      narrative: n.narrative,
      narrated_by: n.narratedBy,
      citations: v.citations,
      verification: { checked: v.checked, unverified: v.unverified, cited: v.cited, unknownRefs: v.unknownRefs },
      confidence: n.confidence,
      provider: n.llm?.provider ?? null,
      model: n.llm?.model ?? null,
      tokens_in: n.llm?.tokensIn ?? null,
      tokens_out: n.llm?.tokensOut ?? null,
      cost_usd: n.llm ? (n.llm.costUsd ?? 0) + routeCost : routeCost || null,
      duration_ms: Date.now() - t0,
      error: n.llmError ? `AI narration failed: ${n.llmError}` : null,
      finished_at: new Date().toISOString(),
    });
  } catch (e) {
    const msg = (e as Error).message || "Research failed";
    await tx([tenantId], (q) =>
      q.q(
        `update research_jobs set status = 'failed', error = $2, duration_ms = $3, finished_at = now(), updated_at = now(),
                steps = (select coalesce(jsonb_agg(case when s->>'status' in ('running','pending') then s || '{"status":"failed"}'::jsonb else s end), '[]'::jsonb) from jsonb_array_elements(steps) s)
          where id = $1`,
        [id, msg.slice(0, 1000), Date.now() - t0],
      ),
    ).catch(() => {});
  } finally {
    running.delete(id);
  }
}

/** Combine several assessments into one result with globally renumbered fact ids. */
export function merge(parts: { key: string; name: string; result: AssessmentResult }[]) {
  if (parts.length === 1) return { result: parts[0].result, sections: [{ name: parts[0].name, highlights: parts[0].result.highlights }] };
  let n = 1;
  const facts: AssessmentResult["facts"] = [];
  const sections: { name: string; highlights: string[] }[] = [];
  const out: AssessmentResult = { facts, charts: [], kpis: [], caveats: [], highlights: [], next: [], confidence: "high" };
  let conf: Confidence = "high";
  for (const p of parts) {
    const map = new Map<string, string>();
    for (const f of p.result.facts) {
      const id = `F${n++}`;
      map.set(f.id, id);
      facts.push({ ...f, id, label: `${p.name} · ${f.label}` });
    }
    const re = (s: string) => s.replace(/\[F(\d+)\]/g, (m, d) => `[${map.get(`F${d}`) ?? `F${d}`}]`);
    const hl = p.result.highlights.map(re);
    sections.push({ name: p.name, highlights: hl });
    out.highlights.push(...hl);
    out.charts.push(...p.result.charts.slice(0, 3).map((c) => ({ ...c, subtitle: c.subtitle ? `${p.name} · ${c.subtitle}` : p.name })));
    out.kpis.push(...p.result.kpis.slice(0, 2).map((k) => ({ ...k, factId: k.factId ? map.get(k.factId) : undefined })));
    out.caveats.push(...p.result.caveats.map((c) => (parts.length > 1 ? `${p.name}: ${c}` : c)));
    out.next.push(...p.result.next);
    conf = minConf(conf, p.result.confidence);
  }
  out.confidence = conf;
  out.next = [...new Set(out.next)];
  return { result: out, sections };
}

const LIST_COLS = `id, assessment, question, title, status, confidence, narrated_by, provider, model, cost_usd, duration_ms, created_at, finished_at, error`;

export async function listJobs(tenantId: string, limit = 40) {
  return tx([tenantId], async (q) => {
    // Jobs orphaned by a restart never finish; close them so the UI doesn't spin forever.
    const live = [...running];
    await q.q(
      `update research_jobs set status = 'failed', error = 'Interrupted — the server restarted while this was running. Run it again.', finished_at = now()
        where tenant_id = $1 and status in ('queued','running') and updated_at < now() - interval '10 minutes' and not (id::text = any($2::text[]))`,
      [tenantId, live],
    );
    return q.q(`select ${LIST_COLS} from research_jobs where tenant_id = $1 order by created_at desc limit $2`, [tenantId, limit]);
  });
}

export async function getJob(tenantId: string, id: string) {
  return tx([tenantId], (q) =>
    q.one(
      `select ${LIST_COLS}, params, facts, charts, kpis, caveats, next_steps, steps, parts, narrative, citations, verification, tokens_in, tokens_out, override
         from research_jobs where id = $1 and tenant_id = $2`,
      [id, tenantId],
    ),
  );
}

export async function deleteJob(tenantId: string, id: string) {
  return tx([tenantId], async (q) => (await q.q<{ id: string }>(`delete from research_jobs where id = $1 and tenant_id = $2 returning id`, [id, tenantId])).length > 0);
}
