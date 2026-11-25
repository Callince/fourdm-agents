import "server-only";
import { sys, tx } from "../db";
import { getCampaign, type Campaign } from "../campaigns";
import { LLMUnavailable, runLLM } from "../llm";
import { runPy } from "../py";
import { factSheet, groundNarrative, narrativePrompt, rulesNarrative } from "./narrative";
import type { Analysis, HistoryPoint, Narrative } from "./types";

/**
 * First-party audience funnel — the continuous part.
 *   tick(tenant, "hourly")  refresh GA4 + Search Console (last 3 days), run the pandas analysis, store a compact
 *                           snapshot, raise an alert when a stage rate falls sharply.
 *   tick(tenant, "report")  the 2-hourly dashboard refresh: the full analysis + the analyst narrative
 *                           (cheap OpenRouter `firstparty` task; rules narrative without a key).
 * Reads happen in one tx, Python / the model run outside any tx, writes happen in another.
 */

export const LOOKBACK_DAYS = 120;
export const KEEP_DAYS = 14;
const KEEP_FULL_REPORTS = 12;
const HEAVY = ["breakdowns", "series", "heatmap", "search", "landing_pages", "fill", "activation", "baseline", "trend", "insights", "narrative", "notes", "assumptions"];

const g = globalThis as unknown as { __pcmFunnel?: Map<string, Promise<RunResult>> };
const inflight = (g.__pcmFunnel ??= new Map());
export const isRefreshing = (campaignId: string) => inflight.has(campaignId);

export type RunResult = { snapshotId: number | null; at: string; kind: "hourly" | "report"; data: Analysis };

export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function isRunning(c: Pick<Campaign, "is_demo" | "start_date" | "end_date">, today = localDate()) {
  return c.is_demo || (!!c.start_date && !!c.end_date && c.start_date <= today && today <= c.end_date);
}

const GA_COLS = ["date", "hour", "channel", "landing_page", "device", "city", "sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue"] as const;
const GSC_COLS = ["date", "query", "clicks", "impressions", "position"] as const;
type Columnar = { columns: readonly string[]; rows: unknown[][] };
const columnar = (cols: readonly string[], rows: Record<string, unknown>[]): Columnar => ({ columns: cols, rows: rows.map((r) => cols.map((c) => r[c] ?? null)) });

/** Everything `funnel_analyze` needs, aggregated in SQL so Python never receives more than it uses. */
export async function loadInputs(tenantId: string, c: Campaign) {
  const since = localDate(new Date(Date.now() - LOOKBACK_DAYS * 86400_000));
  // Honesty rule 3: a synthetic row never reaches a real brand's numbers.
  const demo = c.is_demo;
  return tx([tenantId], async (q) => {
    const ga = await q.q<Record<string, unknown>>(
      `with f as (select * from ga4_rows where tenant_id = $1 and date >= $2::date and ($3::boolean or source <> 'demo')),
            top_city as (select city from f group by city order by sum(sessions) desc limit 30),
            top_lp as (select landing_page from f group by landing_page order by sum(sessions) desc limit 60)
       select to_char(date,'YYYY-MM-DD') date, hour, channel,
              case when landing_page in (select landing_page from top_lp) then landing_page else '(other)' end landing_page, device,
              case when city in (select city from top_city) then city else '(other)' end city,
              sum(sessions)::float sessions, sum(engaged_sessions)::float engaged_sessions, sum(users)::float users, sum(new_users)::float new_users,
              sum(views)::float views, sum(key_events)::float key_events, sum(leads)::float leads, sum(purchases)::float purchases, sum(revenue)::float revenue
       from f group by 1,2,3,4,5,6`, [tenantId, since, demo]);
    const gsc = await q.q<Record<string, unknown>>(
      `with f as (select * from gsc_rows where tenant_id = $1 and date >= $2::date and ($3::boolean or source <> 'demo')),
            top_q as (select query from f group by query order by sum(impressions) desc limit 4000)
       select to_char(date,'YYYY-MM-DD') date, case when query in (select query from top_q) then query else '(other queries)' end query,
              sum(clicks)::float clicks, sum(impressions)::float impressions,
              (case when sum(impressions) > 0 then sum(position * impressions) / sum(impressions) else avg(position) end)::float "position"
       from f group by 1,2`, [tenantId, since, demo]);
    const plan = await q.q<Record<string, unknown>>(
      `select platform, medium, campaign_name, campaign_type, funnel_stage, audience, targeting from plan_items where campaign_id = $1 order by sort limit 200`, [c.id]);
    const paid = await q.q<Record<string, unknown>>(
      `select platform, sum(spend)::float spend, sum(clicks)::float clicks, sum(leads)::float leads,
              (case when sum(clicks) > 0 then sum(spend) / sum(clicks) end)::float cpc, (case when sum(leads) > 0 then sum(spend) / sum(leads) end)::float cpl
       from ad_rows where tenant_id = $1 and date >= (current_date - 90) and ($2::boolean or source <> 'demo') group by platform having sum(spend) > 0`, [tenantId, demo]);
    const brand = await q.one<{ tracking: Record<string, unknown> | null }>(
      `select output->'site'->'tracking' tracking from agent_runs where campaign_id = $1 and agent = 'brand' and status = 'done'`, [c.id]);
    return { ga, gsc, plan, paid, tracking: brand?.tracking ?? null };
  });
}

