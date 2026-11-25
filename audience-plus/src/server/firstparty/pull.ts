import "server-only";
import { tx } from "@/server/db";
import { adsSettings } from "@/server/oauth";
import { windsorKey, windsorGet, W_LABEL } from "@/server/windsor";
import { brandTerms, isBranded } from "./brand";

/**
 * First-party site data, pulled through Windsor.ai — GA4 and Search Console.
 *
 * WHY THIS IS THE IMPORTANT FILE
 *   Everything else in Audience+ that describes on-site behaviour used to require the brand's
 *   developer to deploy a tag. In practice that is the step that never happens. GA4 and Search
 *   Console are already on virtually every client site, and Windsor already brokers both under the
 *   key Audience+ holds — so this module gets real sessions, channels, landing pages, geography and
 *   search demand with NOTHING added to the client's website.
 *
 * WHAT IT IS NOT
 *   GA4 is aggregate, not per-visitor. It cannot identify a person, replay a session, or attach
 *   behaviour to a named lead — that still needs the tag. So this is the measurement floor, not a
 *   replacement for first-party capture, and `siteCapabilities()` in ./queries states which reads it
 *   can and cannot support. Nothing here is ever presented as per-person data.
 *
 * SHAPE
 *   One Windsor call per dimension, stored dimension-keyed (see schema/firstparty.sql). Each pull
 *   replaces its own window for its own (account, dim) so re-running is always safe and never
 *   double counts.
 */

const n = (v: unknown) => Number(v) || 0;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const DAYS = 90;
/** Long-tail guard: keep the pages/queries that carry the volume, discard the noise. */
const TOP_PAGES = 200;
const TOP_QUERIES = 500;

export type PullResult = { ok: boolean; rows: number; messages: string[] };

type Dim = "channel" | "source_medium" | "landing_page" | "region" | "device" | "total";

/** GA4 dimension → the Windsor field that produces it. `null` = no dimension (period total). */
const GA4_DIMS: { dim: Dim; field: string | null }[] = [
  { dim: "total", field: null },
  { dim: "channel", field: "session_default_channel_group" },
  { dim: "source_medium", field: "session_source_medium" },
  { dim: "device", field: "devicecategory" },
  { dim: "region", field: "region" },
  { dim: "landing_page", field: "landing_page" },
];

/**
 * GA4 metrics. `average_session_duration` is an AVERAGE, so it is multiplied by that row's sessions
 * on the way in and stored as total seconds — otherwise summing rows would be meaningless.
 */
const GA4_METRICS = ["sessions", "engaged_sessions", "users", "newusers", "screen_page_views", "conversions", "average_session_duration"];

type SiteRow = {
  account_id: string; account_name: string; date: string; dim: Dim; val: string;
  sessions: number; engaged_sessions: number; users: number; new_users: number;
  views: number; conversions: number; duration_s: number;
};

