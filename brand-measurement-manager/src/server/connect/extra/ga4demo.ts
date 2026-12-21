import "server-only";
import { tx } from "../../db";
import type { CatalogItem, Route } from "../catalog";
import type { Access } from "../creds";
import { bearer, googleFail, googleHttp } from "../google";
import { eachChunk, type Ledger } from "../pull";
import { insertChunks, type Connection } from "../store";
import { fmt, list, monthStart, mutex, num, OURS, pool, present, Refused, refusal, txt, wScoped, type Log, type Raw, type Win } from "./common";

/**
 * ga4_demo — website visitors by who they are. MONTH grain, ONE dimension per row; `channel` '' = all channels, and
 * for age, gender, new_returning and device additionally one row per session default channel group.
 *
 * Each month is asked WITHOUT a date dimension, so `users` is GA4's own de-duplicated count for that month and value.
 * GA4 withholds rows under its thresholds, so the values of a dimension can add up to less than the site total: what
 * comes back is stored as it is, and a demographic dimension that returns nothing is said so in the pull's messages.
 *
 * FIELD NAMES (Windsor `googleanalytics4`). Confirmed — spelt as sources.ts spells them, which was run against the
 * live API: every metric, `session_default_channel_group`, `devicecategory`, `city`. BEST-EFFORT: the two spellings
 * Windsor uses for GA4 names are tried in turn for the others (`user_age_bracket` / `useragebracket`, …). On the
 * direct and OAuth routes the GA4 Data API's own names are used (userAgeBracket, userGender, brandingInterest, …).
 */

export type Ga4DemoRow = { month: string; dim: string; val: string; channel: string; sessions: number; users: number; new_users: number; engaged_sessions: number; engagement_seconds: number; views: number; key_events: number; revenue: number };
type Dim = { dim: string; label: string; api: string; w: string[]; byChannel?: boolean; demographic?: boolean; cap: number };

export const GA4_DEMO_DIMS: Dim[] = [
  { dim: "age", label: "age", api: "userAgeBracket", w: ["user_age_bracket", "useragebracket"], byChannel: true, demographic: true, cap: 100 },
  { dim: "gender", label: "gender", api: "userGender", w: ["user_gender", "usergender"], byChannel: true, demographic: true, cap: 100 },
  { dim: "interest", label: "interest", api: "brandingInterest", w: ["branding_interest", "brandinginterest"], demographic: true, cap: 500 },
  { dim: "country", label: "country", api: "country", w: ["country"], cap: 300 },
  { dim: "region", label: "region", api: "region", w: ["region"], cap: 500 },
  { dim: "city", label: "city", api: "city", w: ["city"], cap: 200 },
  { dim: "language", label: "language", api: "language", w: ["language"], cap: 200 },
  { dim: "new_returning", label: "new or returning", api: "newVsReturning", w: ["new_vs_returning", "newvsreturning"], byChannel: true, cap: 100 },
  { dim: "device", label: "device", api: "deviceCategory", w: ["devicecategory", "device_category"], byChannel: true, cap: 100 },
  { dim: "os", label: "operating system", api: "operatingSystem", w: ["operating_system", "operatingsystem"], cap: 200 },
  { dim: "browser", label: "browser", api: "browser", w: ["browser"], cap: 200 },
];
const W_CHANNEL = "session_default_channel_group";
const W_METRICS = ["sessions", "engaged_sessions", "totalusers", "newusers", "screen_page_views", "conversions", "purchase_revenue", "user_engagement_duration"];
const API_METRICS = ["sessions", "engagedSessions", "totalUsers", "newUsers", "screenPageViews", "keyEvents", "purchaseRevenue", "userEngagementDuration"];
const EMPTY_VALUE = /^(|unknown|\(not set\)|\(other\))$/i;

/**
 * Rows in Windsor's field names → one row per value (and channel). Several selected properties are summed, as in
 * ga4_rows. Beyond `cap` values per channel only the ones with the most sessions are kept. Pure — exported for the tests.
 */
