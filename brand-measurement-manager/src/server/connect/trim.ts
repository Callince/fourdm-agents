import "server-only";
import { tx } from "../db";
import { breathe, mark } from "../lag";
import { latestCampaign } from "../campaigns";
import { adsSpan } from "./ads";
import { churn, isDemoTenant } from "./store";

/**
 * THE AUDIT READS THE BRIEF'S DATES AND NOTHING ELSE (the user's decision of 2026-11-26).
 *
 * Every pull reads the brief's start date → end date (ads.adsSpan). This removes what is stored OUTSIDE those dates —
 * rows earlier pulls left behind (16 months of GA4 and Search Console, 13 months of ads) — so that no stage, screen or
 * question can read them, whatever its own query looks like. It runs after every recorded pull and at the start of S1.
 *
 *   · only rows this app pulled are removed (source windsor | direct | oauth; the audience flow's own two sources);
 *     demo data and the uploaded lead sheet are never touched — leads are filtered by date where they are read;
 *   · with the "brief dates + the 6 months before" choice the kept period starts six months earlier (the same span the
 *     pull reads), so the comparison period survives;
 *   · monthly tables (search terms, keywords, platform totals) keep the months the period touches; reach periods and
 *     the audience flow are kept only when they lie wholly inside it;
 *   · a brand whose brief has no dates is left alone.
 * Rows are removed in batches so the single database thread keeps answering screens in between.
 */

const OURS = `source in ('windsor','direct','oauth')`;
const DAILY = `(date < $2::date or date > $3::date)`;
const MONTHLY = `(month < date_trunc('month', $2::date)::date or month > $3::date)`;
const TABLES: { table: string; label: string; where: string }[] = [
  { table: "ga4_rows", label: "GA4 sessions", where: `${OURS} and ${DAILY}` },
  { table: "ga4_pages", label: "GA4 pages", where: `${OURS} and ${DAILY}` },
  { table: "ga4_events", label: "GA4 events", where: `${OURS} and ${DAILY}` },
  { table: "ga4_paths", label: "audience flow", where: `source in ('bigquery','reconstructed') and (from_date < $2::date or to_date > $3::date)` },
  { table: "gsc_rows", label: "Search Console", where: `${OURS} and ${DAILY}` },
  { table: "gsc_page_totals", label: "Search Console pages", where: `${OURS} and ${DAILY}` },
  { table: "ad_rows", label: "ad delivery", where: `${OURS} and ${DAILY}` },
  { table: "ad_impression_share", label: "impression share", where: `${OURS} and ${DAILY}` },
  { table: "ad_reach", label: "reach", where: `${OURS} and (period_start < $2::date or period_end > $3::date)` },
  { table: "ad_search_terms", label: "search terms", where: `${OURS} and ${MONTHLY}` },
  { table: "ad_keywords", label: "keywords", where: `${OURS} and ${MONTHLY}` },
  { table: "ad_account_totals", label: "platform totals", where: `${OURS} and ${MONTHLY}` },
  { table: "ad_demo", label: "ad audience breakdowns", where: `${OURS} and ${MONTHLY}` },
  { table: "ga4_demo", label: "GA4 audience breakdowns", where: `${OURS} and ${MONTHLY}` },
  { table: "seo_site_daily", label: "Search Console site totals", where: `${OURS} and ${DAILY}` },
  { table: "social_rows", label: "organic social", where: `${OURS} and ${DAILY}` },
  { table: "social_posts", label: "organic posts", where: `${OURS} and ${DAILY}` },
];
const BATCH = 40_000;

export type Trim = { span: { from: string; to: string } | null; removed: Record<string, number>; total: number; message: string };

export async function trimToBrief(tenantId: string, log: (line: string) => void = () => {}): Promise<Trim> {
  const none: Trim = { span: null, removed: {}, total: 0, message: "" };
  if (await isDemoTenant(tenantId)) return none;
  const s = await adsSpan(tenantId).catch(() => null);
  if (!s?.brief || s.start > s.end) return none;
  // The pulls read up to yesterday, but today is inside the brief too: the five-minute refresh stores it (connect/pull pullLive).
  const day = new Date().toISOString().slice(0, 10);
  const end = (await latestCampaign(tenantId).catch(() => null))?.end_date ?? s.end;
  const span = { from: s.start, to: end < day ? end : day };
  const removed: Record<string, number> = {};
  let total = 0;
  for (const t of TABLES) {
    let gone = 0;
    for (;;) {
      mark(`remove ${t.table} rows outside the measurement brief's dates`);
      const n = await tx([tenantId], async (q) =>
        (await q.one<{ n: number }>(
          `with d as (delete from ${t.table} where ctid in (select ctid from ${t.table} where tenant_id = $1 and ${t.where} limit ${BATCH}) returning 1) select count(*)::int n from d`,
          [tenantId, span.from, span.to]))?.n ?? 0);
      mark("between statements");
      gone += n;
      await breathe();
      if (n < BATCH) break;
    }
    if (gone) {
      removed[t.label] = gone;
      total += gone;
      churn.set(t.table, (churn.get(t.table) ?? 0) + gone);
      log(`Removed ${gone.toLocaleString("en-IN")} stored ${t.label} rows dated outside ${span.from} → ${span.to}`);
    }
  }
  const message = total
    ? `Only the measurement brief's dates are kept (${span.from} → ${span.to}): ${total.toLocaleString("en-IN")} older or newer stored rows were removed (${Object.entries(removed).map(([k, v]) => `${k} ${v.toLocaleString("en-IN")}`).join(", ")})`
    : "";
  return { span, removed, total, message };
}
