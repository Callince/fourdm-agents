import "server-only";
import { tx } from "@/server/db";
import { adsSettings } from "@/server/oauth";

/**
 * Reads over the Windsor-sourced first-party tables (site_daily, search_daily, search_query).
 *
 * THE ONE RULE: never sum across two dimensions.
 * Every `dim` in site_daily independently partitions the same sessions, so `sum(sessions)` over
 * dim='channel' and dim='device' together double counts. Each query below pins exactly one dim, and
 * period totals always come from dim='total'.
 */

const since = (days: number) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

export type SiteTotals = {
  sessions: number; engagedSessions: number; users: number; newUsers: number;
  views: number; conversions: number;
  engagementRate: number | null; avgDurationS: number | null; conversionRate: number | null;
  viewsPerSession: number | null; newUserShare: number | null;
};

export type DimRow = { val: string; sessions: number; engaged: number; conversions: number; convRate: number | null; share: number | null };


/**
 * Do two selected GA4 properties measure the SAME site?
 *
 * This is not a theoretical worry. Komaki has twelve GA4 properties — one per scooter model — but the
 * tag fires on every page, so all twelve report essentially the same site-wide sessions. Summing them
 * would overstate traffic twelvefold, and a 12x-wrong number in front of a client is worse than no
 * number at all.
 *
 * TWO TESTS, because the obvious one is not good enough. Correlating the raw daily series is weak:
 * any two Indian consumer sites share a weekday cycle and a festival trend, which alone can produce
 * r ≈ 0.7 between completely unrelated properties. So instead:
 *
 *   1. correlation of DAY-OVER-DAY CHANGES — differencing removes the shared weekly cycle and trend,
 *      leaving only whether the two move together for the same underlying reason;
 *   2. stability of the daily RATIO between them — two views of one site hold a near-constant ratio
 *      (Komaki's two properties sit at 0.82 with 11% variation), while unrelated sites never do.
 *
 * Both must fire. Measured on Komaki: diffCorrelation 0.89, ratioCv 0.11.
 */
export type OverlapPair = {
  a: string; b: string; aName: string; bName: string;
  diffCorrelation: number; levelCorrelation: number | null; ratio: number; ratioCv: number;
};

const DIFF_CORR_MIN = 0.8;
const RATIO_CV_MAX = 0.25;

function pearson(x: number[], y: number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 10) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
  mx /= n; my /= n;
  let sx = 0, sy = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const u = x[i] - mx, v = y[i] - my; sx += u * u; sy += v * v; sxy += u * v; }
  return sx > 0 && sy > 0 ? sxy / Math.sqrt(sx * sy) : null;
}

export function overlapPairs(series: Map<string, Map<string, number>>, names: Map<string, string>): OverlapPair[] {
  const ids = [...series.keys()];
  const dates = [...new Set(ids.flatMap((i) => [...series.get(i)!.keys()]))].sort();
  const vec = (id: string) => dates.map((d) => series.get(id)!.get(d) ?? 0);
  const diff = (v: number[]) => v.slice(1).map((x, i) => x - v[i]);
  const out: OverlapPair[] = [];
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const va = vec(ids[i]), vb = vec(ids[j]);
      const sa = va.reduce((x, y) => x + y, 0), sb = vb.reduce((x, y) => x + y, 0);
      if (!sa || !sb) continue;
      const dc = pearson(diff(va), diff(vb));
      if (dc === null) continue;
      // Coefficient of variation of the daily ratio, over days where both reported traffic.
      const rs: number[] = [];
      for (let k = 0; k < va.length; k++) if (va[k] > 0 && vb[k] > 0) rs.push(va[k] / vb[k]);
      if (rs.length < 10) continue;
      const mr = rs.reduce((x, y) => x + y, 0) / rs.length;
      const cv = Math.sqrt(rs.reduce((x, y) => x + (y - mr) ** 2, 0) / rs.length) / mr;
      if (dc > DIFF_CORR_MIN && cv < RATIO_CV_MAX)
        out.push({
          a: ids[i], b: ids[j], aName: names.get(ids[i]) ?? ids[i], bName: names.get(ids[j]) ?? ids[j],
          diffCorrelation: dc, levelCorrelation: pearson(va, vb), ratio: sa > sb ? sa / sb : sb / sa, ratioCv: cv,
        });
    }
  return out;
}

