import "server-only";
import { sys, tx, type Q } from "../db";
import { breathe } from "../lag";
import type { AccountTotalRow, AdRow, ImpressionShareRow, KeywordRow, ReachRow, SearchTermRow, SocialPostRow, SocialRow } from "./adnorm";
import type { Route } from "./catalog";
import { churn, insertChunks, replaceDays, settle } from "./store";

/**
 * Window-replacing writers for the paid-media and organic-social tables. Same rules as store.ts: the rows of a window
 * go and the new ones arrive in one transaction; only rows this slice pulled (source windsor | direct | oauth) are
 * replaced — demo and uploaded rows are never touched; a window whose stored rows already equal the new ones is left
 * as it is, so a top-up does not fill the tables with dead rows.
 */

const OURS = `('windsor','direct','oauth')`;
export const AD_TABLES = ["ad_rows", "ad_reach", "ad_search_terms", "ad_keywords", "ad_impression_share", "ad_account_totals", "social_rows", "social_posts"] as const;

const AD_COLS = `platform text, medium text, account_id text, campaign text, campaign_objective text, adset text, audience text, ad text, narrative text, date date,
  spend float8, impressions float8, reach float8, clicks float8, leads float8, conversions float8, revenue float8, video_views float8,
  currency text, campaign_ext_id text, adset_ext_id text, ad_ext_id text, campaign_type text, format text, placement text, device text, landing_url text,
  link_clicks float8, engagements float8, thruplays float8, purchases float8, installs float8, creative_url text`;
// The column names: the first word of each "name type" pair (a column called `date` of type `date` must survive).
const AD_NAMES = AD_COLS.split(",").map((c) => c.trim().split(/\s+/)[0]).join(", ");

/** Ad rows of one platform for a date window. Rows of the brand's other platforms on the same dates are not touched. */
export async function replaceAdRows(tenantId: string, source: Route, platform: string, from: string, to: string, rows: AdRow[]) {
  await replaceDays({
    tenantId, table: "ad_rows", source, from, to, rows, cond: `tenant_id = $1 and source in ${OURS} and date between $2 and $3 and platform = $4`, extra: [platform],
    sums: [["spend", (r) => r.spend], ["impressions", (r) => r.impressions], ["clicks", (r) => r.clicks], ["conversions", (r) => r.conversions], ["link_clicks", (r) => r.link_clicks]],
    ins: (q, part) => insertChunks(q, `insert into ad_rows (tenant_id, source, ${AD_NAMES}) select $1::uuid, $2, ${AD_NAMES} from jsonb_to_recordset($3::jsonb) as x(${AD_COLS})`, [tenantId, source], part),
  });
}

export async function replaceImpressionShare(tenantId: string, source: Route, from: string, to: string, rows: ImpressionShareRow[]) {
  await replaceDays({
    tenantId, table: "ad_impression_share", source, from, to, rows, cond: `tenant_id = $1 and source in ${OURS} and date between $2 and $3`,
    sums: [["impressions", (r) => r.impressions], ["coalesce(impression_share,0)", (r) => r.impression_share ?? 0], ["coalesce(lost_rank,0)", (r) => r.lost_rank ?? 0]],
    ins: (q, part) => insertChunks(q,
      `insert into ad_impression_share (tenant_id, source, platform, account_id, campaign, date, impression_share, lost_budget, lost_rank, top_share, abs_top_share, impressions, spend)
       select $1::uuid, $2, platform, account_id, campaign, date, impression_share, lost_budget, lost_rank, top_share, abs_top_share, impressions, spend
         from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, campaign text, date date, impression_share float8, lost_budget float8, lost_rank float8, top_share float8, abs_top_share float8, impressions float8, spend float8)`,
      [tenantId, source], part),
  });
}

export async function replaceSocial(tenantId: string, source: Route, platform: string, from: string, to: string, rows: SocialRow[]) {
  await replaceDays({
    tenantId, table: "social_rows", source, from, to, rows, cond: `tenant_id = $1 and source in ${OURS} and date between $2 and $3 and platform = $4`, extra: [platform],
    sums: [["coalesce(reach,0)", (r) => r.reach ?? 0], ["coalesce(impressions,0)", (r) => r.impressions ?? 0], ["coalesce(engagements,0)", (r) => r.engagements ?? 0], ["coalesce(followers,0)", (r) => r.followers ?? 0]],
    ins: (q, part) => insertChunks(q,
      `insert into social_rows (tenant_id, source, platform, account_id, account_name, date, reach, impressions, engagements, followers, new_followers, profile_views, video_views)
       select $1::uuid, $2, platform, account_id, account_name, date, reach, impressions, engagements, followers, new_followers, profile_views, video_views
         from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, account_name text, date date, reach float8, impressions float8, engagements float8, followers float8, new_followers float8, profile_views float8, video_views float8)`,
      [tenantId, source], part),
  });
}