/** Run the pandas analysis for one campaign. No DB access inside — safe to await. */
export async function analyse(tenantId: string, c: Campaign, onLog?: (l: string) => void): Promise<Analysis> {
  const inp = await loadInputs(tenantId, c);
  const data = await runPy<Analysis>("funnel_analyze", {
    ga4: columnar(GA_COLS, inp.ga), gsc: columnar(GSC_COLS, inp.gsc), brand: c.brand, brand_url: c.brand_url,
    period: { start: c.start_date, end: c.end_date }, today: localDate(), now: new Date().toISOString(),
    plan_items: inp.plan, mediums: c.mediums, tracking: inp.tracking,
    paid: { currency: c.budget?.currency || "INR", by_platform: inp.paid }, currency: c.budget?.currency || "INR",
  }, { timeoutMs: 180_000, onLog });
  data.currency = c.budget?.currency || "INR";
  if (!data.has_data && c.is_demo) data.reason = "The demo brand has no synthetic first-party rows yet — seed the demo data.";
  else if (!data.has_data) data.reason = "No GA4 or Search Console rows are stored for this brand. Connect the accounts and pull data — nothing is filled in for you.";
  return data;
}

export async function narrate(tenantId: string, c: Campaign, a: Analysis, long = false): Promise<Narrative> {
  const rules = rulesNarrative(a);
  if (!a.has_data) return rules;
  const ctx = { brand: c.brand, category: c.category, geography: c.geography, objective: c.objective, period: c.start_date && c.end_date ? `${c.start_date} to ${c.end_date}` : undefined };
  const { system, prompt } = narrativePrompt(a, ctx, long);
  try {
    const r = await runLLM({ tenantId, campaignId: c.id, task: "firstparty", system, prompt, json: true });
    return groundNarrative(r.json, factSheet(a, ctx), rules, r.model);
  } catch (e) {
    if (!(e instanceof LLMUnavailable)) console.error("[firstparty] narrative:", (e as Error).message);
    return rules;
  }
}

/** Compact form kept for hourly snapshots and old reports: enough to draw the funnel filling over time. */
export function lite(a: Analysis): Analysis {
  return {
    has_data: a.has_data, as_of: a.as_of, reason: a.reason, data_to: a.data_to, sources: a.sources, window: a.window, rates: a.rates, leak: a.leak ? { ...a.leak, worst_segments: undefined } : a.leak,
    funnel: a.funnel, kpis: a.kpis?.map((k) => ({ ...k, spark: [] })), rate_drops: a.rate_drops,
    buckets: a.buckets.map((b) => ({ ...b, platform_details: [], caveat: null, expected_detail: null })), activation: [], insights: [], lite: true,
  };
}