export async function siteOverview(tenantId: string, days = 90) {
  return tx([tenantId], async (q) => {
    const from = since(days);
    const t = await q.one<{ sessions: number; engaged: number; users: number; new_users: number; views: number; conversions: number; duration_s: number }>(
      `select coalesce(sum(sessions),0)::float sessions, coalesce(sum(engaged_sessions),0)::float engaged,
              coalesce(sum(users),0)::float users, coalesce(sum(new_users),0)::float new_users,
              coalesce(sum(views),0)::float views, coalesce(sum(conversions),0)::float conversions,
              coalesce(sum(duration_s),0)::float duration_s
         from site_daily where tenant_id = $1 and dim = 'total' and date >= $2::date`,
      [tenantId, from],
    );
    const s = t?.sessions ?? 0;
    const totals: SiteTotals = {
      sessions: s, engagedSessions: t?.engaged ?? 0, users: t?.users ?? 0, newUsers: t?.new_users ?? 0,
      views: t?.views ?? 0, conversions: t?.conversions ?? 0,
      engagementRate: s ? (t!.engaged / s) : null,
      avgDurationS: s ? (t!.duration_s / s) : null,
      conversionRate: s ? (t!.conversions / s) : null,
      viewsPerSession: s ? (t!.views / s) : null,
      newUserShare: (t?.users ?? 0) ? t!.new_users / t!.users : null,
    };

    const dim = async (d: string, limit = 25): Promise<DimRow[]> => {
      const rows = await q.q<{ val: string; sessions: number; engaged: number; conversions: number }>(
        `select val, sum(sessions)::float sessions, sum(engaged_sessions)::float engaged, sum(conversions)::float conversions
           from site_daily where tenant_id = $1 and dim = $2 and date >= $3::date
          group by 1 order by 2 desc limit $4`,
        [tenantId, d, from, limit],
      );
      const tot = rows.reduce((a, r) => a + r.sessions, 0);
      return rows.map((r) => ({
        val: r.val, sessions: r.sessions, engaged: r.engaged, conversions: r.conversions,
        convRate: r.sessions ? r.conversions / r.sessions : null,
        share: tot ? r.sessions / tot : null,
      }));
    };

    const [channels, devices, regions, pages] = await Promise.all([dim("channel"), dim("device"), dim("region", 40), dim("landing_page", 50)]);
    const trend = await q.q<{ date: string; sessions: number; engaged: number; conversions: number }>(
      `select date::text, sum(sessions)::float sessions, sum(engaged_sessions)::float engaged, sum(conversions)::float conversions
         from site_daily where tenant_id = $1 and dim = 'total' and date >= $2::date group by 1 order by 1`,
      [tenantId, from],
    );
    const properties = await q.q<{ account_id: string; account_name: string; sessions: number }>(
      `select account_id, max(account_name) account_name, sum(sessions)::float sessions
         from site_daily where tenant_id = $1 and dim = 'total' and date >= $2::date group by 1 order by 3 desc`,
      [tenantId, from],
    );
    const lastPull = (await q.one<{ at: string | null }>(`select max(pulled_at)::text at from site_daily where tenant_id = $1`, [tenantId]))?.at ?? null;

    // Duplicate-property guard. When several properties measure one site, `totals` above (a plain sum)
    // is inflated, so the safe figure — the largest single property — is what the UI leads with.
    const perDay = await q.q<{ account_id: string; date: string; sessions: number }>(
      `select account_id, date::text, sum(sessions)::float sessions
         from site_daily where tenant_id = $1 and dim = 'total' and date >= $2::date group by 1, 2`,
      [tenantId, from],
    );
    const series = new Map<string, Map<string, number>>();
    for (const r of perDay) {
      if (!series.has(r.account_id)) series.set(r.account_id, new Map());
      series.get(r.account_id)!.set(r.date, r.sessions);
    }
    const names = new Map(properties.map((p) => [p.account_id, p.account_name]));
    const overlaps = properties.length > 1 ? overlapPairs(series, names) : [];
    const primary = properties[0] ?? null;
    const duplicated = overlaps.length > 0;

    let safeTotals = totals;
    if (duplicated && primary) {
      const pt = await q.one<{ sessions: number; engaged: number; users: number; new_users: number; views: number; conversions: number; duration_s: number }>(
        `select coalesce(sum(sessions),0)::float sessions, coalesce(sum(engaged_sessions),0)::float engaged,
                coalesce(sum(users),0)::float users, coalesce(sum(new_users),0)::float new_users,
                coalesce(sum(views),0)::float views, coalesce(sum(conversions),0)::float conversions,
                coalesce(sum(duration_s),0)::float duration_s
           from site_daily where tenant_id = $1 and dim = 'total' and date >= $2::date and account_id = $3`,
        [tenantId, from, primary.account_id],
      );
      const ps = pt?.sessions ?? 0;
      safeTotals = {
        sessions: ps, engagedSessions: pt?.engaged ?? 0, users: pt?.users ?? 0, newUsers: pt?.new_users ?? 0,
        views: pt?.views ?? 0, conversions: pt?.conversions ?? 0,
        engagementRate: ps ? pt!.engaged / ps : null,
        avgDurationS: ps ? pt!.duration_s / ps : null,
        conversionRate: ps ? pt!.conversions / ps : null,
        viewsPerSession: ps ? pt!.views / ps : null,
        newUserShare: (pt?.users ?? 0) ? pt!.new_users / pt!.users : null,
      };
    }

    return {
      days, totals: safeTotals, summedTotals: totals,
      totalsBasis: duplicated ? ("primary-property" as const) : ("all-properties" as const),
      channels, devices, regions, pages, trend, properties, lastPull,
      hasData: safeTotals.sessions > 0,
      duplication: duplicated
        ? {
            pairs: overlaps.slice(0, 20),
            primary,
            message:
              `${overlaps.length} pair(s) of selected GA4 properties track the same site — their day-over-day changes move together and the ratio between them barely varies. ` +
              `Totals therefore use only ${primary?.account_name ?? "the largest property"}; summing all of them would overstate traffic about ${properties.length}-fold. ` +
              `Pick a single property under Connections to remove this warning.`,
          }
        : null,
    };
  });
}

