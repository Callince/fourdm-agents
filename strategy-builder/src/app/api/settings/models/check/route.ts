import { tenantRoute } from "@/server/http";
import { checkModels } from "@/server/settings";

export const maxDuration = 300;

/** One tiny real call to every model the tasks use (a few cents in all): which answer, and what each task will run on. */
export const POST = tenantRoute(async ({ auth }) => ({ results: await checkModels(auth.tenantId), checked_at: new Date().toISOString() }), { min: "admin", workspace: true });
