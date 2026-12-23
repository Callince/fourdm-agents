import type { AgentCtx, AgentResult } from "../types";
import { buildStrategy } from "../../strategy/build";

/** S9 · Strategy & next campaign (slice E). The work is in src/server/strategy and python/pam/{curves,planner,causal}. */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  return buildStrategy(ctx);
}
