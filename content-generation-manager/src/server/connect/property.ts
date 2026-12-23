import "server-only";
import { tx, type Q } from "../db";
import { breathe, mark } from "../lag";
import type { Route } from "./catalog";
import type { Access } from "./creds";
import { isoDate } from "./normalize";
import { rawGa4, rawGsc, rawGscAppearance } from "./sources";
import type { Account } from "./store";
import { normAccount } from "./windsor";

/**
 * Search Console at property grain (the truth layer — python/cgm/truth/grain.py).
 *
 * gsc_rows holds query × page rows: one impression per URL shown. That is the right data for "which page does this
 * query land on" and the wrong data for a query's impressions, CTR and position, because several of a brand's URLs
 * can be on one results page. These pulls ask the same questions WITHOUT the page dimension:
 *   site totals   date                → every click, anonymised queries included
 *   query totals  date × query        → a query's own impressions, clicks and topmost position
 *   appearance    one window          → how much of the visibility is product listings rather than web results
 * They never replace gsc_rows and never fail the main pull: a property-grain pull that cannot be read is a stated
 * gap, and the agents then say their numbers are page-grain.
 */
type Raw = Record<string, unknown>;
export type GscPropertyRow = { site: string; date: string; query: string; search_type: string; clicks: number; impressions: number; position: number };
export type GscAppearanceRow = { site: string; appearance: string; query: string; clicks: number; impressions: number; position: number };

const num = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const txt = (v: unknown, max: number) => (v == null ? "" : String(v).trim().slice(0, max));

/** Rows in Windsor's field names → one row per site, day and query (query '' = the site's totals). Pure — exported for the tests. */
export function normalizeGscProperty(raw: Raw[], accounts: string[], searchType = "web"): GscPropertyRow[] {
  const want = new Set(accounts.map(normAccount));
  const by = new Map<string, GscPropertyRow & { w: number }>();
  for (const r of raw) {
    if (!want.has(normAccount(r.account_id))) continue;
    const d = isoDate(r.date);
    if (!d) continue;
    const g = { site: txt(r.account_id, 300), date: d, query: txt(r.query, 500).toLowerCase(), search_type: searchType, clicks: num(r.clicks), impressions: num(r.impressions), position: num(r.position) };
    const k = [g.site, g.date, g.query].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...g, w: g.position * g.impressions });
    else {
      a.clicks += g.clicks;
      a.w += g.position * g.impressions;
      a.impressions += g.impressions;
      a.position = a.impressions > 0 ? a.w / a.impressions : a.position;
    }
  }
  return [...by.values()].map(({ w: _w, ...r }) => r);
}

/** Pure — exported for the tests. */
export function normalizeGscAppearance(raw: Raw[], accounts: string[]): GscAppearanceRow[] {
  const want = new Set(accounts.map(normAccount));
  const by = new Map<string, GscAppearanceRow & { w: number }>();
  for (const r of raw) {
    if (!want.has(normAccount(r.account_id))) continue;
    const appearance = txt(r.search_appearance, 80).toUpperCase();
    if (!appearance) continue;
    const g = { site: txt(r.account_id, 300), appearance, query: txt(r.query, 500).toLowerCase(), clicks: num(r.clicks), impressions: num(r.impressions), position: num(r.position) };
    const k = [g.site, g.appearance, g.query].join("\u0001");
    const a = by.get(k);
    if (!a) by.set(k, { ...g, w: g.position * g.impressions });
    else {
      a.clicks += g.clicks;
      a.w += g.position * g.impressions;
      a.impressions += g.impressions;
      a.position = a.impressions > 0 ? a.w / a.impressions : a.position;
    }
  }
  return [...by.values()].map(({ w: _w, ...r }) => r);
}

async function chunks<T>(q: Q, sql: string, head: unknown[], rows: T[]) {
  for (let i = 0; i < rows.length; i += 2000) {
    mark(`insert ${Math.min(2000, rows.length - i)} property-grain rows`);
    await q.q(sql, [...head, JSON.stringify(rows.slice(i, i + 2000))]);
  }
}

/** Replace one window of property-grain rows. `kind` keeps the site totals and the query totals of the same days apart. */
export async function replaceGscProperty(tenantId: string, source: Route | "demo", from: string, to: string, kind: "site" | "query", rows: GscPropertyRow[], searchType = "web") {
  const cond = kind === "site" ? "query = ''" : "query <> ''";
  await tx([tenantId], async (q) => {
    await q.q(`delete from gsc_property_totals where tenant_id = $1 and date between $2 and $3 and search_type = $4 and ${cond}`, [tenantId, from, to, searchType]);
    await chunks(
      q,
      `insert into gsc_property_totals (tenant_id, source, site, date, query, search_type, clicks, impressions, position)
       select $1::uuid, $2, site, date, query, search_type, clicks, impressions, position
         from jsonb_to_recordset($3::jsonb) as x(site text, date date, query text, search_type text, clicks float8, impressions float8, position float8)`,
      [tenantId, source], rows.filter((r) => (kind === "site" ? r.query === "" : r.query !== "")));
  });
  await breathe();
}

