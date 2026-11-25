import { z } from "zod";
import { body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { ask, isAnswering } from "@/server/aiq/ask";
import { ensureIndex, indexStatus } from "@/server/aiq/index";
import { llmStatus, TASKS } from "@/server/llm";

type Msg = { id: string; question: string; status: string; steps: { at: string; msg: string }[]; answer: string | null; detail: unknown; error: string | null; cost_usd: number | null; ms: number | null; created_at: string };

/** The AIQ page: threads, the open conversation, and the state of the knowledge base behind it. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = query(req);
  const c = await activeCampaign(auth.tenantId, p.c);
  await ensureIndex(auth.tenantId, c);
  const [threads, kb, llm] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<{ id: string; title: string; updated_at: string; n: number }>(`select t.id, t.title, t.updated_at, (select count(*)::int from aiq_messages m where m.thread_id = t.id) n from aiq_threads t where t.campaign_id = $1 order by t.updated_at desc limit 40`, [c.id])),
    indexStatus(auth.tenantId, c.id), llmStatus(auth.tenantId),
  ]);
  const threadId = p.t && threads.some((t) => t.id === p.t) ? p.t : null;
  let messages = threadId ? await tx([auth.tenantId], (q) => q.q<Msg>(`select id, question, status, steps, answer, detail, error, cost_usd, ms, created_at from aiq_messages where thread_id = $1 order by created_at`, [threadId])) : [];
  // A question left "running" by a restart is not being answered any more.
  const dead = messages.filter((m) => m.status === "running" && !isAnswering(m.id));
  if (dead.length) {
    await tx([auth.tenantId], (q) => q.q(`update aiq_messages set status = 'error', error = 'Interrupted — ask it again.', finished_at = now() where id = any($1::uuid[])`, [dead.map((m) => m.id)]));
    messages = messages.map((m) => (dead.includes(m) ? { ...m, status: "error", error: "Interrupted — ask it again." } : m));
  }
  const m = kb.state?.model as { status?: string; reg?: { holdout_accuracy?: number; status?: string }; clf?: { holdout_accuracy?: number; status?: string } } | null;
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, currency: c.budget?.currency || "INR", competitors: c.competitors.map((x) => x.name).slice(0, 4) },
    threads, thread: threadId, messages, llm,
    kb: { passages: kb.state?.chunks ?? 0, built_at: kb.state?.built_at ?? null, by_source: kb.by_source,
      model: m ? { status: m.status ?? null, trained_at: kb.state?.model_at ?? null, reg: m.reg?.holdout_accuracy ?? null, clf: m.clf?.holdout_accuracy ?? null } : null },
    routes: { planner: TASKS.aiq_plan.model, answer: TASKS.aiq_answer.model, check: TASKS.aiq_verify.model },
  };
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), threadId: z.string().uuid().nullable().optional(), question: z.string().trim().min(3, "Ask a question").max(4000) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (input.threadId) {
    const busy = await tx([auth.tenantId], (q) => q.q<{ id: string }>(`select id from aiq_messages where thread_id = $1 and status = 'running'`, [input.threadId]));
    if (busy.some((m) => isAnswering(m.id))) throw conflict("AIQ is still answering the last question", "Wait for it to finish, or start a new conversation.");
  }
  return ask(auth.tenantId, c, input.threadId ?? null, input.question, auth.email ?? null);
}, { min: "analyst" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c"));
  await tx([auth.tenantId], (q) => q.q(`delete from aiq_threads where id = $1 and campaign_id = $2`, [req.nextUrl.searchParams.get("t"), c.id]));
  return { ok: true };
}, { min: "analyst" });
