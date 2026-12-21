import { authed } from "@/server/http";
import { overviewFor } from "./summary";

/** The active brand's measurement brief, its first-party data coverage and the demo brand's state. An empty workspace gets the start state. */
export const GET = authed(async ({ auth }) =>
  overviewFor({ agencyId: auth.agencyId, tenantId: auth.tenantId, role: auth.role, tenants: auth.tenants.map((t) => ({ id: t.id, name: t.name, isDemo: t.isDemo })) }));
