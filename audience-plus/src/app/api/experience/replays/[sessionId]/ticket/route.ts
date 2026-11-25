import { tenantRoute, notFound, clientIp } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { issueTicket } from "@/server/behaviour/replay";

type P = { sessionId: string };

/**
 * POST /api/experience/replays/[sessionId]/ticket — a 5-minute, single-user, single-session ticket to
 * fetch a recording. Every view is written to the audit log (who, which session, when, from where).
 */
export const POST = tenantRoute<P>(async ({ auth, params, req }) => {
  if (!/^s_[0-9a-f]{16}$/.test(params.sessionId)) throw notFound("Recording");
  return tx([auth.tenantId], async (q) => {
    const r = await q.one(`select 1 from bx_replay_chunks where tenant_id = $1 and session_id = $2 and expires_at > now() limit 1`, [auth.tenantId, params.sessionId]);
    if (!r) throw notFound("Recording");
    await audit(q, auth, auth.tenantId, "experience.replay_view", params.sessionId, {}, clientIp(req));
    return issueTicket(auth.tenantId, params.sessionId, auth.userId);
  });
}, { min: "analyst" });