export async function pullSiteAnalytics(tenantId: string): Promise<PullResult> {
  const key = await windsorKey(tenantId);
  if (!key) return { ok: false, rows: 0, messages: ["No Windsor.ai API key saved."] };
  const sel = (await adsSettings(tenantId)).windsor ?? {};
  const accounts = sel.googleanalytics4 ?? [];
  const result: PullResult = { ok: true, rows: 0, messages: [] };
  if (!accounts.length) return { ok: true, rows: 0, messages: ["No GA4 property selected for this brand."] };

  const to = new Date();
  const from = new Date(to.getTime() - DAYS * 864e5);

  for (const { dim, field } of GA4_DIMS) {
    const fields = ["account_id", "account_name", "date", ...(field ? [field] : []), ...GA4_METRICS];
    const r = await windsorGet(key, "googleanalytics4", fields, { from: iso(from), to: iso(to), accounts });
    if (!r.ok) {
      result.ok = false;
      result.messages.push(`GA4 ${dim}: ${r.error}`);
      continue;
    }
    const agg = new Map<string, SiteRow>();
    for (const row of r.rows) {
      const account_id = String(row.account_id ?? "");
      if (!accounts.includes(account_id)) continue; // defence in depth on brand scoping
      const date = String(row.date ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      // An empty dimension value is real in GA4 ("(not set)"), so it is kept under an explicit label
      // rather than dropped — a silently missing slice would make the totals disagree.
      const val = field ? String(row[field] ?? "").trim() || "(not set)" : "all";
      const k = `${account_id}|${date}|${val}`;
      const a = agg.get(k) ?? {
        account_id, account_name: String(row.account_name ?? account_id), date, dim, val,
        sessions: 0, engaged_sessions: 0, users: 0, new_users: 0, views: 0, conversions: 0, duration_s: 0,
      };
      const sessions = n(row.sessions);
      a.sessions += sessions;
      a.engaged_sessions += n(row.engaged_sessions);
      a.users += n(row.users);
      a.new_users += n(row.newusers);
      a.views += n(row.screen_page_views);
      a.conversions += n(row.conversions);
      a.duration_s += n(row.average_session_duration) * sessions;
      agg.set(k, a);
    }
    let rows = [...agg.values()];
    if (dim === "landing_page") rows = keepTop(rows, (x) => x.val, (x) => x.sessions, TOP_PAGES);
    await writeSite(tenantId, dim, iso(from), rows);
    result.rows += rows.length;
    result.messages.push(`GA4 ${dim}: ${rows.length} rows`);
  }
  await stamp(tenantId, "lastSitePull", result);
  return result;
}

/** Keep only the top `limit` values of a dimension by total metric, across all dates. */
function keepTop<T>(rows: T[], valOf: (r: T) => string, metric: (r: T) => number, limit: number): T[] {
  const total = new Map<string, number>();
  for (const r of rows) total.set(valOf(r), (total.get(valOf(r)) ?? 0) + metric(r));
  if (total.size <= limit) return rows;
  const keep = new Set([...total.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([v]) => v));
  return rows.filter((r) => keep.has(valOf(r)));
}

async function writeSite(tenantId: string, dim: Dim, fromIso: string, rows: SiteRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from site_daily where tenant_id = $1 and dim = $2 and date >= $3::date`, [tenantId, dim, fromIso]);
    for (let i = 0; i < rows.length; i += 2000)
      await q.q(
        `insert into site_daily (tenant_id, account_id, account_name, date, dim, val, sessions, engaged_sessions, users, new_users, views, conversions, duration_s)
         select $1::uuid, account_id, account_name, date, dim, val, sessions, engaged_sessions, users, new_users, views, conversions, duration_s
           from jsonb_to_recordset($2::jsonb) as x(account_id text, account_name text, date date, dim text, val text,
             sessions float8, engaged_sessions float8, users float8, new_users float8, views float8, conversions float8, duration_s float8)
         on conflict (tenant_id, account_id, date, dim, val) do update set
           sessions = excluded.sessions, engaged_sessions = excluded.engaged_sessions, users = excluded.users,
           new_users = excluded.new_users, views = excluded.views, conversions = excluded.conversions,
           duration_s = excluded.duration_s, account_name = excluded.account_name, pulled_at = now()`,
        [tenantId, JSON.stringify(rows.slice(i, i + 2000))],
      );
  });
}

// ───────────────────────── Search Console ─────────────────────────

type SDim = "branded" | "device" | "country" | "total";
/**
 * `branded` is deliberately ABSENT here. Windsor offers a branded_vs_nonbranded field, but it tests
 * for the domain string in the query, which misclassifies nearly every real brand search (see
 * ./brand.ts). The daily brand series is instead derived from query-level data further down.
 */
const GSC_DIMS: { dim: SDim; field: string | null }[] = [
  { dim: "total", field: null },
  { dim: "device", field: "device" },
  { dim: "country", field: "country" },
];
const GSC_METRICS = ["clicks", "impressions", "position"];

type SearchRow = { site: string; date: string; dim: SDim; val: string; clicks: number; impressions: number; position: number | null };

export async function pullSearchConsole(tenantId: string): Promise<PullResult> {
  const key = await windsorKey(tenantId);
  if (!key) return { ok: false, rows: 0, messages: ["No Windsor.ai API key saved."] };
  const sel = (await adsSettings(tenantId)).windsor ?? {};
  const sites = sel.searchconsole ?? [];
  const result: PullResult = { ok: true, rows: 0, messages: [] };
  if (!sites.length) return { ok: true, rows: 0, messages: ["No Search Console property selected for this brand."] };

  const to = new Date();
  const from = new Date(to.getTime() - DAYS * 864e5);

  for (const { dim, field } of GSC_DIMS) {
    const fields = ["account_id", "date", ...(field ? [field] : []), ...GSC_METRICS];
    const r = await windsorGet(key, "searchconsole", fields, { from: iso(from), to: iso(to), accounts: sites });
    if (!r.ok) {
      result.ok = false;
      result.messages.push(`Search Console ${dim}: ${r.error}`);
      continue;
    }
    // position is an average — accumulate impression-weighted, then divide.
    const agg = new Map<string, SearchRow & { posW: number }>();
    for (const row of r.rows) {
      const site = String(row.account_id ?? "");
      if (!sites.includes(site)) continue;
      const date = String(row.date ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const val = field ? String(row[field] ?? "").trim() || "(not set)" : "all";
      const k = `${site}|${date}|${val}`;
      const a = agg.get(k) ?? { site, date, dim, val, clicks: 0, impressions: 0, position: null, posW: 0 };
      const imp = n(row.impressions);
      a.clicks += n(row.clicks);
      a.impressions += imp;
      a.posW += n(row.position) * imp;
      agg.set(k, a);
    }
    const rows: SearchRow[] = [...agg.values()].map(({ posW, ...x }) => ({ ...x, position: x.impressions > 0 ? posW / x.impressions : null }));
    await writeSearch(tenantId, dim, iso(from), rows);
    result.rows += rows.length;
    result.messages.push(`Search Console ${dim}: ${rows.length} rows`);
  }

  // Query level: aggregated over the whole window, not per day (query × date is tens of thousands of
  // rows for no analytical gain).
  // Brand tokens come from the tenant, not from Windsor: its branded_vs_nonbranded field tests for
  // the DOMAIN in the query ("komaki.in"), so it calls the query "komaki" non-branded. See ./brand.ts.
  const brand = await tx([tenantId], (q) =>
    q.one<{ name: string; domain: string | null; extra: string[] | null }>(
      `select name, domain, (select array_agg(x) from jsonb_array_elements_text(coalesce(settings->'brandTerms','[]'::jsonb)) x) extra
         from tenants where id = $1`, [tenantId]),
  );
  const terms = brandTerms({ name: brand?.name, domain: brand?.domain ?? sites[0], extra: brand?.extra });

  const qr = await windsorGet(key, "searchconsole", ["account_id", "query", ...GSC_METRICS], { from: iso(from), to: iso(to), accounts: sites });
  if (!qr.ok) {
    result.ok = false;
    result.messages.push(`Search Console queries: ${qr.error}`);
  } else {
    const agg = new Map<string, { site: string; query: string; branded: boolean | null; clicks: number; impressions: number; posW: number }>();
    for (const row of qr.rows) {
      const site = String(row.account_id ?? "");
      if (!sites.includes(site)) continue;
      const query = String(row.query ?? "").trim();
      if (!query) continue;
      const k = `${site}|${query}`;
      const a = agg.get(k) ?? { site, query, branded: isBranded(query, terms), clicks: 0, impressions: 0, posW: 0 };
      const imp = n(row.impressions);
      a.clicks += n(row.clicks);
      a.impressions += imp;
      a.posW += n(row.position) * imp;
      agg.set(k, a);
    }
    let qrows = [...agg.values()].map(({ posW, ...x }) => ({ ...x, position: x.impressions > 0 ? posW / x.impressions : null }));
    qrows = keepTop(qrows, (x) => x.query, (x) => x.impressions, TOP_QUERIES);
    await tx([tenantId], async (q) => {
      await q.q(`delete from search_query where tenant_id = $1 and window_from = $2::date`, [tenantId, iso(from)]);
      for (let i = 0; i < qrows.length; i += 2000)
        await q.q(
          `insert into search_query (tenant_id, site, window_from, window_to, query, branded, clicks, impressions, position)
           select $1::uuid, site, $2::date, $3::date, query, branded, clicks, impressions, position
             from jsonb_to_recordset($4::jsonb) as x(site text, query text, branded boolean, clicks float8, impressions float8, position float8)
           on conflict (tenant_id, site, window_from, query) do update set
             clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position, pulled_at = now()`,
          [tenantId, iso(from), iso(to), JSON.stringify(qrows.slice(i, i + 2000))],
        );
    });
    result.rows += qrows.length;
    result.messages.push(`Search Console queries: ${qrows.length} rows (brand terms: ${terms.join(", ") || "none derived"})`);
  }

  // Daily brand series, derived properly. query x date is far too much to STORE (tens of thousands of
  // rows for no analytical gain), but it is fine to FETCH and collapse in memory to two rows a day:
  // branded and non-branded. That gives a correct brand-demand trend at trivial storage cost.
  const dr = await windsorGet(key, "searchconsole", ["account_id", "date", "query", "clicks", "impressions", "position"], { from: iso(from), to: iso(to), accounts: sites });
  if (!dr.ok) {
    result.ok = false;
    result.messages.push(`Search Console brand trend: ${dr.error}`);
  } else {
    const agg = new Map<string, SearchRow & { posW: number }>();
    for (const row of dr.rows) {
      const site = String(row.account_id ?? "");
      if (!sites.includes(site)) continue;
      const date = String(row.date ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const query = String(row.query ?? "");
      if (!query) continue;
      const val = isBranded(query, terms) ? "branded" : "nonbranded";
      const k = `${site}|${date}|${val}`;
      const a = agg.get(k) ?? { site, date, dim: "branded" as SDim, val, clicks: 0, impressions: 0, position: null, posW: 0 };
      const imp = n(row.impressions);
      a.clicks += n(row.clicks);
      a.impressions += imp;
      a.posW += n(row.position) * imp;
      agg.set(k, a);
    }
    const rows: SearchRow[] = [...agg.values()].map(({ posW, ...x }) => ({ ...x, position: x.impressions > 0 ? posW / x.impressions : null }));
    await writeSearch(tenantId, "branded", iso(from), rows);
    result.rows += rows.length;
    result.messages.push(`Search Console brand trend: ${rows.length} rows from ${dr.rows.length.toLocaleString()} query-days`);
  }

  await stamp(tenantId, "lastSitePull", result);
  return result;
}

async function writeSearch(tenantId: string, dim: SDim, fromIso: string, rows: SearchRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from search_daily where tenant_id = $1 and dim = $2 and date >= $3::date`, [tenantId, dim, fromIso]);
    for (let i = 0; i < rows.length; i += 2000)
      await q.q(
        `insert into search_daily (tenant_id, site, date, dim, val, clicks, impressions, position)
         select $1::uuid, site, date, dim, val, clicks, impressions, position
           from jsonb_to_recordset($2::jsonb) as x(site text, date date, dim text, val text, clicks float8, impressions float8, position float8)
         on conflict (tenant_id, site, date, dim, val) do update set
           clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position, pulled_at = now()`,
        [tenantId, JSON.stringify(rows.slice(i, i + 2000))],
      );
  });
}

/** Record the outcome of a pull on the brand so the UI can show when data last arrived. */
async function stamp(tenantId: string, field: "lastSitePull", r: PullResult) {
  await tx([tenantId], (q) =>
    q.q(
      `update tenants set settings = jsonb_set(settings, '{ads}', coalesce(settings->'ads','{}'::jsonb) ||
         jsonb_build_object('windsor', coalesce(settings->'ads'->'windsor','{}'::jsonb) || jsonb_build_object($3::text, $2::jsonb))) where id = $1`,
      [tenantId, JSON.stringify({ at: new Date().toISOString(), rows: r.rows, ok: r.ok, message: r.messages.join(" · ") }), field],
    ),
  );
}

/** Both first-party sources in one call — what the scheduler and the "pull now" button use. */
export async function pullFirstParty(tenantId: string): Promise<PullResult> {
  const [ga, gsc] = await Promise.all([pullSiteAnalytics(tenantId), pullSearchConsole(tenantId)]);
  return { ok: ga.ok && gsc.ok, rows: ga.rows + gsc.rows, messages: [...ga.messages, ...gsc.messages] };
}

export { W_LABEL };
