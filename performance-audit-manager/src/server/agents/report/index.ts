import type { AgentCtx, AgentResult } from "../types";
import { runReport } from "../../report";

/** S10 · Report & QA (slice E). The work is in src/server/report and python/pam/{qa,charts,reportdocx,reportpptx,reportxlsx}. */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  return runReport(ctx);
}
