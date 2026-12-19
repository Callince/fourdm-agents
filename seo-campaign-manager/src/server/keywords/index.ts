import "server-only";
import { sys, tx } from "../db";
import { brandDomain, getCampaign, type Campaign } from "../campaigns";
import { geoOf } from "../geo";
import { runPy } from "../py";
import { dfs } from "../providers";
import type { AgentKey, Prior } from "../agents/types";
import { classifyKeywords, type BoardKeyword, type Classified, type W } from "./board";
import { hostOf, insertRankHistory, providerGate } from "./store";

export type { W, BoardKeyword } from "./board";
export type StatusBoard = W & {
  window: 30 | 60; as_of: string | null; has_data: boolean; tolerance: Record<string, unknown>; by_cluster: Record<string, unknown>[];
  tracked: number; cap: number; sources: string[]; gaps: string[]; worded: number;
};

/*
 * The classification behind the board reads months of Search Console rows and runs the classifier: on a
 * multi-million-row brand that is 1–2 minutes, and this app's embedded database is single-connection, so every
 * other request waits behind it. It is therefore kept until what it is computed from changes (dataVersion), and at
 * most one rebuild per campaign runs at a time, however many people (or scheduler ticks) open the board meanwhile.
 * Each build is also stored (keyword_boards), so after a restart the board is read back instead of rebuilt.
 */
type Built = { epoch: number; version: string; data: Classified; sources: string[]; gaps: string[] };
type BoardState = { done: Map<string, Built>; running: Map<string, { epoch: number; p: Promise<Built> }>; epoch: Map<string, number>; builds: number };
const g = globalThis as unknown as { __scmBoardState?: BoardState };
const st = (g.__scmBoardState ??= { done: new Map(), running: new Map(), epoch: new Map(), builds: 0 });
const epochOf = (id: string) => st.epoch.get(id) ?? 0;
/** After an explicit change (new positions, a re-run keyword agent) the next look waits for a fresh board. The
 *  stored one is marked out of date too, so a restart before the rebuild still rebuilds it. */
export function clearBoardCache(campaignId?: string): Promise<void> {
  for (const id of campaignId ? [campaignId] : [...new Set([...st.done.keys(), ...st.running.keys()])]) {
    st.epoch.set(id, epochOf(id) + 1);
    st.done.delete(id);
  }
  return (campaignId ? sys(`update keyword_boards set version = '' where campaign_id = $1`, [campaignId]) : sys(`update keyword_boards set version = ''`))
    .then(() => {}, (e) => console.error("[keywords] marking the stored board out of date:", (e as Error).message));
}
/** How many boards have been built since the process started (the S3 test checks that reads reuse one). */
export const boardBuilds = () => st.builds;

/** What the board is computed from, read cheaply: the newest stored day of each source, the last agent run, the
 *  tracked list, and the brief fields the classifier uses. It moves about once a day. */
async function dataVersion(tenantId: string, campaign: Campaign): Promise<string> {
  const r = await tx([tenantId], (q) => q.one<{ v: string }>(
    `select concat_ws('|', (select max(date) from gsc_rows where tenant_id = $1 and search_type = 'web'), (select max(date) from rank_history where campaign_id = $2),
       (select max(finished_at) from agent_runs where campaign_id = $2), (select count(*) from tracked_keywords where campaign_id = $2)) v`, [tenantId, campaign.id]));
  return `${r?.v ?? ""}|${JSON.stringify([campaign.brand_terms, campaign.tracked_keywords, brandDomain(campaign)])}`;
}