export async function replaceGscAppearance(tenantId: string, source: Route | "demo", from: string, to: string, rows: GscAppearanceRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from gsc_appearance where tenant_id = $1`, [tenantId]); // one window is kept: the latest
    await chunks(
      q,
      `insert into gsc_appearance (tenant_id, source, site, from_date, to_date, appearance, query, clicks, impressions, position)
       select $1::uuid, $2, site, $3::date, $4::date, appearance, query, clicks, impressions, position
         from jsonb_to_recordset($5::jsonb) as x(site text, appearance text, query text, clicks float8, impressions float8, position float8)`,
      [tenantId, source, from, to], rows);
  });
}

/**
 * One window of site totals and (when `queries`) query totals. Never throws: what could not be read comes back as a
 * note, and the page-grain pull it rides on is unaffected.
 */
export async function pullGscProperty(tenantId: string, route: Route, access: Access, accounts: Account[], win: { from: string; to: string }, queries: boolean): Promise<{ rows: number; notes: string[] }> {
  const sel = accounts.map((a) => a.id);
  const notes: string[] = [];
  let rows = 0;
  try {
    const site = await rawGsc(access, accounts, win.from, win.to, "site", "web");
    notes.push(...site.notes);
    const s = normalizeGscProperty(site.rows.map((r) => ({ ...r, query: "" })), sel);
    await replaceGscProperty(tenantId, route, win.from, win.to, "site", s);
    rows += s.length;
  } catch (e) {
    notes.push(`Search Console site totals for ${win.from} → ${win.to} could not be read (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — clicks on anonymised queries are missing for those days, not zero`);
  }
  if (queries) {
    try {
      const q = await rawGsc(access, accounts, win.from, win.to, "property", "web");
      notes.push(...q.notes);
      const p = normalizeGscProperty(q.rows, sel).filter((r) => r.query !== "");
      await replaceGscProperty(tenantId, route, win.from, win.to, "query", p);
      rows += p.length;
    } catch (e) {
      notes.push(`Search Console query totals at property grain for ${win.from} → ${win.to} could not be read (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — keyword impressions for those days fall back to rows summed over pages (labelled)`);
    }
  }
  return { rows, notes };
}

/** The appearance split for the latest window (28 days). Never throws. */
export async function pullGscAppearance(tenantId: string, route: Route, access: Access, accounts: Account[], win: { from: string; to: string }): Promise<{ rows: number; notes: string[] }> {
  try {
    const r = await rawGscAppearance(access, accounts, win.from, win.to);
    const rows = normalizeGscAppearance(r.rows, accounts.map((a) => a.id));
    if (rows.length) await replaceGscAppearance(tenantId, route, win.from, win.to, rows);
    return { rows: rows.length, notes: r.notes };
  } catch (e) {
    return { rows: 0, notes: [`How the site appeared in search (web results against product listings) could not be read (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — the split is missing, not zero`] };
  }
}

/**
 * The demo brand has no Search Console to ask, so its property-grain rows are derived from its own synthetic rows:
 * site totals from the page totals, query totals from the query rows. In the demo world one URL answers each query,
 * so the two grains agree — which is exactly what a healthy site looks like.
 */
export async function seedDemoProperty(tenantId: string) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from gsc_property_totals where tenant_id = $1 and source = 'demo'`, [tenantId]);
    await q.q(
      `insert into gsc_property_totals (tenant_id, source, site, date, query, search_type, clicks, impressions, position)
       select tenant_id, 'demo', site, date, '', search_type, sum(clicks), sum(impressions), coalesce(sum(position * impressions) / nullif(sum(impressions), 0), 0)
         from gsc_page_totals where tenant_id = $1 and source = 'demo' group by tenant_id, site, date, search_type`, [tenantId]);
    await q.q(
      `insert into gsc_property_totals (tenant_id, source, site, date, query, search_type, clicks, impressions, position)
       select tenant_id, 'demo', site, date, lower(query), search_type, sum(clicks), sum(impressions), coalesce(sum(position * impressions) / nullif(sum(impressions), 0), 0)
         from gsc_rows where tenant_id = $1 and source = 'demo' and query <> '' group by tenant_id, site, date, lower(query), search_type`, [tenantId]);
    await q.q(`analyze gsc_property_totals`);
  });
}

/**
 * The hostnames a GA4 property recorded sessions on in one window (truth layer). Stored so agents can say what share of
 * the GA4 totals belongs to the brand's own site. Never throws.
 */
