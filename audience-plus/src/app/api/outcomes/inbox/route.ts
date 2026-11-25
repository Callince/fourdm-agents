import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { listInbox } from "@/server/outcomes/match";

/** GET /api/outcomes/inbox[?state=all] — outcomes that couldn't be matched to a lead, with suggested leads. */
export const GET = tenantRoute(async ({ auth, req }) =>
  tx([auth.tenantId], (q) => listInbox(q, auth.tenantId, req.nextUrl.searchParams.get("state") === "all" ? "all" : "pending")));
