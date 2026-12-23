import "server-only";
import type { AgentCtx, AgentResult } from "./types";
import { runWriter } from "./writing";

export const run = (ctx: AgentCtx): Promise<AgentResult> => runWriter(ctx, "social", "social");
