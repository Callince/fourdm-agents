import { z } from "zod";
import { bad, body, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { addSegments, deleteSegment, listPlan, reorderPlan, SegmentPatchSchema, SegmentSchema, updateSegment } from "@/server/measure/funnel/plan";
import type { SegmentInput } from "@/server/measure/funnel/types";

const campaignOf = async (tenantId: string, req: { nextUrl: URL }) => (await activeCampaign(tenantId, req.nextUrl.searchParams.get("c"))).id;

/** The planned audience segments of the brief, in plan order. */
export const GET = tenantRoute(async ({ auth, req }) => ({ segments: await listPlan(auth.tenantId, await campaignOf(auth.tenantId, req)) }));

const Add = z.object({ segments: z.array(SegmentSchema).min(1).max(200).optional(), segment: SegmentSchema.optional(), replace: z.boolean().optional() });
/** Add one segment or several (from a suggestion or an import). `replace: true` swaps the whole plan. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Add);
  const segments = (input.segments ?? (input.segment ? [input.segment] : [])) as SegmentInput[];
  if (!segments.length) throw bad("Send a segment to add");
  return { segments: await addSegments(auth.tenantId, await campaignOf(auth.tenantId, req), segments, { replace: input.replace }) };
}, { min: "analyst" });

const Put = z.object({ id: z.string().uuid().optional(), patch: SegmentPatchSchema.optional(), order: z.array(z.string().uuid()).max(400).optional() });
/** Edit a segment (`id` + `patch`) or put the plan in a new order (`order`: every id, first to last). */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Put);
  const c = await campaignOf(auth.tenantId, req);
  if (input.order) return { segments: await reorderPlan(auth.tenantId, c, input.order) };
  if (!input.id || !input.patch) throw bad("Send the segment id and what to change");
  await updateSegment(auth.tenantId, c, input.id, input.patch as Partial<SegmentInput>);
  return { segments: await listPlan(auth.tenantId, c) };
}, { min: "analyst" });

/** Remove a segment: ?id= */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !z.string().uuid().safeParse(id).success) throw bad("Say which segment to delete");
  const c = await campaignOf(auth.tenantId, req);
  await deleteSegment(auth.tenantId, c, id);
  return { segments: await listPlan(auth.tenantId, c) };
}, { min: "analyst" });
