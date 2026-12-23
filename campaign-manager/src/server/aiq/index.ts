import "server-only";
import { tx, type Q } from "../db";
import type { Campaign } from "../campaigns";
import { AGENT_META, type AgentKey } from "../agents/types";
import { summarise } from "../plan-edit";

/**
 * AIQ's knowledge base: everything stored about the brand and its campaign, cut into passages and
 * indexed in Postgres full-text search (a GIN index over a weighted tsvector — title above body).
 * A fingerprint of the sources decides when to rebuild, so asking a question costs one cheap query
 * when nothing has changed and a few hundred milliseconds when something has.
 */

const VERSION = "aiq-1";
type Chunk = { source: string; title: string; body: string };
const inr = (n: number | null | undefined) => (n == null || !isFinite(n) ? "n/a" : Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-IN") : String(Math.round(n * 100) / 100));
const pct = (n: number | null | undefined) => (n == null || !isFinite(n) ? "n/a" : `${(n * 100).toFixed(2)}%`);
const div = (a: number, b: number) => (b ? a / b : null);

/** Split a document on its "## " headings; long sections are cut on paragraph boundaries. */
function sections(md: string, max = 3500): { heading: string; text: string }[] {
  const out: { heading: string; text: string }[] = [];
  for (const part of md.split(/\n(?=## )/)) {
    const m = part.match(/^## (.+)\n?/);
    const heading = m ? m[1].trim() : "Overview";
    let text = (m ? part.slice(m[0].length) : part).trim();
    if (!text) continue;
    let n = 1;
    while (text.length > max) {
      const cut = Math.max(text.lastIndexOf("\n\n", max), text.lastIndexOf("\n", max), Math.floor(max * 0.6));
      out.push({ heading: n > 1 ? `${heading} (part ${n})` : heading, text: text.slice(0, cut).trim() });
      text = text.slice(cut).trim();
      n++;
    }
    out.push({ heading: n > 1 ? `${heading} (part ${n})` : heading, text });
  }
  return out;
}

const table = (rows: Record<string, unknown>[], cols: [string, string, ((v: unknown) => string)?][]) =>
  rows.map((r) => cols.map(([k, label, f]) => `${label} ${f ? f(r[k]) : String(r[k] ?? "")}`).join("; ")).join("\n");

async function fingerprint(q: Q, c: Campaign): Promise<string> {
  const r = await q.one<{ stamp: string }>(
    `select concat_ws('|',
       (select coalesce(max(finished_at)::text, '') from agent_runs where campaign_id = $1),
       (select count(*) || ':' || coalesce(sum(budget), 0) || ':' || coalesce(max(edited_at)::text, '') from plan_items where campaign_id = $1),
       (select count(*) || ':' || coalesce(max(finished_at)::text, '') from plan_reviews where campaign_id = $1),
       (select count(*) || ':' || coalesce(max(created_at)::text, '') from documents where campaign_id = $1),
       (select count(*) from competitor_ads where campaign_id = $1),
       (select count(*) || ':' || coalesce(max(pulled_at)::text, '') from ad_rows where tenant_id = $2),
       (select count(*) from ga4_rows where tenant_id = $2), (select count(*) from gsc_rows where tenant_id = $2),
       (select updated_at::text from campaigns where id = $1),
       (select coalesce(max(created_at)::text, '') from lead_models where tenant_id = $2),
       (select coalesce(max(finished_at)::text, '') from flow_docs where campaign_id = $1)) stamp`, [c.id, c.tenant_id]);
  return `${VERSION}|${r?.stamp ?? ""}`;
}

async function collect(q: Q, c: Campaign): Promise<Chunk[]> {
  const out: Chunk[] = [];
  const add = (source: string, title: string, body: string) => { if (body.trim()) out.push({ source, title: title.slice(0, 200), body: body.trim().slice(0, 6000) }); };
  const cur = c.budget?.currency || "INR";

  add("brief", `Campaign brief — ${c.brand}: ${c.name}`,
    [`Brand: ${c.brand}. Category: ${c.category}. Brand website: ${c.brand_url}. Landing page: ${c.landing_url ?? "not given"}.`, `Campaign period: ${c.start_date ?? "?"} to ${c.end_date ?? "?"}. Geography: ${c.geography}.`,
      `Budget as typed: ${c.budget_text}. Parsed total: ${cur} ${inr(c.budget?.total)}. Monthly split: ${(c.budget?.monthly ?? []).map((m) => `${m.month} ${inr(m.amount)}`).join(", ") || "not given"}.`,
      `Objective as written: ${c.objective}`, `Competitors named: ${c.competitors.map((x) => `${x.name}${x.url ? ` (${x.url})` : ""}`).join(", ") || "none"}.`,
      `Mediums selected: ${c.mediums.map((m) => `${m.platform} — ${m.sub}`).join("; ") || "none"}.`, `Final sales conversion of leads: ${c.sales_conversion_pct != null ? `${c.sales_conversion_pct}%` : "not entered"}.`].join("\n"));

  const runs = await q.q<{ agent: AgentKey; markdown: string | null; mode: string | null; model: string | null; finished_at: string | null; output: Record<string, unknown> | null }>(
    `select agent, markdown, mode, model, finished_at, output from agent_runs where campaign_id = $1 and status = 'done'`, [c.id]);
  for (const r of runs) {
    const label = AGENT_META[r.agent]?.label ?? r.agent;
    const how = r.mode === "llm" ? `written by ${r.model ?? "a model"} on code-computed figures` : "written from computed figures only, no model";
    for (const s of sections(r.markdown ?? "")) add(`agent:${r.agent}`, `${label} — ${s.heading}`, `${s.text}\n(${label} agent, ${how}${r.finished_at ? `, ${String(r.finished_at).slice(0, 10)}` : ""})`);
  }

  const items = await q.q<Record<string, unknown> & { budget: number; platform: string; funnel_stage: string; est_impressions: number | null; est_clicks: number | null; est_leads: number | null; base_budget: number | null; monthly: { month: string; amount: number }[] }>(
    `select * from plan_items where campaign_id = $1 order by sort`, [c.id]);
  items.forEach((i, n) => add("plan:line", `Media plan line ${n + 1} — ${i.campaign_name} (${i.platform} · ${i.medium}, ${i.funnel_stage})`,
    [`Platform: ${i.platform}. Medium/placement: ${i.medium}. Campaign type: ${i.campaign_type}. Funnel stage: ${i.funnel_stage}. Retargeting line: ${i.is_retargeting ? "yes" : "no"}.`,
      `Budget: ${cur} ${inr(i.budget)} (${pct(i.share as number)} of the plan)${i.base_budget != null ? `, changed by the user from the architect's ${inr(i.base_budget)}` : ""}. Monthly phasing: ${i.monthly.map((m) => `${m.month} ${inr(m.amount)}`).join(", ") || "n/a"}.`,
      `Benchmarks used: CPM ${inr(i.cpm as number)}, CPC ${inr(i.cpc as number)}, CPL ${inr(i.cpl as number)}. Projected: impressions ${inr(i.est_impressions)}, clicks ${inr(i.est_clicks)}, leads ${inr(i.est_leads)}.`,
      `Audience: ${i.audience}`, `Targeting: ${i.targeting}`, `Geography: ${i.geo}`, `Communication narrative: ${i.narrative}`, `Formats: ${i.formats}`, `Bidding: ${i.bidding}`,
      `KPI: ${i.kpi} — target: ${i.kpi_target}`, `Funnel outcome: ${i.funnel_outcome}`, `Contribution to the objective: ${i.objective}`, `Rationale: ${i.rationale}`].join("\n")));
  if (items.length) {
    const arch = runs.find((r) => r.agent === "architect")?.output ?? {};
    const t = (arch.totals ?? {}) as { target?: number | null; target_name?: string | null };
    const s = summarise(items, { value: t.target ?? null, name: t.target_name ?? null }, c.budget?.total ?? 0, c.sales_conversion_pct);
    add("plan:totals", "Media plan — totals, overall plan CPL and CPA, split by funnel stage and platform",
      [`Planned budget ${cur} ${inr(s.totals.budget)} across ${s.totals.lines} line items (brief budget ${inr(s.totals.brief_budget)}; difference ${inr(s.totals.vs_brief)}).`,
        `Projected impressions ${inr(s.totals.est_impressions)}, clicks ${inr(s.totals.est_clicks)}, leads ${inr(s.totals.est_leads)}. Target: ${inr(s.totals.target)} ${s.totals.target_name ?? ""} (projection is ${pct(s.totals.vs_target)} of target).`,
        `Overall plan CPL (whole budget ÷ projected leads): ${inr(s.totals.plan_cpl)}. CPL on lead lines only: ${inr(s.totals.blended_cpl_on_lead_lines)}.`,
        `Sales conversion of leads: ${s.totals.sales_conversion_pct != null ? `${s.totals.sales_conversion_pct}%` : "not entered"}. Projected sales: ${inr(s.totals.est_sales)}. Overall plan CPA (whole budget ÷ projected sales): ${inr(s.totals.plan_cpa)}.`,
        `By funnel stage: ${s.by_stage.map((x) => `${x.stage} ${inr(x.budget)} (${x.lines} lines)`).join("; ")}.`, `By platform: ${s.by_platform.map((x) => `${x.platform} ${inr(x.budget)} (${x.lines} lines, ${inr(x.est_leads)} projected leads)`).join("; ")}.`,
        "Projections are each line's budget divided by the cost benchmark for its medium — they are estimates, as reliable as those benchmarks."].join("\n"));
  }

  const reviews = await q.q<{ round: number; remarks: string; deviations: string; must_adhere: string; result: { requirements?: { text: string; status: string; target: string | null; achieved: string | null; explanation: string }[] } | null }>(
    `select round, remarks, deviations, must_adhere, result from plan_reviews where campaign_id = $1 and status = 'done' order by round`, [c.id]);
  for (const r of reviews)
    add("review", `Client review of the plan — round ${r.round}: remarks, requirements and what the rebuild achieved`,
      [`Remarks: ${r.remarks}`, `Deviations noted: ${r.deviations}`, `Must adhere to: ${r.must_adhere}`, ...(r.result?.requirements ?? []).map((v) => `Requirement "${v.text}" — ${v.status.replace("_", " ")}${v.target ? `; asked ${v.target}` : ""}${v.achieved ? `; plan now ${v.achieved}` : ""}. ${v.explanation}`)].join("\n"));

  const docs = await q.q<{ filename: string; analysis: Record<string, unknown> | null; text_excerpt: string | null }>(`select filename, analysis, left(text_excerpt, 12000) text_excerpt from documents where campaign_id = $1 and kind = 'brief'`, [c.id]);
  for (const d of docs) {
    if (d.analysis) add("document", `Uploaded document — ${d.filename}: analysis`, Object.entries(d.analysis).filter(([k]) => k !== "model").map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n"));
    sections(`## ${d.filename}\n${d.text_excerpt ?? ""}`, 3000).forEach((s, k) => add("document", `Uploaded document — ${d.filename}: text (part ${k + 1})`, s.text));
  }

  const comp = await q.q<{ competitor: string; ads: number; active: number; platforms: string; formats: string; ctas: string; first_seen: string | null; last_seen: string | null; estimated: number; headlines: string[] | null; bodies: string[] | null }>(
    `select competitor, count(*)::int ads, count(*) filter (where active)::int active, string_agg(distinct platform || case when medium <> '' then ' · ' || medium else '' end, ', ') platforms,
            string_agg(distinct nullif(format, ''), ', ') formats, string_agg(distinct nullif(cta, ''), ', ') ctas, min(first_seen)::text first_seen, max(last_seen)::text last_seen,
            count(*) filter (where basis = 'estimated')::int estimated,
            (array_agg(distinct nullif(headline, '')) filter (where headline <> ''))[1:18] headlines, (array_agg(distinct left(body, 220)) filter (where body <> ''))[1:8] bodies
       from competitor_ads where campaign_id = $1 group by competitor`, [c.id]);
  for (const x of comp)
    add("competitor_ads", `Competitor ads observed — ${x.competitor}`,
      [`${x.ads} ads recorded for ${x.competitor} (${x.active} marked active), seen between ${x.first_seen ?? "?"} and ${x.last_seen ?? "?"}. ${x.estimated ? `${x.estimated} of these rows are estimates, not observations.` : "All rows are observations."}`,
        `Platforms and placements: ${x.platforms}.`, `Formats: ${x.formats ?? "n/a"}.`, `Calls to action: ${x.ctas ?? "n/a"}.`, `Headlines used: ${(x.headlines ?? []).join(" | ") || "n/a"}`, `Ad copy samples: ${(x.bodies ?? []).join(" | ") || "n/a"}`].join("\n"));

  // Past campaign data — the measured history, pre-aggregated so a cost question is answered from the index alone.
  type Agg = { k1: string; k2: string; spend: number; impressions: number; clicks: number; leads: number; conversions: number; revenue: number };
  const kp = (r: Agg) => `spend ${inr(r.spend)}; impressions ${inr(r.impressions)}; clicks ${inr(r.clicks)}; leads ${inr(r.leads)}; CTR ${pct(div(r.clicks, r.impressions))}; CPC ${inr(div(r.spend, r.clicks))}; CPM ${inr(div(r.spend * 1000, r.impressions))}; CPL ${inr(div(r.spend, r.leads))}; click-to-lead ${pct(div(r.leads, r.clicks))}`;
  const agg = (k1: string, k2: string, limit = 25) => q.q<Agg>(
    `select ${k1} k1, ${k2} k2, sum(spend)::float spend, sum(impressions)::float impressions, sum(clicks)::float clicks, sum(leads)::float leads, sum(conversions)::float conversions, sum(revenue)::float revenue
       from ad_rows where tenant_id = $1 group by 1, 2 order by 3 desc limit ${limit}`, [c.tenant_id]);
  const span = await q.one<{ a: string | null; b: string | null; n: number; spend: number | null; leads: number | null }>(`select min(date)::text a, max(date)::text b, count(*)::int n, sum(spend)::float spend, sum(leads)::float leads from ad_rows where tenant_id = $1`, [c.tenant_id]);
  if (span?.n) {
    const head = `Measured history from the connected ad accounts, ${span.a} to ${span.b} (${span.n.toLocaleString("en-IN")} rows; total spend ${inr(span.spend)}, total leads ${inr(span.leads)}, overall CPL ${inr(div(span.spend ?? 0, span.leads ?? 0))}).`;
    const [pm, camp, month, audience, objective] = await Promise.all([agg("platform", "medium"), agg("platform", "campaign", 30), agg("to_char(date, 'YYYY-MM')", "''", 36), agg("audience", "''", 20), agg("campaign_objective", "''", 12)]);
    add("past", "Past campaign performance by platform and medium (measured: spend, CPL, CPC, CPM, CTR)", `${head}\n${pm.map((r) => `${r.k1} · ${r.k2}: ${kp(r)}`).join("\n")}`);
    add("past", "Past campaign performance by campaign (measured)", `${head}\n${camp.map((r) => `${r.k1} · ${r.k2}: ${kp(r)}`).join("\n")}`);
    add("past", "Past campaign performance by month — seasonality and trend (measured)", `${head}\n${month.sort((a, b) => a.k1.localeCompare(b.k1)).map((r) => `${r.k1}: ${kp(r)}`).join("\n")}`);
    add("past", "Past campaign performance by audience (measured)", `${head}\n${audience.filter((r) => r.k1).map((r) => `${r.k1}: ${kp(r)}`).join("\n")}`);
    add("past", "Past campaign performance by campaign objective (measured)", `${head}\n${objective.filter((r) => r.k1).map((r) => `${r.k1}: ${kp(r)}`).join("\n")}`);
  }

  const ga = await q.q<{ channel: string; sessions: number; engaged: number; leads: number; purchases: number }>(
    `select channel, sum(sessions)::float sessions, sum(engaged_sessions)::float engaged, sum(leads)::float leads, sum(purchases)::float purchases from ga4_rows where tenant_id = $1 group by 1 order by 2 desc limit 15`, [c.tenant_id]);
  if (ga.length) add("ga4", "Website analytics (GA4) by channel — sessions, engagement, leads", table(ga, [["channel", "Channel"], ["sessions", "sessions", (v) => inr(v as number)], ["engaged", "engaged sessions", (v) => inr(v as number)], ["leads", "leads", (v) => inr(v as number)], ["purchases", "purchases", (v) => inr(v as number)]]));
  const lp = await q.q<{ landing_page: string; sessions: number; leads: number }>(`select landing_page, sum(sessions)::float sessions, sum(leads)::float leads from ga4_rows where tenant_id = $1 and landing_page <> '' group by 1 order by 2 desc limit 20`, [c.tenant_id]);
  if (lp.length) add("ga4", "Website analytics (GA4) by landing page — sessions and lead rate", lp.map((r) => `${r.landing_page}: sessions ${inr(r.sessions)}; leads ${inr(r.leads)}; lead rate ${pct(div(r.leads, r.sessions))}`).join("\n"));
  const sq = await q.q<{ query: string; clicks: number; impressions: number; position: number }>(`select query, sum(clicks)::float clicks, sum(impressions)::float impressions, avg(position)::float position from gsc_rows where tenant_id = $1 and query <> '' group by 1 order by 2 desc limit 40`, [c.tenant_id]);
  if (sq.length) add("gsc", "Search Console — top search queries (organic clicks, impressions, average position)", sq.map((r) => `"${r.query}": clicks ${inr(r.clicks)}; impressions ${inr(r.impressions)}; avg position ${r.position.toFixed(1)}`).join("\n"));

  const flow = await q.q<{ kind: string; markdown: string | null; mode: string | null; finished_at: string | null }>(`select kind, markdown, mode, finished_at from flow_docs where campaign_id = $1 and output is not null`, [c.id]);
  const FLOW: Record<string, string> = { design: "Audience flow — designed website journey", audit: "Website audit against the audience flow", live: "Live audience flow intelligence" };
  for (const f of flow)
    for (const s of sections(f.markdown ?? "")) add(`flow:${f.kind}`, `${FLOW[f.kind] ?? f.kind} — ${s.heading}`, `${s.text}\n(${f.mode === "llm" ? "model-written on measured facts" : "from measured facts and rules, no model"}${f.finished_at ? `, ${String(f.finished_at).slice(0, 10)}` : ""})`);

  const lm = await q.one<{ status: string; algo: string | null; metrics: Record<string, unknown> | null; target_accuracy: number }>(`select status, algo, metrics, target_accuracy from lead_models where tenant_id = $1 order by created_at desc limit 1`, [c.tenant_id]);
  if (lm) add("leads", "Lead classification model — status and held-out accuracy", `Status: ${lm.status}. Algorithm: ${lm.algo ?? "n/a"}. Target accuracy ${pct(lm.target_accuracy)}. Held-out metrics: ${JSON.stringify(lm.metrics ?? {}).slice(0, 1500)}`);
  return out;
}

/** Rebuild the index only when its sources have changed. Live site readings (scrape:*) are kept. */
export async function ensureIndex(tenantId: string, c: Campaign): Promise<{ chunks: number; rebuilt: boolean; built_at: string | null; ms: number }> {
  const t0 = Date.now();
  return tx([tenantId], async (q) => {
    const stamp = await fingerprint(q, c);
    const st = await q.one<{ stamp: string | null; chunks: number; built_at: string | null }>(`select stamp, chunks, built_at from aiq_state where campaign_id = $1`, [c.id]);
    if (st?.stamp === stamp) return { chunks: st.chunks, rebuilt: false, built_at: st.built_at, ms: Date.now() - t0 };
    const chunks = await collect(q, c);
    await q.q(`delete from aiq_chunks where campaign_id = $1 and source not like 'scrape:%'`, [c.id]);
    for (let i = 0; i < chunks.length; i += 200)
      await q.q(`insert into aiq_chunks (tenant_id, campaign_id, source, title, body) select $1::uuid, $2::uuid, x.source, x.title, x.body from jsonb_to_recordset($3::jsonb) as x(source text, title text, body text)`, [tenantId, c.id, JSON.stringify(chunks.slice(i, i + 200))]);
    await q.q(`insert into aiq_state (campaign_id, tenant_id, stamp, built_at, chunks) values ($1,$2,$3,now(),$4) on conflict (campaign_id) do update set stamp = $3, built_at = now(), chunks = $4`, [c.id, tenantId, stamp, chunks.length]);
    return { chunks: chunks.length, rebuilt: true, built_at: new Date().toISOString(), ms: Date.now() - t0 };
  });
}

const STOP = new Set("the a an and or but of to in on for with at by from as is are was were be been being it its this that these those what which who whom how why when where do does did can could should would will shall may might must have has had not no yes we our us you your they them their i me my about into than then so if any all each every more most much many some such also only just very over under up down out off again there here".split(" "));

export const queryTerms = (text: string) => [...new Set(text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 24);

export type Hit = { id: number; source: string; title: string; body: string; rank: number };

/** Ranked passages for a question. `must` adds whole sources regardless of wording (the plan totals, a live reading…). */
export async function search(tenantId: string, campaignId: string, queries: string[], opts: { k?: number; must?: string[] } = {}): Promise<Hit[]> {
  const k = opts.k ?? 12;
  const terms = [...new Set(queries.flatMap(queryTerms))].slice(0, 40);
  return tx([tenantId], async (q) => {
    const hits = terms.length
      ? await q.q<Hit>(`select c.id, c.source, c.title, c.body, ts_rank_cd(c.tsv, t.q, 32)::float rank from aiq_chunks c, to_tsquery('english', $2) t(q) where c.campaign_id = $1 and c.tsv @@ t.q order by rank desc limit 60`, [campaignId, terms.map((w) => `${w}:*`).join(" | ")])
      : [];
    // Keep the answer broad-based: no single source may crowd out the rest.
    const per = new Map<string, number>(), picked: Hit[] = [];
    for (const h of hits) {
      const key = h.source.startsWith("agent:") || h.source.startsWith("scrape:") ? h.source : h.source.split(":")[0];
      if ((per.get(key) ?? 0) >= 4) continue;
      per.set(key, (per.get(key) ?? 0) + 1);
      picked.push(h);
      if (picked.length >= k) break;
    }
    for (const m of opts.must ?? []) {
      const extra = await q.q<Hit>(`select id, source, title, body, 0::float rank from aiq_chunks where campaign_id = $1 and (source = $2 or source like $2 || ':%') order by at desc limit 3`, [campaignId, m]);
      for (const e of extra) if (!picked.some((p) => p.id === e.id)) picked.push(e);
    }
    return picked;
  });
}

export const indexStatus = (tenantId: string, campaignId: string) =>
  tx([tenantId], async (q) => ({
    state: await q.one<{ chunks: number; built_at: string | null; model: Record<string, unknown> | null; model_at: string | null }>(`select chunks, built_at, model, model_at from aiq_state where campaign_id = $1`, [campaignId]),
    by_source: await q.q<{ source: string; n: number }>(`select split_part(source, ':', 1) source, count(*)::int n from aiq_chunks where campaign_id = $1 group by 1 order by 2 desc`, [campaignId]),
  }));
