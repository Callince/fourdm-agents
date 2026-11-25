import "server-only";
import { tx } from "@/server/db";
import { sessionPropensity } from "./propensity";

/**
 * Join the behaviour layer to a lead at the moment it is created (spec, v1→v2 table: "session
 * propensity and EQI at the moment of form submit join the lead's implicit score").
 *
 * What it stores: the session's EQI, and the PRE-FORM propensity — the variant that had to predict
 * from browsing alone. The at-submit variant is the wrong one here: by the time a lead exists the
 * visitor has filled the form, so that model's confidence is close to tautological.
 *
 * What it deliberately does NOT do: change `implicit_score` or `combined_score`. Those come from a
 * model whose weights were fitted without these two inputs; adding them to the blend would quietly
 * alter what every existing weight means and what every historical band meant. The values are
 * stored and shown beside the score, and wiring them into the blend is a decision for whoever
 * refits the scoring model — at which point they become two more fitted inputs rather than a thumb
 * on the scale.
 *
 * Never throws: a lead must be created and routed whether or not behaviour capture is on.
 */
export async function attachBehaviourToLead(tenantId: string, leadId: string) {
  try {
    const s = await tx([tenantId], (q) =>
      q.one<{ session_id: string; eqi: number }>(
        `select session_id, eqi from bx_sessions where tenant_id = $1 and lead_id = $2 order by started_at desc limit 1`,
        [tenantId, leadId],
      ),
    );
    if (!s) return { attached: false, reason: "no behaviour session is linked to this lead" };
    const p = await sessionPropensity(tenantId, s.session_id, "propensity_preform");
    await tx([tenantId], (q) =>
      q.q(
        `update leads set bx_session_id = $3, bx_eqi = $4, bx_propensity = $5, bx_propensity_k = $6, bx_attached_at = now()
          where tenant_id = $1 and id = $2`,
        [tenantId, leadId, s.session_id, s.eqi, p?.p ?? null, p?.k ?? null],
      ),
    );
    return { attached: true, eqi: s.eqi, propensity: p?.p ?? null, k: p?.k ?? null };
  } catch (e) {
    return { attached: false, reason: e instanceof Error ? e.message : "attach failed" };
  }
}