function build(tenantId: string, campaign: Campaign, version: string): Promise<Built> {
  const epoch = epochOf(campaign.id);
  const cur = st.running.get(campaign.id);
  if (cur && cur.epoch === epoch) return cur.p;
  const p: Promise<Built> = (async () => {
    st.builds++;
    const prior = await priorOf(tenantId, campaign.id, ["past", "brand", "technical"]);
    const { result, sources, gaps } = await classifyKeywords(tenantId, campaign, prior, { limit: Math.max(campaign.tracked_keywords, 1000) });
    const b = { epoch, version, data: result, sources, gaps };
    if (epochOf(campaign.id) !== epoch) return b; // cleared while building → this result is already out of date
    st.done.set(campaign.id, b);
    await tx([tenantId], (q) => q.q(
      `insert into keyword_boards (campaign_id, tenant_id, version, board) values ($1, $2, $3, $4::jsonb)
       on conflict (campaign_id) do update set version = excluded.version, board = excluded.board, built_at = now()`,
      [campaign.id, tenantId, version, JSON.stringify({ data: result, sources, gaps })])).catch((e) => console.error("[keywords] storing the board:", (e as Error).message));
    return b;
  })().finally(() => { if (st.running.get(campaign.id)?.p === p) st.running.delete(campaign.id); });
  st.running.set(campaign.id, { epoch, p });
  return p;
}

/** The board as last stored, when this process has none in memory (after a restart). Not after an explicit change here. */
async function stored(tenantId: string, campaignId: string): Promise<Built | undefined> {
  if (epochOf(campaignId) !== 0) return undefined;
  const r = await tx([tenantId], (q) => q.one<{ version: string; board: { data: Classified; sources: string[]; gaps: string[] } }>(
    `select version, board from keyword_boards where campaign_id = $1`, [campaignId])).catch(() => null);
  if (!r) return undefined;
  const b = { epoch: 0, version: r.version, ...r.board };
  st.done.set(campaignId, b);
  return b;
}

async function priorOf(tenantId: string, campaignId: string, agents: AgentKey[]): Promise<Prior> {
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null }>(
    `select agent, output, '' markdown, mode from agent_runs where campaign_id = $1 and status = 'done' and agent = any($2::text[])`, [campaignId, agents]));
  const p: Prior = {};
  for (const r of rows) p[r.agent] = { output: r.output ?? {}, markdown: "", mode: r.mode };
  return p;
}

/**
 * The keyword status board for one comparison window, from rank_history + gsc_rows, rebuilt when they change.
 * Reasons / actions / strategy the analyser's model worded are reused for a keyword only while its status and the
 * check that fired are unchanged; otherwise the code-written text stands.
 * When newer data has arrived, a person gets the board already built at once and the next look gets the new one;
 * `fresh` (the scheduler's snapshots) waits for the new one instead.
 */
