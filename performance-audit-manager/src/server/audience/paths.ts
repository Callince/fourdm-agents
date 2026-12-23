import "server-only";
import { tx } from "../db";

/**
 * Page-to-page paths for the Sankey, from `ga4_paths`.
 *   source "bigquery"      — exact, from the GA4 BigQuery export
 *   source "reconstructed" — an approximation rebuilt from aggregates, always labelled
 * Capped to a readable number of links; the share of sessions the picture covers is returned with it.
 */
export type PathNode = { name: string; step: number; page: string; sessions: number; conversions: number };
export type PathLink = { source: number; target: number; value: number; conversions: number };
export type Paths = {
  source: "bigquery" | "reconstructed" | "none"; nodes: PathNode[]; links: PathLink[]; note: string; scope: "paid" | "all" | "none";
  shown_share: number | null; total_sessions: number; conversions: number; top: { from: string; to: string; step: number; sessions: number; conversions: number }[];
};

const PAID = `(channel in ('Paid Search','Paid Social','Display','Paid Video','Cross-network','Paid Shopping') or channel ~* '(cpc|ppc|paid|display|cpm|video)')`;
export const MAX_LINKS = 28;
export const MAX_STEP = 4;

type Row = { source: string; step: number; from_page: string; to_page: string; sessions: number; conversions: number };

/** Pure: rows → capped Sankey. Nodes are step-indexed so the graph cannot contain a cycle. */
export function buildSankey(rows: Row[], maxLinks = MAX_LINKS, maxStep = MAX_STEP): Pick<Paths, "nodes" | "links" | "shown_share" | "total_sessions" | "conversions" | "top"> {
  const usable = rows.filter((r) => r.step >= 1 && r.step <= maxStep && r.sessions > 0 && r.from_page);
  const total = usable.reduce((s, r) => s + r.sessions, 0);
  const kept = [...usable].sort((a, b) => b.sessions - a.sessions).slice(0, maxLinks);
  const nodes: PathNode[] = [];
  const at = new Map<string, number>();
  const node = (step: number, page: string) => {
    const k = `${step}|${page}`;
    let i = at.get(k);
    if (i == null) {
      i = nodes.length;
      at.set(k, i);
      nodes.push({ name: page, step, page, sessions: 0, conversions: 0 });
    }
    return i;
  };
  const links: PathLink[] = kept.map((r) => {
    const s = node(r.step, r.from_page), t = node(r.step + 1, r.to_page || "(exit)");
    nodes[s].sessions += r.sessions;
    nodes[t].conversions += r.conversions;
    return { source: s, target: t, value: r.sessions, conversions: r.conversions };
  });
  for (const n of nodes) if (!n.sessions) n.sessions = links.filter((l) => nodes[l.target] === n).reduce((s, l) => s + l.value, 0);
  return {
    nodes, links, total_sessions: total, shown_share: total > 0 ? kept.reduce((s, r) => s + r.sessions, 0) / total : null,
    conversions: usable.filter((r) => r.step === 1).reduce((s, r) => s + r.conversions, 0) || usable.reduce((s, r) => s + r.conversions, 0),
    top: kept.slice(0, 10).map((r) => ({ from: r.from_page, to: r.to_page || "(exit)", step: r.step, sessions: r.sessions, conversions: r.conversions })),
  };
}

export async function pathsFor(tenantId: string, campaignId: string, window: { from: string | null; to: string | null }, f: { platform?: string; campaign?: string } = {}): Promise<Paths> {
  const none = (note: string): Paths => ({ source: "none", nodes: [], links: [], note, scope: "none", shown_share: null, total_sessions: 0, conversions: 0, top: [] });
  const rows = await tx([tenantId], async (q) => {
    const params: unknown[] = [tenantId, window.from ?? "1900-01-01", window.to ?? "2999-12-31"];
    let where = `tenant_id = $1 and to_date >= $2::date and from_date <= $3::date`;
    if (f.platform || f.campaign) {
      params.push(campaignId, f.platform ?? null, f.campaign ?? null);
      where += ` and campaign <> '' and (campaign in (select ga4_campaign from fact_ga4_daily where campaign_id = $4 and ($5::text is null or platform = $5) and ($6::text is null or campaign = $6))
                   or ($6::text is not null and lower(campaign) = lower($6)))`;
    }
    const sql = (extra: string) => `select source, step::int step, from_page, to_page, sum(sessions)::float8 sessions, sum(conversions)::float8 conversions from ga4_paths where ${where} ${extra} group by 1,2,3,4`;
    const paid = await q.q<Row>(sql(`and ${PAID}`), params);
    if (paid.length || f.platform || f.campaign) return { rows: paid.length ? paid : f.platform || f.campaign ? await q.q<Row>(sql(""), params) : paid, scope: "paid" as const };
    return { rows: await q.q<Row>(sql(""), params), scope: "all" as const };
  });
  if (!rows.rows.length)
    return none(f.platform || f.campaign
      ? "No path rows carry this campaign — paths by campaign need the GA4 BigQuery export with the campaign on each session."
      : "No path data. Page-to-page paths need the GA4 BigQuery export (exact) or a reconstruction from page aggregates; neither is loaded for this brand.");
  const source = rows.rows.some((r) => r.source === "bigquery") ? "bigquery" : "reconstructed";
  const use = rows.rows.filter((r) => (source === "bigquery" ? r.source === "bigquery" : r.source !== "bigquery"));
  const s = buildSankey(use);
  const scope = rows.scope;
  const note = `${source === "bigquery" ? "Exact paths from the GA4 BigQuery export" : "Reconstructed from page aggregates — an approximation, not observed paths"}; ${scope === "paid" ? "paid-channel sessions" : "all channels (no path rows are marked as a paid channel)"}; ` +
    `the first steps of the session and the largest page-to-page moves only (the share of the flow shown is given beside the chart).`;
  return { source, scope, note, ...s };
}