async function store(tenantId: string, campaignId: string, kind: "hourly" | "report", data: Analysis) {
  return tx([tenantId], async (q) => {
    const row = await q.one<{ id: string; at: Date }>(
      `insert into funnel_snapshots (tenant_id, campaign_id, kind, data) values ($1,$2,$3,$4::jsonb) returning id, at`, [tenantId, campaignId, kind, JSON.stringify(data)]);
    await q.q(`delete from funnel_snapshots where campaign_id = $1 and at < now() - make_interval(days => $2::int)`, [campaignId, KEEP_DAYS]);
    // Older reports keep the funnel, rates and bucket sizes; the heavy breakdowns live only in the newest few.
    await q.q(
      `update funnel_snapshots set data = (data - $2::text[]) || '{"lite": true}'::jsonb
       where campaign_id = $1 and kind = 'report' and not (data ? 'lite')
         and id not in (select id from funnel_snapshots where campaign_id = $1 and kind = 'report' order by at desc limit $3::int)`, [campaignId, HEAVY, KEEP_FULL_REPORTS]);
    return { id: Number(row!.id), at: new Date(row!.at).toISOString() };
  });
}

async function raiseAlerts(tenantId: string, c: Campaign, a: Analysis) {
  const drops = a.rate_drops?.drops ?? [];
  const day = (a.rate_drops?.as_of_hour ?? a.data_to ?? localDate()).slice(0, 10);
  const keys = drops.slice(0, 3).map((d) => `funnel:${c.id}:${d.key}:${d.segment_dim ?? "all"}:${d.segment ?? "all"}:${day}`);
  await tx([tenantId], async (q) => {
    for (const [i, d] of drops.slice(0, 3).entries())
      await q.q(
        `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'funnel_drop',$2,$3,$4,$5,$6)
         on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
        [tenantId, d.change <= -0.5 ? "critical" : "warning", `${c.brand}: ${d.label}${d.segment ? ` (${d.segment_dim} ${d.segment})` : ""} down ${Math.abs(Math.round(d.change * 100))}%`,
          `${d.text} Basis: ${a.rate_drops?.basis ?? ""}.`, `/funnel?c=${c.id}`, keys[i]]);
    // A drop that is no longer present a day later resolves itself.
    await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and kind = 'funnel_drop' and link = $2 and resolved_at is null and created_at < now() - interval '24 hours' and not (dedupe_key = any($3::text[]))`,
      [tenantId, `/funnel?c=${c.id}`, keys]);
  });
  return keys.length;
}

/**
 * On-demand or scheduled analysis for one campaign. `kind: "report"` (default) writes the full snapshot the
 * dashboard reads; `"hourly"` writes the compact one and raises alerts.
 */
export async function runFunnel(tenantId: string, campaignId: string, opts: { withNarrative?: boolean; kind?: "hourly" | "report"; onLog?: (l: string) => void } = {}): Promise<RunResult> {
  const kind = opts.kind ?? "report";
  const key = `${campaignId}:${kind}`;
  const running = inflight.get(key);
  if (running) return running;
  const job = (async (): Promise<RunResult> => {
    const c = await getCampaign(tenantId, campaignId);
    const data = await analyse(tenantId, c, opts.onLog);
    if (kind === "report") data.narrative = { ...(opts.withNarrative ? await narrate(tenantId, c, data) : rulesNarrative(data)), at: new Date().toISOString() };
    const saved = await store(tenantId, campaignId, kind, kind === "hourly" ? lite(data) : data);
    if (kind === "hourly" && data.has_data) await raiseAlerts(tenantId, c, data).catch((e) => console.error("[firstparty] alerts:", (e as Error).message));
    return { snapshotId: saved.id, at: saved.at, kind, data };
  })();
  inflight.set(key, job);
  inflight.set(campaignId, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
    if (inflight.get(campaignId) === job) inflight.delete(campaignId);
  }
}

