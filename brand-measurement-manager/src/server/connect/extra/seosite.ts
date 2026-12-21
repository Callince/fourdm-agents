import "server-only";
import { latestCampaign } from "../../campaigns";
import { tx } from "../../db";
import type { CatalogItem, Route } from "../catalog";
import type { Access } from "../creds";
import { bearer, googleFail, googleHttp } from "../google";
import { isoDate } from "../normalize";
import { eachChunk, windows, type Ledger } from "../pull";
import { insertChunks, type Connection } from "../store";
import { fmt, num, OURS, refusal, wScoped, type Log, type Raw, type Win } from "./common";

/**
 * seo_site_daily — Search Console at SITE grain, one row per day and segment (web search).
 *
 *   total      asked with no query dimension: every click and impression, the queries Google hides included. This is
 *              the authoritative grain; summing gsc_rows undercounts.
 *   brand /    the same per-day totals asked with a query filter on the brief's brand terms, where the source serves
 *   non_brand  one (Google's own API: includingRegex / excludingRegex; Windsor: a `filter` on query — best-effort,
 *              accepted only when the two parts do not add up to more than the total, which is what an ignored filter
 *              would look like). Otherwise DERIVED from gsc_rows by `rebuildSeoSegments`, and labelled as derived:
 *              query rows leave out the rare queries Google withholds and the folded "(long tail)", so it undercounts.
 *
 * Grain discipline (the sibling SEO Campaign Manager's truth layer): a figure is used at the grain it was measured.
 * Site totals never come from query rows; brand + non_brand is NOT the total (the hidden queries are in neither).
 *
 * FIELD NAMES (Windsor `searchconsole`): account_id, date, clicks, impressions, position — all confirmed in sources.ts.
 */

export type SeoSiteRow = { date: string; segment: "total" | "brand" | "non_brand"; clicks: number; impressions: number; position: number | null };
const W_FIELDS = ["account_id", "date", "clicks", "impressions", "position"];
/** Queries that are not a query: the folded tail of a day, and rows with no query at all. */
const NOT_A_QUERY = ["", "(long tail)", "(other)"];

/** The brand terms of the brand's newest brief, lower-cased; one-letter terms are left out (they would match everything). */
export async function brandTermsOf(tenantId: string): Promise<string[]> {
  const c = await latestCampaign(tenantId).catch(() => null);
  return [...new Set((c?.brand_terms ?? []).map((t) => String(t ?? "").trim().toLowerCase()).filter((t) => t.length >= 2))];
}

/** Per-day rows (one per selected property) → one row per day. Position is weighted by impressions. Pure — exported for the tests. */
export function normalizeSeoSite(rows: Raw[], segment: SeoSiteRow["segment"]): SeoSiteRow[] {
  const by = new Map<string, { clicks: number; impressions: number; w: number }>();
  for (const r of rows) {
    const d = isoDate(r.date);
    if (!d) continue;
    const a = by.get(d) ?? { clicks: 0, impressions: 0, w: 0 };
    const imp = num(r.impressions);
    a.clicks += num(r.clicks); a.impressions += imp; a.w += num(r.position) * imp;
    by.set(d, a);
  }
  return [...by].map(([date, a]) => ({ date, segment, clicks: a.clicks, impressions: a.impressions, position: a.impressions > 0 ? a.w / a.impressions : null })).sort((x, y) => x.date.localeCompare(y.date));
}

