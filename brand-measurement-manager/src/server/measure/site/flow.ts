import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { withCleanup, GA4_PAID } from "@/server/features/fx";
import { cached } from "../cache";
import type { Scope } from "../period";
import type { FlowResult } from "@/components/measure/site/types";
import { noDataGap, sides, sitePagesCsv } from "./common";

/**
 * ga4_paths rows carry their own date span (a pull stores one span; the demo stores months). A row counts in a period by
 * the share of its days that fall inside it: 1 when it lies wholly inside, a fraction when it straddles an edge.
 */
const PATH_JOIN = `
  join (values ('now', $2::date, $3::date), ('before', $4::date, $5::date)) as p(side, f, t) on g.from_date <= p.t and g.to_date >= p.f
  cross join lateral (select (least(p.t, g.to_date) - greatest(p.f, g.from_date) + 1)::float8 / greatest(1, g.to_date - g.from_date + 1)::float8 as w) w`;
const pathFilter = (channel: string, campaign: string) => `g.tenant_id = $1${channel ? " and g.channel = $6" : ""}${campaign ? ` and g.campaign = $${channel ? 7 : 6}` : ""}`;
const filterParams = (channel: string, campaign: string) => [...(channel ? [channel] : []), ...(campaign ? [campaign] : [])];

export type FlowOpts = { channel?: string; campaign?: string; fresh?: boolean };

/** The sums the flow must reconcile with (also used by the tests): weighted sessions of the stored path rows for the period. */
export async function pathTotals(s: Scope, o: FlowOpts = {}): Promise<{ sessions: number; exits: number; rows: number; partial: number }> {
  const channel = o.channel ?? "", campaign = o.campaign ?? "";
  const r = await tx([s.tenantId], (q) => q.one<{ sessions: number; exits: number; rows: number; partial: number }>(
    `select coalesce(sum(g.sessions * w.w),0)::float8 sessions, coalesce(sum(g.sessions * w.w) filter (where g.to_page in ('(exit)','')),0)::float8 exits, count(*)::int rows,
            count(*) filter (where w.w < 1)::int partial
       from ga4_paths g ${PATH_JOIN} where ${pathFilter(channel, campaign)} and p.side = 'now' and g.sessions > 0 and g.from_page <> ''`, [...sides(s), ...filterParams(channel, campaign)]));
  return r ?? { sessions: 0, exits: 0, rows: 0, partial: 0 };
}

async function compute(s: Scope, channel: string, campaign: string): Promise<FlowResult> {
  const [paths, pages, meta, filters] = await Promise.all([
    exportCsv(s.tenantId,
      `select p.side, g.source, g.landing_page, g.step, g.from_page, g.to_page, sum(g.sessions * w.w)::float8 sessions, sum(g.conversions * w.w)::float8 conversions
         from ga4_paths g ${PATH_JOIN} where ${pathFilter(channel, campaign)} group by 1, 2, 3, 4, 5, 6`, [...sides(s), ...filterParams(channel, campaign)]),
    sitePagesCsv(s),
    pathTotals(s, { channel, campaign }),
    tx([s.tenantId], async (q) => ({
      span: await q.one<{ f: string | null; t: string | null }>(`select to_char(min(from_date),'YYYY-MM-DD') f, to_char(max(to_date),'YYYY-MM-DD') t from ga4_paths where tenant_id = $1`, [s.tenantId]),
      channels: await q.q<{ channel: string; sessions: number }>(
        `select g.channel, sum(g.sessions)::float8 sessions from ga4_paths g where g.tenant_id = $1 and g.step = 1 and g.from_date <= $3::date and g.to_date >= $2::date group by 1 order by 2 desc limit 20`, [s.tenantId, s.period.from, s.period.to]),
      campaigns: await q.q<{ campaign: string; channel: string }>(
        `select campaign, min(channel) channel from (select g.campaign, g.channel, g.sessions, ${GA4_PAID.replace(/source_medium/g, "''")} paid from ga4_paths g
           where g.tenant_id = $1 and g.from_date <= $3::date and g.to_date >= $2::date and g.campaign not in ('', '(not set)', '(organic)', '(direct)', '(referral)')) x
          where paid group by 1 order by sum(sessions) desc limit 40`, [s.tenantId, s.period.from, s.period.to]),
    })),
  ]);
  const py = await withCleanup([paths.path, pages.path], () => runPy<Omit<FlowResult, "prorated" | "span" | "filters" | "channel" | "campaign">>("sitemove_flow", { paths: paths.path, pages: pages.path, top_n: 6, max_depth: 3 }, { timeoutMs: 120_000 }));
  const gaps = [...py.gaps];
  const span = filters.span?.f && filters.span.t ? { from: filters.span.f, to: filters.span.t } : null;
  if (!py.page) {
    gaps.unshift(span
      ? `No page-to-page steps are stored for ${s.period.from} → ${s.period.to}${channel || campaign ? " with this filter" : ""}. The audience flow is stored for ${span.from} → ${span.to}.`
      : await noDataGap(s, "page-to-page steps"));
  } else {
    if (!py.exact) gaps.push("The flow is reconstructed from GA4 aggregates, not read from session paths. Link the GA4 property to BigQuery (GA4 Admin → BigQuery links) for exact paths; the next refresh then uses them.");
    if (meta.partial > 0) gaps.push("Some stored flow rows cover a longer span than this period. They are counted in proportion to the days they share with it, which assumes the flow was even across their span.");
  }
  return { ...py, gaps, prorated: meta.partial > 0, span, channel, campaign, filters: { channels: filters.channels.map((c) => c.channel).filter(Boolean), campaigns: filters.campaigns } };
}

/** The page-to-page flow of the period: Sankey nodes and links by page and by page type, entries, exits, drop-off, routes to a key event. */
export function flow(s: Scope, o: FlowOpts = {}): Promise<FlowResult> {
  const channel = (o.channel ?? "").slice(0, 200), campaign = (o.campaign ?? "").slice(0, 300);
  return cached(s, "site.flow", `${s.compareMode}|${channel}|${campaign}`, () => compute(s, channel, campaign), { fresh: o.fresh });
}