/** Scheduler entry point (hourly; `report` every 2nd hour). Never throws — one campaign failing must not stop the rest. */
export async function tick(tenantId: string, kind: "hourly" | "report"): Promise<void> {
  const today = localDate();
  const camps = await tx([tenantId], (q) => q.q<{ id: string; is_demo: boolean }>(
    `select id, is_demo from campaigns where tenant_id = $1 and (is_demo or (start_date <= $2::date and end_date >= $2::date)) order by created_at`, [tenantId, today]));
  if (!camps.length) return;
  if (kind === "hourly") {
    if (camps.some((c) => !c.is_demo)) {
      try {
        const { pullFirstParty } = await import("../connect");
        const r = await pullFirstParty(tenantId);
        if (!r.ok) console.warn(`[firstparty] refresh for ${tenantId}: ${r.messages.join("; ").slice(0, 300)}`);
      } catch (e) {
        console.warn(`[firstparty] refresh failed for ${tenantId} — analysing the rows already stored: ${(e as Error).message}`);
      }
    }
    if (camps.some((c) => c.is_demo)) {
      try {
        const { topUpDemo } = await import("./demo");
        await topUpDemo(tenantId);
      } catch (e) {
        console.warn(`[firstparty] demo top-up: ${(e as Error).message}`);
      }
    }
  }
  for (const c of camps) {
    try {
      await runFunnel(tenantId, c.id, { kind, withNarrative: kind === "report" });
    } catch (e) {
      console.error(`[firstparty] ${kind} tick failed for campaign ${c.id}:`, (e as Error).message);
    }
  }
}

// ───────────── reads for the dashboard ─────────────
export async function latestSnapshots(tenantId: string, campaignId: string) {
  return tx([tenantId], async (q) => {
    const report = await q.one<{ at: Date; data: Analysis }>(`select at, data from funnel_snapshots where campaign_id = $1 and kind = 'report' order by at desc limit 1`, [campaignId]);
    const any = await q.one<{ at: Date; kind: string }>(`select at, kind from funnel_snapshots where campaign_id = $1 order by at desc limit 1`, [campaignId]);
    const hourly = await q.one<{ at: Date }>(`select at from funnel_snapshots where campaign_id = $1 and kind = 'hourly' order by at desc limit 1`, [campaignId]);
    const rows = await q.one<{ ga4: number; gsc: number }>(
      `select (select count(*) from ga4_rows where tenant_id = $1)::int ga4, (select count(*) from gsc_rows where tenant_id = $1)::int gsc`, [tenantId]);
    return { report, analysedAt: any?.at ?? null, hourlyAt: hourly?.at ?? null, rows: rows ?? { ga4: 0, gsc: 0 } };
  });
}

export async function history(tenantId: string, campaignId: string, days = KEEP_DAYS): Promise<HistoryPoint[]> {
  const rows = await tx([tenantId], (q) => q.q<{ id: string; at: Date; kind: "hourly" | "report"; funnel: { key: string; value: number; rate: number | null }[] | null; buckets: { key: string; size: number }[] | null }>(
    `select id, at, kind, data->'funnel' funnel, data->'buckets' buckets from funnel_snapshots
     where campaign_id = $1 and at >= now() - make_interval(days => $2::int) and (data->>'has_data')::boolean order by at`, [campaignId, days]));
  return rows.map((r) => ({
    id: Number(r.id), at: new Date(r.at).toISOString(), kind: r.kind,
    values: Object.fromEntries((r.funnel ?? []).map((s) => [s.key, s.value])),
    rates: Object.fromEntries((r.funnel ?? []).map((s) => [s.key, s.rate])),
    buckets: Object.fromEntries((r.buckets ?? []).map((b) => [b.key, b.size])),
  }));
}

/** Tenants that have something to analyse — for a scheduler that wants the list. */
export async function tenantsWithRunningCampaigns(): Promise<string[]> {
  const rows = await sys<{ tenant_id: string }>(`select distinct tenant_id from campaigns where is_demo or (start_date <= current_date and end_date >= current_date)`);
  return rows.map((r) => r.tenant_id);
}