export async function statusBoard(tenantId: string, campaignId: string, window: 30 | 60, opts: { fresh?: boolean } = {}): Promise<StatusBoard> {
  const campaign = await getCampaign(tenantId, campaignId);
  const version = await dataVersion(tenantId, campaign);
  let hit = st.done.get(campaignId) ?? (await stored(tenantId, campaignId));
  if (!hit) hit = await build(tenantId, campaign, version);
  else if (hit.version !== version) {
    const next = build(tenantId, campaign, version);
    if (opts.fresh) hit = await next;
    else next.catch((e) => console.error("[keywords] board rebuild:", (e as Error).message));
  }
  const w = hit.data.windows[String(window)] ?? hit.data.windows["30"];
  const [analyser, tracked] = await Promise.all([
    priorOf(tenantId, campaignId, ["analyser"]),
    tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from tracked_keywords where campaign_id = $1`, [campaignId])),
  ]);
  const worded = new Map<string, BoardKeyword>();
  const aw = ((analyser.analyser?.output?.windows ?? {}) as Record<string, { keywords?: BoardKeyword[] }>)[String(window)];
  for (const k of aw?.keywords ?? []) if (k && typeof k.keyword === "string" && k.worded_by === "model") worded.set(k.keyword, k);
  let n = 0;
  const keywords = (w.keywords as BoardKeyword[]).map((k: BoardKeyword) => {
    const m = worded.get(k.keyword);
    if (!m || m.status !== k.status || m.reason_check !== k.reason_check) return k;
    n++;
    return { ...k, reason: m.reason || k.reason, action: m.action || k.action, strategy: m.strategy || k.strategy, worded_by: "model" as const };
  });
  return { ...w, keywords, window, as_of: hit.data.as_of, has_data: hit.data.has_data, tolerance: hit.data.tolerance, by_cluster: hit.data.by_cluster, tracked: tracked?.n ?? 0, cap: campaign.tracked_keywords, sources: hit.sources, gaps: hit.gaps, worded: n };
}

type DfsSerpItem = { type?: string; rank_group?: number; rank_absolute?: number; domain?: string; url?: string };

/**
 * Append the newest positions for the tracked keywords.
 *  - Search Console: always (free) — every day stored in gsc_rows that rank_history does not have yet.
 *  - DataForSEO live results: only when the campaign is live (the user pressed "Go live"); capped by depth.
 *  - Demo brand: today's synthetic positions from scm.demoworld (no outward call).
 */
export async function refreshRanks(tenantId: string, campaignId: string): Promise<{ gsc: number; dataforseo: number; demo: number; messages: string[] }> {
  const campaign: Campaign = await getCampaign(tenantId, campaignId);
  const messages: string[] = [];
  const gsc = await tx([tenantId], async (q) => {
    const r = await q.q<{ n: number }>(
      `with ins as (
         insert into rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
         select $1, $2, t.keyword, g.date, (sum(g.position * greatest(g.impressions, 1)) / sum(greatest(g.impressions, 1)))::float,
                coalesce((array_agg(g.page order by g.clicks desc, g.impressions desc))[1], ''), 'gsc'
           from tracked_keywords t join gsc_rows g on g.tenant_id = $1 and g.query = t.keyword and g.search_type = 'web'
          where t.campaign_id = $2 and g.date > coalesce((select max(date) from rank_history where campaign_id = $2 and source = 'gsc'), current_date - 180) - 3
          group by t.keyword, g.date
         on conflict (campaign_id, keyword, date, source) do update set position = excluded.position, url = excluded.url
         returning 1)
       select count(*)::int n from ins`, [tenantId, campaignId]);
    return r[0]?.n ?? 0;
  });
  if (!gsc) messages.push("Search Console had no new days for the tracked keywords.");
  let demo = 0, paid = 0;
  if (campaign.is_demo) {
    const d = await runPy<{ rows: [string, string, number, string][] }>("kwselect_demo_ranks", {}, { timeoutMs: 60_000 });
    demo = await insertRankHistory(tenantId, campaignId, d.rows.map(([keyword, date, position, url]) => ({ keyword, date, position, url, source: "demo" })));
    messages.push("Demo brand: today's positions come from the synthetic demo world.");
  } else if (campaign.status === "live") {
    const cap = campaign.depth === "deep" ? campaign.tracked_keywords : Math.min(200, campaign.tracked_keywords);
    const kws = await tx([tenantId], (q) => q.q<{ keyword: string }>(`select keyword from tracked_keywords where campaign_id = $1 order by priority, id limit $2`, [campaignId, cap]));
    const geo = geoOf(campaign);
    const brand = brandDomain(campaign);
    const gaps: string[] = [];
    const gate = providerGate((m) => messages.push(m), gaps);
    const today = new Date().toISOString().slice(0, 10);
    const rows: { keyword: string; date: string; position: number | null; url: string; source: string }[] = [];
    let blocked = false;
    for (const { keyword } of kws) {
      if (blocked) break;
      const res = await gate("live positions for the tracked keywords", () =>
        dfs<{ items?: DfsSerpItem[] }>(tenantId, "/v3/serp/google/organic/live/regular", { keyword, location_code: geo.primary.dfs_location_code, language_code: geo.primary.language_code, device: "mobile", depth: 20 }, { ttlHours: 20 }));
      if (!res) { blocked = true; break; }
      const hit = (res.result[0]?.items ?? []).find((i) => i.type === "organic" && hostOf(i.url ?? i.domain ?? "") === brand);
      rows.push({ keyword, date: today, position: hit?.rank_group ?? null, url: hit?.url ?? "", source: "dataforseo" });
    }
    paid = rows.length ? await insertRankHistory(tenantId, campaignId, rows) : 0;
    if (paid) messages.push(`DataForSEO: ${paid} of ${kws.length} tracked keywords checked today (cap ${cap} at ${campaign.depth} depth).`);
  } else {
    messages.push("Paid rank checks run only once the campaign is live.");
  }
  clearBoardCache(campaignId);
  return { gsc, dataforseo: paid, demo, messages };
}
