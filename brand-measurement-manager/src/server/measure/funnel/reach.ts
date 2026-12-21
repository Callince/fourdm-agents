import "server-only";
import { tx } from "@/server/db";
import type { Period } from "@/lib/measure";

type PullExactReach = (tenantId: string, period: { from: string; to: string }, opts?: { levels?: ("account" | "campaign" | "adset")[] }) => Promise<{ rows: number; platforms: string[]; messages: string[] }>;
export type ExactReach = { available: boolean; rows: number; platforms: string[]; messages: string[]; message: string };

/**
 * Ask the ad platforms for reach de-duplicated over exactly these dates (campaign and ad-set level), so an estimate
 * becomes an observed figure. The connector lives in another module (`@/server/connect/extra/reach`); when it is not
 * installed, or the platform refuses, this says so instead of failing.
 */
export async function exactReach(tenantId: string, period: Period): Promise<ExactReach> {
  let pull: PullExactReach | undefined;
  try {
    const mod = (await import("@/server/connect/extra/reach")) as { pullExactReach?: PullExactReach };
    pull = mod.pullExactReach;
  } catch { pull = undefined; }
  if (typeof pull !== "function")
    return { available: false, rows: 0, platforms: [], messages: [], message: "Exact reach for custom dates cannot be pulled in this installation yet. The figures stay as estimates with their range." };
  try {
    const r = await pull(tenantId, { from: period.from, to: period.to }, { levels: ["campaign", "adset"] });
    // New reach rows change the answer without touching anything dataVersion() reads: drop this brand's cached fills.
    await tx([tenantId], (q) => q.q(`delete from measure_cache where tenant_id = $1 and module = 'funnel'`, [tenantId])).catch(() => {});
    return { available: true, rows: r.rows, platforms: r.platforms ?? [], messages: r.messages ?? [],
      message: r.rows > 0 ? `Reach for ${period.from} to ${period.to} was pulled from ${(r.platforms ?? []).join(" and ") || "the platforms"}.` : (r.messages?.[0] ?? "The platforms returned no reach for these dates.") };
  } catch (e) {
    return { available: true, rows: 0, platforms: [], messages: [], message: `The platforms did not return reach for these dates: ${(e instanceof Error ? e.message : String(e)).slice(0, 240)}` };
  }
}
