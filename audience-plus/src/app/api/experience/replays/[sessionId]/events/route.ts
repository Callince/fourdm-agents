import { tenantRoute, notFound, forbidden, query } from "@/server/http";
import { tx } from "@/server/db";
import { checkTicket, readReplay } from "@/server/behaviour/replay";

type P = { sessionId: string };

/** GET /api/experience/replays/[sessionId]/events?t=<ticket> — decrypted rrweb events for the player. */
export const GET = tenantRoute<P>(async ({ auth, params, req }) => {
  if (!/^s_[0-9a-f]{16}$/.test(params.sessionId)) throw notFound("Recording");
  if (!checkTicket(query(req).t ?? "", auth.tenantId, params.sessionId, auth.userId)) throw forbidden("This viewing link has expired — open the recording again");
  const events = await tx([auth.tenantId], (q) => readReplay(q, auth.tenantId, params.sessionId));
  if (!events.length) throw notFound("Recording");
  return { sessionId: params.sessionId, events };
}, { min: "analyst" });
