import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { adsSettings } from "@/server/oauth";
import { windsorKeySource } from "@/server/windsor";

/** What this brand has selected in Windsor, what has arrived, and when it last ran. */
export const GET = tenantRoute(async ({ auth }) => {
  const sel = (await adsSettings(auth.tenantId)).windsor ?? {};
  const counts = await tx([auth.tenantId], (q) =>
    q.one<Record<string, number>>(
      `select (select count(*)::int from ad_performance where tenant_id = $1) ad_rows,
              (select count(*)::int from site_daily     where tenant_id = $1) site_rows,
              (select count(*)::int from search_daily   where tenant_id = $1) search_rows,
              (select count(*)::int from event_raw      where tenant_id = $1) tag_events`,
      [auth.tenantId],
    ),
  );
  // A key that RESOLVES is what matters, not whether this brand has its own credentials row: the
  // shared agency store counts, and Komaki runs on it. Asking for a key that already works was the
  // bug this replaced.
  const keySource = await windsorKeySource(auth.tenantId);
  return {
    keySaved: keySource !== null,
    keySource,
    selected: {
      google_ads: sel.google_ads ?? [],
      facebook: sel.facebook ?? [],
      googleanalytics4: sel.googleanalytics4 ?? [],
      searchconsole: sel.searchconsole ?? [],
    },
    counts: counts ?? {},
    lastAdPull: sel.lastPull ?? null,
    lastSitePull: sel.lastSitePull ?? null,
  };
});