/** Replace the rows of the given segments for a date window. Only rows this app pulled are replaced. */
export async function replaceSeoSite(tenantId: string, source: Route, from: string, to: string, segments: SeoSiteRow["segment"][], rows: SeoSiteRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from seo_site_daily where tenant_id = $1 and source in ${OURS} and date between $2::date and $3::date and segment = any($4::text[])`, [tenantId, from, to, segments]);
    await insertChunks(q,
      `insert into seo_site_daily (tenant_id, source, date, segment, clicks, impressions, position)
       select $1::uuid, $2, date, segment, clicks, impressions, position from jsonb_to_recordset($3::jsonb) as x(date date, segment text, clicks float8, impressions float8, position float8)`,
      [tenantId, source], rows.filter((r) => segments.includes(r.segment) && r.date >= from && r.date <= to));
  });
}

const reEscape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Per-day totals of web search, optionally only the queries that do / do not contain a brand term. Rows in Windsor's field names. */
async function daily(access: Access, accounts: { id: string }[], c: Win, split?: { terms: string[]; brand: boolean }): Promise<Raw[]> {
  if (access.route === "windsor") {
    let filter: unknown;
    if (split) {
      const parts: unknown[] = [];
      for (const t of split.terms) {
        if (parts.length) parts.push(split.brand ? "or" : "and");
        parts.push(["query", split.brand ? "contains" : "ncontains", t]);
      }
      filter = parts;
    }
    const r = await wScoped(access, "searchconsole", "Search Console", W_FIELDS, accounts.map((a) => a.id), { from: c.from, to: c.to, timeoutMs: 180_000, ...(filter ? { filter } : {}) });
    return r.rows;
  }
  const out: Raw[] = [];
  for (const a of accounts) {
    const body: Record<string, unknown> = { startDate: c.from, endDate: c.to, dimensions: ["date"], type: "web", rowLimit: 25000, dataState: "all" };
    if (split) body.dimensionFilterGroups = [{ filters: [{ dimension: "query", operator: split.brand ? "includingRegex" : "excludingRegex", expression: `(?i)(${split.terms.map(reEscape).join("|")})`.slice(0, 4000) }] }];
    const r = await googleHttp(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(a.id)}/searchAnalytics/query`, { method: "POST", headers: bearer(access.token), timeoutMs: 120_000, body: JSON.stringify(body) });
    if (!r.ok) googleFail(r, "Search Console query", access.serviceEmail);
    for (const x of (r.json?.rows as { keys?: string[]; clicks?: number; impressions?: number; position?: number }[] | undefined) ?? [])
      out.push({ account_id: a.id, date: x.keys?.[0] ?? "", clicks: Number(x.clicks ?? 0), impressions: Number(x.impressions ?? 0), position: Number(x.position ?? 0) });
  }
  return out;
}

const sum = (rows: SeoSiteRow[], k: "clicks" | "impressions") => rows.reduce((t, r) => t + r[k], 0);

export type SegmentRebuild = { days: number; rows: number; from: string | null; to: string | null; terms: string[]; brand_clicks: number; non_brand_clicks: number; message: string };

/**
 * Rebuild the brand / non_brand rows of seo_site_daily FROM gsc_rows, with the brand terms of the brand's newest brief
 * (`campaigns.brand_terms`): a query that contains a brand term is brand, every other named query is non-brand. Re-run
 * it whenever the brand terms change. It is a derivation, not a pull: it undercounts, because query rows leave out the
 * rare queries Google withholds and the day's folded "(long tail)". The `total` rows are never touched.
 * Works per `source` of the query rows, so demo rows stay demo and pulled rows stay pulled.
 */
export async function rebuildSeoSegments(tenantId: string, period?: { from?: string; to?: string }): Promise<SegmentRebuild> {
  const terms = await brandTermsOf(tenantId);
  const from = period?.from ?? "1900-01-01", to = period?.to ?? "2999-12-31";
  if (!terms.length) return { days: 0, rows: 0, from: null, to: null, terms, brand_clicks: 0, non_brand_clicks: 0, message: "Search Console brand / non-brand split: not computed — the measurement brief lists no brand terms" };
  const like = terms.map((t) => `%${t.replace(/[\\%_]/g, "\\$&")}%`);
  const r = await tx([tenantId], async (q) => {
    await q.q(
      `delete from seo_site_daily s where s.tenant_id = $1 and s.segment in ('brand','non_brand') and s.date between $2::date and $3::date
          and s.source in (select distinct source from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2::date and $3::date)`, [tenantId, from, to]);
    return q.one<{ days: number; rows: number; f: string | null; t: string | null; brand: number; non_brand: number }>(
      `with g as (
         select source, date, case when lower(query) like any($4::text[]) then 'brand' else 'non_brand' end segment,
                sum(clicks) clicks, sum(impressions) impressions, sum(position * impressions) w
           from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2::date and $3::date and query <> all($5::text[])
          group by 1, 2, 3),
       i as (
         insert into seo_site_daily (tenant_id, source, date, segment, clicks, impressions, position)
         select $1::uuid, source, date, segment, clicks, impressions, case when impressions > 0 then w / impressions end from g
         returning date, segment, clicks)
       select count(distinct date)::int days, count(*)::int rows, to_char(min(date),'YYYY-MM-DD') f, to_char(max(date),'YYYY-MM-DD') t,
              coalesce(sum(clicks) filter (where segment = 'brand'), 0)::float8 brand, coalesce(sum(clicks) filter (where segment = 'non_brand'), 0)::float8 non_brand from i`,
      [tenantId, from, to, like, NOT_A_QUERY]);
  });
  const days = r?.days ?? 0;
  const message = days
    ? `Search Console brand / non-brand split: derived from query rows (undercounts rare queries) for ${r!.f} → ${r!.t} — ${fmt(Math.round(r!.brand))} brand and ${fmt(Math.round(r!.non_brand))} non-brand clicks on queries containing ${terms.slice(0, 4).map((t) => `“${t}”`).join(", ")}${terms.length > 4 ? ", …" : ""}`
    : "Search Console brand / non-brand split: not computed — no query rows are stored for the period";
  return { days, rows: r?.rows ?? 0, from: r?.f ?? null, to: r?.t ?? null, terms, brand_clicks: r?.brand ?? 0, non_brand_clicks: r?.non_brand ?? 0, message };
}

