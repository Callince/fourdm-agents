import { z } from "zod";
import { bad, body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { planItems } from "@/server/plan";
import { summarise } from "@/server/plan-edit";
import { clearReviews, createReview, decideReview, listReviews } from "@/server/review";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { llmStatus, TASKS } from "@/server/llm";
import { audit } from "@/server/audit";

/** The review space: every round of remarks, what the rebuild did about each requirement, and whether a rebuild is running. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [reviews, run, llm] = await Promise.all([
    listReviews(auth.tenantId, c.id),
    tx([auth.tenantId], (q) => q.one<{ status: string; error: string | null; model: string | null; mode: string | null; log: { at: string; msg: string }[] }>(`select status, error, model, mode, log from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id])),
    llmStatus(auth.tenantId),
  ]);
  const building = isBuilding(c.id);
  return {
    building, llm, house_model: TASKS.architect.model,
    architect: run ? { status: run.status, error: run.error, model: run.model, mode: run.mode, log: (run.log ?? []).slice(-12) } : null,
    // A round left "running" by a rebuild that is no longer running did not finish.
    reviews: reviews.map((r) => ({ ...r, status: r.status === "running" && !building ? "error" : r.status, result: r.result ? { ...(r.result as Record<string, unknown>), proposal: undefined } : null })),
  };
});

/** Save the remarks and rebuild the plan against them — the architect step, at its place in the chain. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), remarks: z.string().max(6000).default(""), deviations: z.string().max(6000).default(""), must_adhere: z.string().max(6000).default("") }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (!`${input.remarks}${input.deviations}${input.must_adhere}`.trim()) throw bad("Write at least one remark before rebuilding");
  if (isBuilding(c.id)) throw conflict("The plan is being built right now", "Wait for it to finish, then send the review.");
  const items = await planItems(auth.tenantId, c.id);
  if (!items.length) throw conflict("There is no plan to review yet", "Run the campaign builder first.");
  const arch = await tx([auth.tenantId], (q) => q.one<{ output: { totals?: { target?: number | null; target_name?: string | null } } | null; mode: string | null }>(`select output, mode from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id]));
  const t = arch?.output?.totals ?? {};
  const s = summarise(items, { value: t.target ?? null, name: t.target_name ?? null }, c.budget?.total ?? 0, c.sales_conversion_pct);
  const before = {
    totals: s.totals, by_stage: s.by_stage, by_platform: s.by_platform, mode: arch?.mode ?? null,
    lines: items.map((i) => ({ campaign_name: i.campaign_name, platform: i.platform, medium: i.medium, funnel_stage: i.funnel_stage, budget: i.budget, share: Math.round(i.share * 1000) / 1000, cpl: i.cpl, est_leads: i.est_leads, audience: i.audience.slice(0, 200), edited_by_user: i.base_budget != null })),
  };
  const r = await createReview(auth.tenantId, c.id, input, before, auth.email ?? null);
  const b = await startBuild(auth.tenantId, c.id, { only: "architect" });
  if (!b.started) throw conflict("The plan is being built right now", "Wait for it to finish, then send the review.");
  await audit(null, auth, auth.tenantId, "plan.review", r.id, { round: r.round });
  return { ok: true, round: r.round };
}, { min: "analyst" });

/** The user's decision on a rebuilt plan: apply it (it becomes the plan) or keep the plan they had. */
export const PATCH = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), id: z.string().uuid(), apply: z.boolean() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (isBuilding(c.id)) throw conflict("The plan is being built right now", "Wait for it to finish.");
  if (!(await decideReview(auth.tenantId, c.id, input.id, input.apply))) throw conflict("This rebuilt plan is no longer waiting for a decision", "Reload the page.");
  await audit(null, auth, auth.tenantId, input.apply ? "plan.review.apply" : "plan.review.discard", input.id, {});
  return { ok: true };
}, { min: "analyst" });

/** Clear every round of remarks. The plan is left as it is; the next rebuild is unconstrained again. */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, req.nextUrl.searchParams.get("c"));
  if (isBuilding(c.id)) throw conflict("The plan is being built right now", "Wait for it to finish.");
  await clearReviews(auth.tenantId, c.id);
  return { ok: true };
}, { min: "analyst" });