export async function searchOverview(tenantId: string, days = 90) {
  return tx([tenantId], async (q) => {
    const from = since(days);
    const t = await q.one<{ clicks: number; impressions: number; pos: number | null }>(
      `select coalesce(sum(clicks),0)::float clicks, coalesce(sum(impressions),0)::float impressions,
              case when sum(impressions) > 0 then sum(position * impressions) / sum(impressions) end pos
         from search_daily where tenant_id = $1 and dim = 'total' and date >= $2::date`,
      [tenantId, from],
    );
    // Brand split comes from the dim='branded' series, which the pull derives from EVERY query-day by
    // our own classifier (see ./brand.ts) — not from Windsor's branded flag, which tests for the
    // domain string in the query and so called 1,827 of Komaki's 1.38m branded impressions "branded".
    // Using the full derived series rather than the top-500 query table also raises query coverage
    // from ~49% to ~69% of site clicks.
    const brandSplit = await q.q<{ val: string; clicks: number; impressions: number; pos: number | null }>(
      `select val, sum(clicks)::float clicks, sum(impressions)::float impressions,
              case when sum(impressions) > 0 then sum(position * impressions) / sum(impressions) end pos
         from search_daily where tenant_id = $1 and dim = 'branded' and date >= $2::date
        group by 1 order by 2 desc`,
      [tenantId, from],
    );
    const trend = await q.q<{ date: string; clicks: number; impressions: number }>(
      `select date::text, sum(clicks)::float clicks, sum(impressions)::float impressions
         from search_daily where tenant_id = $1 and dim = 'total' and date >= $2::date group by 1 order by 1`,
      [tenantId, from],
    );
    // Brand-demand trend: non-brand search is market interest, brand search is brand pull. Tracking
    // them apart is the difference between "more people want this product" and "more people want US".
    const brandTrend = await q.q<{ date: string; val: string; clicks: number; impressions: number }>(
      `select date::text, val, sum(clicks)::float clicks, sum(impressions)::float impressions
         from search_daily where tenant_id = $1 and dim = 'branded' and date >= $2::date group by 1, 2 order by 1`,
      [tenantId, from],
    );
    const topQueries = await q.q<{ query: string; branded: boolean | null; clicks: number; impressions: number; position: number | null }>(
      `select query, branded, clicks, impressions, position from search_query
         where tenant_id = $1 and window_from = (select max(window_from) from search_query where tenant_id = $1)
         order by clicks desc, impressions desc limit 100`,
      [tenantId],
    );
    const sites = await q.q<{ site: string; clicks: number }>(
      `select site, sum(clicks)::float clicks from search_daily where tenant_id = $1 and dim = 'total' and date >= $2::date group by 1 order by 2 desc`,
      [tenantId, from],
    );
    const lastPull = (await q.one<{ at: string | null }>(`select max(pulled_at)::text at from search_daily where tenant_id = $1`, [tenantId]))?.at ?? null;
    const clicks = t?.clicks ?? 0, impressions = t?.impressions ?? 0;
    // Search Console suppresses rare queries for privacy, so ANY query-derived split covers less than
    // the site total — for Komaki, about 44%. Shares are therefore shares OF THE COVERED SUBSET, and
    // the coverage figure is published alongside so nobody reads the gap as missing traffic.
    const splitClicks = brandSplit.reduce((a, b) => a + b.clicks, 0);
    const brandedClicks = brandSplit.find((b) => b.val === "branded")?.clicks ?? 0;
    return {
      days,
      totals: { clicks, impressions, ctr: impressions ? clicks / impressions : null, position: t?.pos ?? null },
      brandSplit, trend, brandTrend, topQueries, sites, lastPull, hasData: impressions > 0,
      brandShareOfCovered: splitClicks ? brandedClicks / splitClicks : null,
      queryCoverage: {
        clicksCovered: splitClicks,
        clicksTotal: clicks,
        share: clicks ? splitClicks / clicks : null,
        note: "Google withholds rare search queries, so the brand split is measured on the queries it does report. The rest of the clicks are real but unattributable to a query.",
      },
    };
  });
}

