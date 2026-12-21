import "server-only";
import { sys, tx } from "../../db";
import type { CatalogItem } from "../catalog";
import type { Access } from "../creds";
import type { Ledger } from "../pull";
import type { Connection } from "../store";
import { pullAdDemo } from "./addemo";
import { fmt, list, monthParts, monthStart, OURS, why, type Log, type Win } from "./common";
import { pullGa4Demo } from "./ga4demo";
import { pullSeoSite } from "./seosite";

/**
 * Extra pulls of the measurement layer (slice A). They ride on every pull of a ready connection (pull.ts `run`):
 *
 *   ad accounts      → ad_demo          paid delivery by who saw it, month grain, one dimension per row   (addemo.ts)
 *   GA4              → ga4_demo         website visitors by who they are, month grain, one dimension per row (ga4demo.ts)
 *   Search Console   → seo_site_daily   site totals per day; segments total / brand / non_brand             (seosite.ts)
 *   on demand        → ad_reach         the platform's own reach for exactly one custom period              (reach.ts)
 *
 * Same rules as the pulls they ride on: only the connection's selected accounts are asked and rows of any other
 * account are dropped; months and windows are fixed calendar parts run through pull.ts `eachChunk`, so a timeout is
 * split, a passing failure is retried and then kept as owed, and a full pull resumes; rows are labelled with the
 * route as `source` and only rows this app pulled are ever replaced. None of them can fail the pull they ride on:
 * what a connector refuses is a gap line in the pull's messages, and the table simply has no rows for it.
 */

export { pullExactReach, hasExactReach, REACH_PLATFORMS, type ExactReach, type ReachLevel } from "./reach";
export { rebuildSeoSegments, brandTermsOf, type SegmentRebuild } from "./seosite";
export { AD_DEMO_DIMS } from "./addemo";
export { GA4_DEMO_DIMS } from "./ga4demo";

/** The first-party tables this slice writes (for row counts, statistics and resets). */
export const EXTRA_TABLES = ["ad_demo", "ga4_demo", "seo_site_daily"] as const;
export type ExtraRows = { ad_demo: number; ga4_demo: number; seo_site: number };
export type ExtraOpts = {
  /** The dates the main pull of this connection has just read. */
  window: Win;
  /** The measurement brief's dates (with the six months before them when that was chosen): nothing outside them is asked or kept. null = no dates in the brief. */
  bounds: Win | null;
  mode: "full" | "hourly";
  /** Remove this slice's stored rows outside `bounds` afterwards (a recorded pull with brief dates). */
  trim: boolean;
  log: Log;
  led?: Ledger;
};

/** Rows of this slice's tables outside the brief's dates are removed, as trim.ts does for the tables it knows. */
async function trimExtra(tenantId: string, feeds: string, platform: string, b: Win): Promise<number> {
  const month = `(month < $2::date or month > $3::date)`;
  const [sql, params]: [string, unknown[]] =
    feeds === "ads" ? [`delete from ad_demo where tenant_id = $1 and source in ${OURS} and platform = $4 and ${month} returning 1`, [tenantId, monthStart(b.from), b.to, platform]]
    : feeds === "ga4" ? [`delete from ga4_demo where tenant_id = $1 and source in ${OURS} and ${month} returning 1`, [tenantId, monthStart(b.from), b.to]]
    : [`delete from seo_site_daily where tenant_id = $1 and source in ${OURS} and (date < $2::date or date > $3::date) returning 1`, [tenantId, b.from, b.to]];
  return (await tx([tenantId], (q) => q.q(sql, params))).length;
}

/**
 * The extra pull that belongs to one connection, after its main pull. Never throws. `messages` start with the
 * source's label, so pull.ts sorts them next to the source's own line.
 */
export async function pullExtras(tenantId: string, conn: Connection, item: CatalogItem, access: Access, o: ExtraOpts): Promise<{ rows: Partial<ExtraRows>; messages: string[] }> {
  const rows: Partial<ExtraRows> = {};
  const messages: string[] = [];
  const feeds = item.feeds;
  if (!["ads", "ga4", "gsc"].includes(feeds) || o.window.from > o.window.to) return { rows, messages };
  // Month-grain breakdowns are part of a full pull; the hourly refresh only keeps the site's daily search totals current.
  if (o.mode !== "full" && feeds !== "gsc") return { rows, messages };
  const span = `${o.window.from} → ${o.window.to}`;
  try {
    if (feeds === "ads") {
      const months = monthParts(o.window, o.bounds);
      const r = await pullAdDemo(tenantId, conn, item, access, months, o.log, o.led);
      rows.ad_demo = r.rows;
      if (r.rows || r.notes.length) messages.push([`${item.label} — who saw the ads: ${fmt(r.rows)} monthly rows${r.dims.length ? ` by ${list(r.dims)}` : ""} for ${months.length} month(s) of ${span}`, ...r.notes].join(" · "));
    } else if (feeds === "ga4") {
      const months = monthParts(o.window, o.bounds);
      const r = await pullGa4Demo(tenantId, conn, item, access, months, o.log, o.led);
      rows.ga4_demo = r.rows;
      messages.push([`${item.label} — who visits the site: ${fmt(r.rows)} monthly rows${r.dims.length ? ` by ${list(r.dims)}` : ""} for ${months.length} month(s) of ${span}`, ...r.notes].join(" · "));
    } else {
      const r = await pullSeoSite(tenantId, conn, item, access, o.window, o.log, o.led);
      rows.seo_site = r.rows;
      messages.push([`${item.label} — site totals by day: ${fmt(r.rows)} rows for ${span}`, ...r.notes].join(" · "));
    }
    if (o.trim && o.bounds && o.bounds.from <= o.bounds.to) await trimExtra(tenantId, feeds, item.platform ?? "", o.bounds).catch(() => 0);
    const table = feeds === "ads" ? "ad_demo" : feeds === "ga4" ? "ga4_demo" : "seo_site_daily";
    if (o.mode === "full") await sys(`analyze ${table}`).catch(() => {});
  } catch (e) {
    const what = feeds === "ads" ? "who saw the ads" : feeds === "ga4" ? "who visits the site" : "site totals by day";
    o.log(`${item.label} (${what}): FAILED — ${why(e)}`);
    messages.push(`${item.label} — ${what}: could not be read for ${span} (${why(e).slice(0, 200)}) — it is missing, not zero`);
  }
  return { rows, messages };
}