export function normalizeGa4Demo(rows: Raw[], month: string, dim: string, field: string, withChannel: boolean, cap: number): { rows: Ga4DemoRow[]; cut: number } {
  const by = new Map<string, Ga4DemoRow>();
  for (const r of rows) {
    if (!present(r, field)) continue;
    const val = txt(r[field], 200);
    const channel = withChannel ? txt(r[W_CHANNEL], 120) : "";
    if (withChannel && !channel) continue;
    const row: Ga4DemoRow = {
      month, dim, val, channel, sessions: num(r.sessions), users: num(r.totalusers ?? r.users), new_users: num(r.newusers ?? r.new_users), engaged_sessions: num(r.engaged_sessions),
      engagement_seconds: num(r.user_engagement_duration), views: num(r.screen_page_views ?? r.views), key_events: num(r.conversions ?? r.key_events), revenue: num(r.purchase_revenue ?? r.revenue),
    };
    const k = `${val}\u0001${channel}`;
    const a = by.get(k);
    if (!a) by.set(k, row);
    else for (const m of ["sessions", "users", "new_users", "engaged_sessions", "engagement_seconds", "views", "key_events", "revenue"] as const) a[m] += row[m];
  }
  const all = [...by.values()];
  const seen = new Map<string, number>();
  const kept = all.sort((a, b) => b.sessions - a.sessions || b.users - a.users || a.val.localeCompare(b.val)).filter((r) => {
    const n = (seen.get(r.channel) ?? 0) + 1;
    seen.set(r.channel, n);
    return n <= cap;
  });
  return { rows: kept, cut: all.length - kept.length };
}

/** Replace one dimension × month, for the all-channel rows or for the per-channel rows. Only rows this app pulled are replaced. */
export async function replaceGa4Demo(tenantId: string, source: Route, month: string, dim: string, withChannel: boolean, rows: Ga4DemoRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from ga4_demo where tenant_id = $1 and source in ${OURS} and dim = $2 and month = $3::date and channel ${withChannel ? "<>" : "="} ''`, [tenantId, dim, month]);
    await insertChunks(q,
      `insert into ga4_demo (tenant_id, source, month, dim, val, channel, sessions, users, new_users, engaged_sessions, engagement_seconds, views, key_events, revenue)
       select $1::uuid, $2, month, dim, val, channel, sessions, users, new_users, engaged_sessions, engagement_seconds, views, key_events, revenue
         from jsonb_to_recordset($3::jsonb) as x(month date, dim text, val text, channel text, sessions float8, users float8, new_users float8, engaged_sessions float8, engagement_seconds float8, views float8, key_events float8, revenue float8)`,
      [tenantId, source], rows);
  });
}

/** One GA4 Data API report (direct / OAuth route) → rows in Windsor's field names, keyed by `field`. */
async function apiReport(access: Access & { route: "direct" | "oauth" }, propertyId: string, c: Win, d: Dim, field: string, withChannel: boolean): Promise<Raw[]> {
  const body = {
    dateRanges: [{ startDate: c.from, endDate: c.to }], limit: "10000", keepEmptyRows: false,
    dimensions: [{ name: d.api }, ...(withChannel ? [{ name: "sessionDefaultChannelGroup" }] : [])], metrics: API_METRICS.map((name) => ({ name })),
    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
  };
  const id = propertyId.replace(/^properties\//, "");
  const r = await googleHttp(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(id)}:runReport`, { method: "POST", headers: bearer(access.token), body: JSON.stringify(body), timeoutMs: 180_000 });
  if (!r.ok) googleFail(r, "GA4 report", access.serviceEmail);
  type Cell = { value?: string };
  return ((r.json?.rows as { dimensionValues?: Cell[]; metricValues?: Cell[] }[] | undefined) ?? []).map((x) => {
    const dv = x.dimensionValues ?? [], mv = x.metricValues ?? [];
    const out: Raw = { account_id: propertyId, [field]: dv[0]?.value ?? "" };
    if (withChannel) out[W_CHANNEL] = dv[1]?.value ?? "";
    W_METRICS.forEach((m, i) => (out[m] = Number(mv[i]?.value ?? 0)));
    return out;
  });
}