export async function pullSeoSite(tenantId: string, conn: Connection, item: CatalogItem, access: Access, win: Win, log: Log, led?: Ledger): Promise<{ rows: number; notes: string[] }> {
  const notes: string[] = [];
  const terms = await brandTermsOf(tenantId);
  // null = not tried yet; true = the source serves a query filter; false = it does not (the split is then derived).
  const st: { filtered: boolean | null } = { filtered: terms.length ? null : false };
  let filterWhy = "";
  let split = 0;

  const one = async (c: Win): Promise<number> => {
    const total = normalizeSeoSite(await daily(access, conn.accounts, c), "total");
    await replaceSeoSite(tenantId, conn.route, c.from, c.to, ["total"], total);
    if (st.filtered === false) return total.length;
    try {
      const brand = normalizeSeoSite(await daily(access, conn.accounts, c, { terms, brand: true }), "brand");
      const rest = normalizeSeoSite(await daily(access, conn.accounts, c, { terms, brand: false }), "non_brand");
      // An ignored filter returns the whole site twice. The two parts can never exceed the total.
      const over = (k: "clicks" | "impressions") => sum(brand, k) + sum(rest, k) > sum(total, k) * 1.02 + 1;
      if (over("clicks") || over("impressions")) {
        st.filtered = false;
        filterWhy = "the filtered totals add up to more than the site total, so the filter was not applied";
        return total.length;
      }
      if ((st.filtered as boolean | null) === false) return total.length; // another part of the period has just shown the filter is not served
      st.filtered = true;
      await replaceSeoSite(tenantId, conn.route, c.from, c.to, ["brand", "non_brand"], [...brand, ...rest]);
      split += brand.length + rest.length;
    } catch (e) {
      const r = refusal(e);
      // Once the filter is known to work, a failure is a passing one: let the chunk be retried and owed.
      if (!r || st.filtered === true) throw e;
      st.filtered = false;
      filterWhy = r;
    }
    return total.length;
  };

  const r = await eachChunk("gsc:site", windows(win.from, win.to, 90), `${item.label} (site totals by day)`, log, one, 2, led);
  let rows = r.rows + split;
  if (r.failures.length) notes.push(`Search Console site totals could not be read for ${r.failures.length} part(s) of ${win.from} → ${win.to} (${r.failures[0].split(": ").slice(1).join(": ").slice(0, 160)}) — they are missing there, not zero, and are fetched again with the next pull`);
  if (!terms.length) notes.push("Search Console brand / non-brand split: not computed — the measurement brief lists no brand terms");
  else if (st.filtered === true) notes.push(`Search Console brand / non-brand split: pulled as site totals with a query filter on ${terms.slice(0, 4).map((t) => `“${t}”`).join(", ")}${terms.length > 4 ? ", …" : ""} — queries Google hides are in neither part`);
  else {
    // The filter is not served (or nothing could be read): derive the split from the query rows that were just stored.
    const d = await rebuildSeoSegments(tenantId, win).catch((e) => ({ days: 0, rows: 0, message: `Search Console brand / non-brand split could not be derived (${(e as Error).message?.slice(0, 120)})` }));
    rows += d.rows;
    notes.push(`${d.message}${filterWhy && d.days ? ` · a query filter is not served by this route (${filterWhy.slice(0, 140)})` : ""}`);
  }
  return { rows, notes };
}
