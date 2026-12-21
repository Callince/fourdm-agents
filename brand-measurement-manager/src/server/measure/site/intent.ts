import "server-only";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup } from "@/server/features/fx";
import { cached } from "../cache";
import type { Scope } from "../period";
import type { IntentResult } from "@/components/measure/site/types";
import { IN_SIDES, MONTH_GRAIN_GAP, SIDE, demoCsv, sides, siteTotals, wholeMonths } from "./common";

/** Search Console clicks of the period over the stored query rows — what the search-intent mix must add up to. */
export const GSC_BY_QUERY = `select ${SIDE} side, query, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 pos_w
  from gsc_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2`;

/** Intent: tiers, high-intent actions, search intent of Search Console queries, intent by geography. */
export function intent(s: Scope, o: { fresh?: boolean } = {}): Promise<IntentResult> {
  return cached(s, "site.intent", `${s.compareMode}|${(s.campaign.brand_terms ?? []).join(",").slice(0, 200)}`, async () => {
    const [cells, events, gsc, geo, site] = await Promise.all([
      exportCsv(s.tenantId,
        `select ${SIDE} side, landing_page, channel, city, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events,
                sum(users)::float8 users, sum(new_users)::float8 new_users, sum(engagement_seconds)::float8 engagement_seconds
           from ga4_rows where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3, 4`, sides(s)),
      exportCsv(s.tenantId, `select ${SIDE} side, channel, event_name, page_path, is_key_event, sum(count)::float8 count from ga4_events where tenant_id = $1 and ${IN_SIDES} group by 1, 2, 3, 4, 5`, sides(s)),
      exportCsv(s.tenantId, GSC_BY_QUERY, sides(s)),
      demoCsv(s, ["city", "region", "country"]),
      siteTotals(s),
    ]);
    const out = await withCleanup([cells.path, events.path, gsc.path, geo.path], () =>
      runPy<IntentResult>("whois_intent", { cells: cells.path, events: events.path, gsc: gsc.path, geo: geo.path, site, brand_terms: s.campaign.brand_terms ?? [] }, { timeoutMs: 180_000 }));
    out.aligned = wholeMonths(s.period);
    if (!out.aligned && Object.values(out.geo).some((g) => g.available)) out.gaps.push(`Intent by geography: ${MONTH_GRAIN_GAP}`);
    return out;
  }, o);
}
