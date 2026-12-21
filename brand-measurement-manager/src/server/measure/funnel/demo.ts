import "server-only";
import { sysOne } from "@/server/db";
import { runPy } from "@/server/py";
import { addSegments } from "./plan";
import type { SegmentInput } from "./types";

/**
 * The demo brand's audience plan: nine planned segments (python: funnelfill_demo_plan, derived from bmm.demoworld).
 * One is nearly filled, one barely touched, one has no available size yet (an honest gap), the Google search segments
 * overlap (flagged), and one campaign is deliberately left out of the plan so it shows as unplanned delivery.
 * Only ever written for a demo brief; running it again replaces the demo plan.
 */
export async function seedFunnelDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await sysOne<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1 and tenant_id = $2`, [campaignId, tenantId]);
  if (!c?.is_demo) return;
  const { segments } = await runPy<{ segments: SegmentInput[] }>("funnelfill_demo_plan", {}, { timeoutMs: 30_000 });
  await addSegments(tenantId, campaignId, segments.map((s) => ({ ...s, origin: "demo" as const })), { replace: true });
}
