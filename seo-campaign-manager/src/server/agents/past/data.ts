import "server-only";
import { tx } from "../../db";
import type { AgentCtx } from "../types";

/**
 * First-party exports shared by the past and sales agents. Everything is aggregated in SQL and written to small temp
 * CSVs that pandas reads (and deletes). Demo rows (source = 'demo') are only ever read for the demo brand.
 */

export type FirstPartyMeta = {
  gsc: { rows: number; from: string | null; to: string | null };
  ga4: { rows: number; from: string | null; to: string | null };
  paths: { rows: number; sources: string[] };
  pages: number;
  events: number;
};

export const AI_REFERRER = "(chatgpt\\.com|chat\\.openai\\.com|perplexity\\.ai|claude\\.ai|gemini\\.google\\.com|copilot\\.microsoft\\.com)";
const GA4_SUMS = `sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(users)::float8 users, sum(new_users)::float8 new_users, sum(views)::float8 views,
  sum(key_events)::float8 key_events, sum(leads)::float8 leads, sum(purchases)::float8 purchases, sum(revenue)::float8 revenue, sum(engagement_seconds)::float8 engagement_seconds`;
const GSC_SUMS = `sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(position * impressions)::float8 posw`;

/** Postgres regex (case-insensitive, word-bounded) for the brief's brand terms; null when there are none. */
export function brandPattern(terms: string[]): string | null {
  const ts = [...new Set((terms ?? []).map((t) => String(t ?? "").trim().toLowerCase()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!ts.length) return null;
  return `(^|[^a-z0-9])(${ts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})([^a-z0-9]|$)`;
}

export async function firstPartyMeta(ctx: Pick<AgentCtx, "tenantId" | "campaign">): Promise<FirstPartyMeta> {
  const src = ctx.campaign.is_demo ? "" : `and source <> 'demo'`;
  return tx([ctx.tenantId], async (q) => {
    const range = (t: string, extra: string) =>
      q.one<{ rows: number; from: string | null; to: string | null }>(`select count(*)::int rows, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to" from ${t} where tenant_id = $1 ${src} ${extra}`, [ctx.tenantId]);
    const gsc = (await range("gsc_rows", `and search_type = 'web'`)) ?? { rows: 0, from: null, to: null };
    const ga4 = (await range("ga4_rows", `and channel = 'Organic Search'`)) ?? { rows: 0, from: null, to: null };
    const paths = await q.q<{ source: string; rows: number }>(`select source, count(*)::int rows from ga4_paths where tenant_id = $1 ${src} and channel = 'Organic Search' group by 1`, [ctx.tenantId]);
    const pages = await q.one<{ n: number }>(`select count(*)::int n from ga4_pages where tenant_id = $1 ${src} and channel = 'Organic Search'`, [ctx.tenantId]);
    const events = await q.one<{ n: number }>(`select count(*)::int n from ga4_events where tenant_id = $1 ${src} and channel = 'Organic Search'`, [ctx.tenantId]);
    return { gsc, ga4, paths: { rows: paths.reduce((s, p) => s + p.rows, 0), sources: paths.map((p) => p.source) }, pages: pages?.n ?? 0, events: events?.n ?? 0 };
  });
}

type Want = "past" | "sales";

/**
 * Write the CSV exports. `past` gets everything; `sales` gets the query × page table and the landing-page splits.
 * A query × page table that would pass 600k rows is retried with a rising impression floor (logged — nothing is dropped silently).
 */
export async function exportFirstParty(ctx: AgentCtx, meta: FirstPartyMeta, want: Want): Promise<{ paths: Record<string, string>; notes: string[] }> {
  const t = ctx.tenantId;
  const src = ctx.campaign.is_demo ? "" : `and source <> 'demo'`;
  const paths: Record<string, string> = {};
  const notes: string[] = [];
  const put = async (name: string, sql: string, params: unknown[] = [t]) => {
    const r = await ctx.csv(sql, params);
    paths[name] = r.path;
    return r.rows;
  };
  const bp = brandPattern(ctx.campaign.brand_terms);
  const web = `tenant_id = $1 and search_type = 'web' ${src}`;

  if (meta.gsc.rows > 0 && meta.gsc.to) {
    const to = meta.gsc.to;
    const isBrand = bp ? `(case when query = '' then -1 when lower(query) ~ $2 then 1 else 0 end)::int` : `(case when query = '' then -1 else 0 end)::int`;
    const bparams = bp ? [t, bp] : [t];
    const win = (suffix: string, cond: string) =>
      `coalesce(sum(clicks) filter (where ${cond}),0)::float8 clicks${suffix}, coalesce(sum(impressions) filter (where ${cond}),0)::float8 impressions${suffix}, coalesce(sum(position * impressions) filter (where ${cond}),0)::float8 posw${suffix}`;
    let done = false;
    for (const floor of [0, 5, 25, 100, 500]) {
      try {
        await put("gsc_qp", `select query, page, ${GSC_SUMS}, ${win("_r", `date > $2::date - 90`)}, ${win("_p", `date <= $2::date - 90 and date > $2::date - 180`)}
          from gsc_rows where ${web} group by 1,2 having sum(impressions) >= $3::float8`, [t, to, floor]);
        if (floor) notes.push(`The query × page table was limited to pairs with at least ${floor} impressions in the window (the full table is over 600,000 rows).`);
        done = true;
        break;
      } catch (e) {
        if (!/600000|aggregate in SQL/i.test((e as Error).message)) throw e;
        ctx.log(`Query × page table is too large at an impression floor of ${floor} — raising the floor`);
      }
    }
    if (!done) notes.push("The query × page table could not be exported even with a 500-impression floor — keyword and page tables are empty.");
    if (want === "past") {
      await put("gsc_daily", `select to_char(date,'YYYY-MM-DD') date, ${isBrand} is_brand, ${GSC_SUMS} from gsc_rows where ${web} group by 1,2`, bparams);
      await put("gsc_dev", `select lower(device) device, ${GSC_SUMS} from gsc_rows where ${web} group by 1`);
      await put("gsc_country", `select lower(country) country, ${GSC_SUMS} from gsc_rows where ${web} group by 1`);
      await put("gsc_pos", `select least(greatest(round(position)::int, 1), 50) pos, ${isBrand} is_brand, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions
        from gsc_rows where ${web} and query <> '' group by 1,2`, bparams);
      for (const floor of [0, 50, 500]) {
        try {
          await put("gsc_qm", `select query, to_char(date,'YYYY-MM') "month", sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from gsc_rows
            where ${web} and query <> '' ${floor ? `and query in (select query from gsc_rows where ${web} group by 1 having sum(impressions) >= ${floor})` : ""} group by 1,2`);
          break;
        } catch (e) {
          if (!/600000|aggregate in SQL/i.test((e as Error).message)) throw e;
        }
      }
      await put("gsc_pm", `select page, to_char(date,'YYYY-MM') "month", sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from gsc_rows where ${web} group by 1,2 having sum(impressions) > 0`).catch((e) => {
        notes.push(`Page × month table not exported (${(e as Error).message.slice(0, 80)}) — decayed pages are not computed.`);
      });
    }
  }

  const org = `tenant_id = $1 and channel = 'Organic Search' ${src}`;
  if (meta.ga4.rows > 0) {
    await put("ga4_landing", `select landing_page, to_char(date,'YYYY-MM') "month", ${GA4_SUMS} from ga4_rows where ${org} group by 1,2`);
    await put("ga4_daily", `select to_char(date,'YYYY-MM-DD') date, lower(device) device, ${GA4_SUMS} from ga4_rows where ${org} group by 1,2`);
    await put("ga4_city", `select city, ${GA4_SUMS} from ga4_rows where ${org} group by 1`);
    if (want === "past") {
      await put("ga4_hour", `select (extract(isodow from date)::int - 1) dow, hour, sum(sessions)::float8 sessions, sum(key_events)::float8 key_events from ga4_rows where ${org} and hour is not null group by 1,2`);
      await put("ga4_ai", `select (case when source_medium ~* 'chatgpt|openai' then 'chatgpt' when source_medium ~* 'perplexity' then 'perplexity' when source_medium ~* 'claude' then 'claude'
          when source_medium ~* 'gemini' then 'gemini' else 'copilot' end) engine, sum(sessions)::float8 sessions, sum(key_events)::float8 key_events
        from ga4_rows where tenant_id = $1 ${src} and source_medium ~* $2 group by 1`, [t, AI_REFERRER]);
    } else {
      await put("ga4_landing_device", `select landing_page, lower(device) device, ${GA4_SUMS} from ga4_rows where ${org} group by 1,2`);
      await put("ga4_landing_city", `select landing_page, city, ${GA4_SUMS} from ga4_rows where ${org} group by 1,2`);
    }
  }
  if (meta.pages > 0 && want === "past")
    await put("ga4_pages", `select page_path, sum(views)::float8 views, sum(users)::float8 users, sum(sessions)::float8 sessions, sum(entrances)::float8 entrances, sum(engagement_seconds)::float8 engagement_seconds,
      sum(key_events)::float8 key_events from ga4_pages where ${org} group by 1`);
  if (meta.paths.rows > 0)
    await put("ga4_paths", `select source, landing_page, step, from_page, to_page, sum(sessions)::float8 sessions, sum(conversions)::float8 conversions from ga4_paths where ${org} group by 1,2,3,4,5`);
  if (meta.events > 0)
    await put("ga4_events", `select event_name, page_path, is_key_event, sum(count)::float8 count from ga4_events where ${org} group by 1,2,3`);
  return { paths, notes };
}

/** Algorithm updates for the overlay: the algorithm agent's changelog when it has run, else the stored update log; null when neither exists. */
export async function algoUpdates(ctx: AgentCtx): Promise<{ date: string; engine: string; title: string; kind: string }[] | null> {
  const log = ctx.prior.algorithms?.output?.changelog;
  if (Array.isArray(log) && log.length)
    return log.filter((u): u is Record<string, unknown> => !!u && typeof u === "object").map((u) => ({ date: String(u.date ?? "").slice(0, 10), engine: String(u.engine ?? ""), title: String(u.title ?? ""), kind: String(u.kind ?? "") })).filter((u) => /^\d{4}-\d{2}-\d{2}$/.test(u.date));
  try {
    const rows = await tx([ctx.tenantId], (q) => q.q<{ date: string; engine: string; title: string; kind: string }>(
      `select to_char(date,'YYYY-MM-DD') date, engine, title, kind from algo_updates where date is not null and kind in ('core','spam') order by date desc limit 60`));
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}