export async function pullGa4Demo(tenantId: string, conn: Connection, item: CatalogItem, access: Access, months: Win[], log: Log, led?: Ledger): Promise<{ rows: number; notes: string[]; dims: string[] }> {
  const notes: string[] = [];
  if (!months.length) return { rows: 0, notes, dims: [] };
  const ids = conn.accounts.map((a) => a.id);
  const got = new Map<string, number>(); // dim → rows that carry a real value
  const refusedDims = new Set<string>();
  const failed = new Set<string>();
  let rows = 0, stop = false;

  const variants = GA4_DEMO_DIMS.flatMap((d) => [{ d, withChannel: false }, ...(d.byChannel ? [{ d, withChannel: true }] : [])]);
  await pool(variants, 3, async ({ d, withChannel }) => {
    if (stop) return;
    let field: string | null = null;
    const lock = mutex();
    let refused: string | null = null;
    let cut = 0;
    const what = `${d.label}${withChannel ? " by channel" : ""}`;

    const ask = async (c: Win, f: string): Promise<Raw[]> => {
      if (access.route !== "windsor") {
        const out: Raw[] = [];
        for (const a of conn.accounts) out.push(...(await apiReport(access, a.id, c, d, f, withChannel)));
        return out;
      }
      const r = await wScoped(access, "googleanalytics4", "Google Analytics 4", ["account_id", f, ...(withChannel ? [W_CHANNEL] : []), ...W_METRICS], ids, { from: c.from, to: c.to, timeoutMs: 300_000 });
      if (r.dropped.includes(f)) throw new Refused(`Windsor does not recognise the field ${f}`);
      if (withChannel && r.dropped.includes(W_CHANNEL)) throw new Refused(`Windsor does not serve ${f} by channel`);
      return r.rows;
    };

    /** Find the spelling the connector serves, on the month in hand. Sets `field` (and returns that month's rows) or `refused`. */
    const settle = async (c: Win): Promise<Raw[] | null> => {
      let last = "";
      for (const f of access.route === "windsor" ? d.w : [d.w[0]]) {
        try {
          const raw = await ask(c, f);
          field = f;
          return raw;
        } catch (e) {
          const r = refusal(e);
          if (!r) throw e;
          last = r;
        }
      }
      refused = last || "no answer";
      refusedDims.add(d.dim);
      notes.push(`GA4 ${what} not available from this connector: ${refused.slice(0, 220)}`);
      log(`${item.label} (who visits): ${what} is not available — ${refused.slice(0, 160)}`);
      return null;
    };

    const one = async (c: Win): Promise<number> => {
      let raw: Raw[] | null = null;
      // The first month to arrive settles which spelling the connector serves; the months running beside it wait for that.
      if (!field && !refused) raw = await lock(async () => (field || refused ? null : settle(c)));
      if (refused) return 0;
      const f = field as string | null;
      if (!f) return 0;
      if (!raw) raw = await ask(c, f);
      const month = monthStart(c.from);
      const nrm = normalizeGa4Demo(raw, month, d.dim, f, withChannel, d.cap);
      cut += nrm.cut;
      await replaceGa4Demo(tenantId, conn.route, month, d.dim, withChannel, nrm.rows);
      got.set(d.dim, (got.get(d.dim) ?? 0) + nrm.rows.filter((r) => !EMPTY_VALUE.test(r.val)).length);
      return nrm.rows.length;
    };

    const r = await eachChunk(`ga4:demo:${d.dim}${withChannel ? ":channel" : ""}`, months, `${item.label} (by ${what}, monthly)`, log, one, 2, led);
    const failures = r.failures;
    rows += r.rows;
    if (failures.length) {
      failed.add(d.dim);
      notes.push(`GA4 ${what} could not be read for ${failures.length} month(s) (${failures[0].split(": ").slice(1).join(": ").slice(0, 160)}) — it is missing there, not zero, and is fetched again with the next pull`);
    }
    if (cut) notes.push(`GA4 ${d.label}: only the ${fmt(d.cap)} values with the most sessions are stored for each month`);
    if (failures.some((f) => /rejected|no access|isn't attached|no longer has/i.test(f))) stop = true;
  });

  // GA4 answers a demographic report with nothing (or only "unknown") when Google signals is off, or when every row is under its thresholds.
  const some = [...got.values()].some((n) => n > 0);
  if (some)
    for (const d of GA4_DEMO_DIMS.filter((x) => x.demographic && !refusedDims.has(x.dim) && !failed.has(x.dim) && !(got.get(x.dim) ?? 0)))
      notes.push(`GA4 returned no ${d.label} data: Google signals is probably off for this property`);
  else if (!refusedDims.size && !failed.size) notes.push(`GA4 returned no visitor rows for ${months[months.length - 1].from} → ${months[0].to}`);
  const dims = GA4_DEMO_DIMS.filter((d) => (got.get(d.dim) ?? 0) > 0).map((d) => d.label);
  if (rows) log(`${item.label} (who visits): ${fmt(rows)} monthly rows by ${list(dims)}`);
  return { rows, notes: [...new Set(notes)], dims };
}
