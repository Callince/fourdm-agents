import { tenantRoute, query } from "@/server/http";
import { tx } from "@/server/db";
import { filtersFrom } from "@/server/behaviour/service";

/**
 * GET /api/experience/replays?days&channel&device&friction=rage|dead|err|uturn|fab
 * Sessions that have a recording (pseudonymous: no anon id, no contact details leave the server).
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qs = query(req);
  const f = filtersFrom(qs);
  const fr = ({ rage: "s.rage > 0", dead: "s.dead > 0", err: "s.err > 0", uturn: "s.uturn > 0", fab: "s.form_abandon" } as Record<string, string>)[qs.friction] ?? "true";
  const params: unknown[] = [auth.tenantId, String(f.days)];
  let extra = "";
  if (f.channel && f.channel !== "all") { params.push(f.channel); extra += ` and s.channel = $${params.length}`; }
  if (f.device && f.device !== "all") { params.push(f.device); extra += ` and s.device = $${params.length}`; }
  const rows = await tx([auth.tenantId], (q) =>
    q.q(
      `select s.session_id "sessionId", s.started_at "startedAt", s.channel, s.device, s.landing_t "landing", s.pages, s.dur_s "durationS",
              s.rage, s.dead, s.err, s.uturn, s.form_abandon "formAbandon", s.eqi, s.converted, s.synthetic,
              (select count(*)::int from bx_replay_chunks c where c.tenant_id = s.tenant_id and c.session_id = s.session_id and c.expires_at > now()) chunks,
              (select min(expires_at) from bx_replay_chunks c where c.tenant_id = s.tenant_id and c.session_id = s.session_id) "expiresAt"
         from bx_sessions s
        where s.tenant_id = $1 and s.has_replay and s.started_at >= now() - ($2 || ' days')::interval and ${fr} ${extra}
        order by (s.rage + s.dead + s.err + s.uturn) desc, s.started_at desc limit 200`,
      params,
    ),
  );
  return { sessions: rows.filter((r) => (r as { chunks: number }).chunks > 0) };
});