/**
 * Where first-party data actually stands for this brand — the honest answer to "why is there no data".
 * Used by the Connections page and by scripts/why-no-data.mts.
 */
export async function firstPartyStatus(tenantId: string) {
  const sel = (await adsSettings(tenantId)).windsor ?? {};
  return tx([tenantId], async (q) => {
    const c = await q.one<Record<string, number>>(
      `select (select count(*)::int from site_daily   where tenant_id = $1) site_rows,
              (select count(*)::int from search_daily where tenant_id = $1) search_rows,
              (select count(*)::int from search_query where tenant_id = $1) query_rows,
              (select count(*)::int from event_raw    where tenant_id = $1) tag_events,
              (select count(*)::int from leads        where tenant_id = $1) leads`,
      [tenantId],
    );
    const ga4Ids = sel.googleanalytics4 ?? [];
    const gscIds = sel.searchconsole ?? [];
    const ga4Selected = ga4Ids.length;
    const gscSelected = gscIds.length;
    const siteRows = c?.site_rows ?? 0;
    const tagEvents = c?.tag_events ?? 0;
    return {
      counts: c ?? {},
      // The IDs, not just the counts: the picker seeds its checkboxes from these, and a picker seeded
      // empty would silently clear the brand's selection on the next save.
      selected: { googleanalytics4: ga4Ids, searchconsole: gscIds },
      lastSitePull: sel.lastSitePull ?? null,
      // The three states that matter, in the order a human would check them.
      verdict:
        !ga4Selected && !gscSelected && !tagEvents
          ? "No first-party source is connected. Pick a GA4 property or Search Console property under Connections — no code on the client's site is required."
          : (ga4Selected || gscSelected) && !siteRows
            ? "A property is selected but nothing has been pulled yet. Run the first-party pull."
            : siteRows && !tagEvents
              ? "Site and search data are flowing through Windsor. Per-visitor data (replay, identity, behaviour-to-lead) still needs the tag."
              : "First-party data is flowing.",
      tagPresent: tagEvents > 0,
    };
  });
}