export async function pullGa4Hosts(tenantId: string, route: Route, access: Access, accounts: Account[], win: { from: string; to: string }): Promise<{ rows: number; notes: string[]; hosts?: { hostname: string; sessions: number }[] }> {
  try {
    const r = await rawGa4(access, accounts, win.from, win.to, "hosts");
    const want = new Set(accounts.map((a) => normAccount(a.id)));
    const by = new Map<string, number>();
    for (const x of r.rows) {
      if (!want.has(normAccount(x.account_id))) continue;
      const h = txt(x.hostname, 200).replace(/^www\./, "").toLowerCase();
      if (h) by.set(h, (by.get(h) ?? 0) + num(x.sessions));
    }
    const rows = [...by.entries()].filter(([, n]) => n > 0).map(([hostname, sessions]) => ({ hostname, sessions }));
    if (!rows.length) return { rows: 0, notes: [...r.notes, "GA4 did not return hostnames, so whether its totals include another site could not be checked"] };
    await tx([tenantId], async (q) => {
      await q.q(`delete from ga4_hosts where tenant_id = $1`, [tenantId]);
      await q.q(`insert into ga4_hosts (tenant_id, source, from_date, to_date, hostname, sessions)
                 select $1::uuid, $2, $3::date, $4::date, hostname, sessions from jsonb_to_recordset($5::jsonb) as x(hostname text, sessions float8)`, [tenantId, route, win.from, win.to, JSON.stringify(rows)]);
    });
    return { rows: rows.length, notes: r.notes, hosts: rows };
  } catch (e) {
    return { rows: 0, notes: [`GA4 hostnames could not be read (${e instanceof Error ? e.message.slice(0, 160) : "error"}) — whether the totals include another site is not checked`] };
  }
}

export type Ga4HostFilter = { host?: string; hostExact?: boolean };
const onBrand = (h: string, brand: string, exact: boolean) => (exact ? h === brand : h === brand || h.endsWith(`.${brand}`));

/**
 * Decide the hostname filter for a GA4 sync (truth layer), and prove it before it is used.
 *   - nothing off the brand's site (under 0.5% of sessions) → no filter is needed;
 *   - otherwise the filter is tried on the same window: its session total must match the brand's share of the
 *     hostname breakdown within 3%. A filter the source ignores or mangles is not used, and the note says so.
 * The decision is stored with the hostname rows so the hourly top-ups and the agents use the same one.
 */
export async function decideGa4HostFilter(tenantId: string, access: Access, accounts: Account[], win: { from: string; to: string }, hosts: { hostname: string; sessions: number }[] | undefined,
  brand: string, exact: boolean): Promise<{ filter: Ga4HostFilter; note: string | null }> {
  const none = async (note: string | null) => {
    await tx([tenantId], (q) => q.q(`update ga4_hosts set filter_host = '', filter_exact = false where tenant_id = $1`, [tenantId])).catch(() => {});
    return { filter: {}, note };
  };
  if (!brand || !hosts?.length) return none(null);
  const total = hosts.reduce((n, h) => n + h.sessions, 0);
  const on = hosts.filter((h) => onBrand(h.hostname, brand, exact)).reduce((n, h) => n + h.sessions, 0);
  if (total <= 0 || on <= 0) return none(on <= 0 && total > 0 ? `This GA4 property recorded no sessions on ${brand} in the last 28 days, so no hostname filter was applied; its totals belong to ${hosts.slice(0, 3).map((h) => h.hostname).join(", ")}` : null);
  const off = 1 - on / total;
  if (off < 0.005) return none(null);
  const others = hosts.filter((h) => !onBrand(h.hostname, brand, exact)).slice(0, 3).map((h) => `${h.hostname} (${Math.round(h.sessions).toLocaleString("en-IN")})`).join(", ");
  try {
    const f = { host: brand, hostExact: exact };
    const d = await rawGa4(access, accounts, win.from, win.to, "daily", f);
    const want = new Set(accounts.map((a) => normAccount(a.id)));
    const got = d.rows.filter((x) => want.has(normAccount(x.account_id))).reduce((n, x) => n + num(x.sessions), 0);
    if (got > 0 && Math.abs(got - on) / on <= 0.03) {
      await tx([tenantId], (q) => q.q(`update ga4_hosts set filter_host = $2, filter_exact = $3 where tenant_id = $1`, [tenantId, brand, exact]));
      return { filter: f, note: `GA4 is limited to sessions on ${brand}${exact ? "" : " and its subdomains"}: ${Math.round(off * 100)}% of this property's sessions were on other hostnames (${others}) and are left out` };
    }
    return none(`${Math.round(off * 100)}% of this GA4 property's sessions are on other hostnames (${others}). A hostname filter was tried and did not return the brand's share (${Math.round(got).toLocaleString("en-IN")} against ${Math.round(on).toLocaleString("en-IN")} expected), so it was not used: GA4 totals include those hostnames`);
  } catch (e) {
    return none(`${Math.round(off * 100)}% of this GA4 property's sessions are on other hostnames (${others}). The hostname filter could not be applied (${e instanceof Error ? e.message.slice(0, 120) : "error"}), so GA4 totals include those hostnames`);
  }
}

/** The filter the last full GA4 sync settled on (for hourly top-ups). */
export async function storedGa4HostFilter(tenantId: string): Promise<Ga4HostFilter> {
  const r = await tx([tenantId], (q) => q.one<{ filter_host: string; filter_exact: boolean }>(`select filter_host, filter_exact from ga4_hosts where tenant_id = $1 and filter_host <> '' limit 1`, [tenantId])).catch(() => null);
  return r?.filter_host ? { host: r.filter_host, hostExact: r.filter_exact } : {};
}