/** Replace a set of rows that is not daily (months, periods, posts): the old rows matching `where` go, the new ones arrive, in one transaction. */
async function swap(tenantId: string, table: string, where: string, params: unknown[], ins: (q: Q) => Promise<void>, n: number) {
  await tx([tenantId], async (q) => {
    const gone = await q.q(`delete from ${table} where tenant_id = $1 and source in ${OURS} and ${where} returning 1`, [tenantId, ...params]);
    churn.set(table, (churn.get(table) ?? 0) + gone.length);
    await ins(q);
  });
  await settle(n);
}

export async function replaceSearchTerms(tenantId: string, source: Route, month: string, rows: SearchTermRow[]) {
  await swap(tenantId, "ad_search_terms", `month = $2::date`, [month], (q) => insertChunks(q,
    `insert into ad_search_terms (tenant_id, source, platform, account_id, campaign, adgroup, search_term, match_type, month, spend, impressions, clicks, conversions, revenue)
     select $1::uuid, $2, platform, account_id, campaign, adgroup, search_term, match_type, month, spend, impressions, clicks, conversions, revenue
       from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, campaign text, adgroup text, search_term text, match_type text, month date, spend float8, impressions float8, clicks float8, conversions float8, revenue float8)`,
    [tenantId, source], rows), rows.length);
}

export async function replaceKeywords(tenantId: string, source: Route, month: string, rows: KeywordRow[]) {
  await swap(tenantId, "ad_keywords", `month = $2::date`, [month], (q) => insertChunks(q,
    `insert into ad_keywords (tenant_id, source, platform, account_id, campaign, adgroup, keyword, match_type, month, quality_score, expected_ctr, ad_relevance, landing_page_experience, spend, impressions, clicks, conversions)
     select $1::uuid, $2, platform, account_id, campaign, adgroup, keyword, match_type, month, quality_score, expected_ctr, ad_relevance, landing_page_experience, spend, impressions, clicks, conversions
       from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, campaign text, adgroup text, keyword text, match_type text, month date, quality_score float8, expected_ctr text, ad_relevance text, landing_page_experience text, spend float8, impressions float8, clicks float8, conversions float8)`,
    [tenantId, source], rows), rows.length);
}

/** Account totals of one platform for the months in [fromMonth, toMonth]. */
export async function replaceAccountTotals(tenantId: string, source: Route, platform: string, fromMonth: string, toMonth: string, rows: AccountTotalRow[]) {
  await swap(tenantId, "ad_account_totals", `platform = $2 and month between $3::date and $4::date`, [platform, fromMonth, toMonth], (q) => insertChunks(q,
    `insert into ad_account_totals (tenant_id, source, platform, account_id, currency, month, spend, impressions, clicks)
     select $1::uuid, $2, platform, account_id, currency, month, spend, impressions, clicks
       from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, currency text, month date, spend float8, impressions float8, clicks float8)`,
    [tenantId, source], rows), rows.length);
}

/** Reach rows of one platform and level for exactly one period. */
export async function replaceReach(tenantId: string, source: Route, platform: string, level: string, from: string, to: string, rows: ReachRow[]) {
  await swap(tenantId, "ad_reach", `platform = $2 and level = $3 and period_start = $4::date and period_end = $5::date`, [platform, level, from, to], (q) => insertChunks(q,
    `insert into ad_reach (tenant_id, source, platform, account_id, level, campaign, adset, ad, period_start, period_end, reach, frequency, impressions, spend)
     select $1::uuid, $2, platform, account_id, level, campaign, adset, ad, period_start, period_end, reach, frequency, impressions, spend
       from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, level text, campaign text, adset text, ad text, period_start date, period_end date, reach float8, frequency float8, impressions float8, spend float8)`,
    [tenantId, source], rows), rows.length);
}

/** Posts of one platform published in [from, to]. */
export async function replaceSocialPosts(tenantId: string, source: Route, platform: string, from: string, to: string, rows: SocialPostRow[]) {
  await swap(tenantId, "social_posts", `platform = $2 and date between $3::date and $4::date`, [platform, from, to], (q) => insertChunks(q,
    `insert into social_posts (tenant_id, source, platform, account_id, post_id, date, post_type, text, url, reach, impressions, likes, comments, shares, saves, video_views)
     select $1::uuid, $2, platform, account_id, post_id, date, post_type, text, url, reach, impressions, likes, comments, shares, saves, video_views
       from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, post_id text, date date, post_type text, text text, url text, reach float8, impressions float8, likes float8, comments float8, shares float8, saves float8, video_views float8)`,
    [tenantId, source], rows.filter((r) => r.date >= from && r.date <= to)), rows.length);
}

/** Refresh the planner's statistics of the ad tables after a pull (a table nothing was removed from is only analysed). */
export async function analyzeAdTables(force = false) {
  for (const t of AD_TABLES) {
    const gone = churn.get(t) ?? 0;
    if (force || gone >= 100_000) {
      await sys(`vacuum (analyze) ${t}`).catch(() => sys(`analyze ${t}`).catch(() => {}));
      churn.set(t, 0);
    } else await sys(`analyze ${t}`).catch(() => {});
    await breathe();
  }
}
