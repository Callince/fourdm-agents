// S5 and S6 on a REAL-SIZED account: the canonical layer of a live brand (hundreds of campaigns, tens of thousands
// of daily rows, 200k search terms, 700k keyword rows) loaded from CSV files into a scratch database.
// The demo brand is far too small to show what a real account does to these two stages.
//   REAL_DIR=<folder with facts.csv dim.csv ga4.csv reach.csv terms.csv> PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/real-size-test.mts
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";
import { runAgent } from "@/server/agents/pipeline";

const dir = process.env.REAL_DIR;
if (!dir || !fs.existsSync(path.join(dir, "facts.csv"))) { console.log("REAL_DIR has no facts.csv — nothing to test"); process.exit(0); }
const { agencyId, campaignId: demoCid } = await fixture();
const t = await createTenant(agencyId, { name: "Real Size Brand", domain: "real-size.example", industry: "Two-wheelers", isDemo: false });
const cols = (await sys<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'campaigns' and column_name not in ('id','tenant_id','start_date','end_date','is_demo','name','run_state','last_run','status') and is_generated = 'NEVER'`)).map((r) => `"${r.column_name}"`).join(", ");
const cid = (await sys<{ id: string }>(`insert into campaigns (tenant_id, start_date, end_date, is_demo, name, ${cols}) select $1, $3, $4, false, 'Real size audit', ${cols} from campaigns where id = $2 returning id`, [t.id, demoCid, process.env.REAL_FROM ?? "2026-09-15", process.env.REAL_TO ?? "2026-11-11"]))[0].id;

function* parse(file: string): Generator<Record<string, string>> {
  const text = fs.readFileSync(file, "utf8");
  let i = 0, head: string[] | null = null;
  while (i < text.length) {
    const row: string[] = [];
    for (;;) {
      let v = "";
      if (text[i] === '"') { i++; for (;;) { const j = text.indexOf('"', i); v += text.slice(i, j); i = j + 1; if (text[i] === '"') { v += '"'; i++; } else break; } }
      else { let j = i; while (j < text.length && text[j] !== "," && text[j] !== "\n") j++; v = text.slice(i, j); i = j; }
      row.push(v);
      if (text[i] === ",") { i++; continue; }
      i++; break;
    }
    if (!head) { head = row; continue; }
    if (row.length === head.length) yield Object.fromEntries(head.map((h, k) => [h, row[k]]));
  }
}
async function load(file: string, sqlFor: (json: string) => [string, unknown[]], map: (r: Record<string, string>) => Record<string, unknown> | Record<string, unknown>[] = (r) => r) {
  let batch: Record<string, unknown>[] = [], n = 0;
  const flush = async () => { if (!batch.length) return; const [s, p] = sqlFor(JSON.stringify(batch)); await sys(s, p); n += batch.length; batch = []; };
  for (const r of parse(path.join(dir!, file))) { const m = map(r); if (Array.isArray(m)) batch.push(...m); else batch.push(m); if (batch.length >= 20000) await flush(); }
  await flush();
  return n;
}
const num = (c: string) => `nullif(x.${c},'')::float8`;
const t0 = Date.now();
const n: Record<string, number> = {};
n.facts = await load("facts.csv", (j) => [`insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, adset, ad, in_window, spend, impressions, clicks, link_clicks, conversions, leads, purchases, installs, revenue)
  select $1, $2, x.date::date, x.platform, x.campaign, x.adset, x.ad, x.in_window = 'true', ${["spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "purchases", "installs", "revenue"].map((c) => `coalesce(${num(c)},0)`).join(", ")}
  from jsonb_to_recordset($3::jsonb) as x(date text, platform text, campaign text, adset text, ad text, in_window text, spend text, impressions text, clicks text, link_clicks text, conversions text, leads text, purchases text, installs text, revenue text)`, [t.id, cid, j]]);
n.dim = await load("dim.csv", (j) => [`insert into dim_entity (tenant_id, campaign_id, platform, campaign, adset, ad, level, entity_key, campaign_type, objective, funnel_stage, audience, audience_type, geo, format, theme, parse_method)
  select $1, $2, x.platform, x.campaign, x.adset, x.ad, x.level, x.entity_key, x.campaign_type, x.objective, x.funnel_stage, x.audience, x.audience_type, x.geo, x.format, x.theme, x.parse_method
  from jsonb_to_recordset($3::jsonb) as x(platform text, campaign text, adset text, ad text, level text, entity_key text, campaign_type text, objective text, funnel_stage text, audience text, audience_type text, geo text, format text, theme text, parse_method text) on conflict do nothing`, [t.id, cid, j]]);
n.ga4 = await load("ga4.csv", (j) => [`insert into fact_ga4_daily (tenant_id, campaign_id, date, platform, campaign, match, in_window, sessions, engaged_sessions, users, new_users, views, engagement_seconds, key_events)
  select $1, $2, x.date::date, x.platform, x.campaign, x.match, x.in_window = 'true', ${["sessions", "engaged_sessions", "users", "new_users", "views", "engagement_seconds", "key_events"].map((c) => `coalesce(${num(c)},0)`).join(", ")}
  from jsonb_to_recordset($3::jsonb) as x(date text, platform text, campaign text, match text, in_window text, sessions text, engaged_sessions text, users text, new_users text, views text, engagement_seconds text, key_events text)`, [t.id, cid, j]]);
n.reach = await load("reach.csv", (j) => [`insert into ad_reach (tenant_id, source, platform, level, campaign, adset, ad, period_start, period_end, reach, frequency, impressions, spend)
  select $1, 'test', x.platform, x.level, x.campaign, x.adset, x.ad, x.period_start::date, x.period_end::date, ${num("reach")}, ${num("frequency")}, ${num("impressions")}, ${num("spend")}
  from jsonb_to_recordset($2::jsonb) as x(platform text, level text, campaign text, adset text, ad text, period_start text, period_end text, reach text, frequency text, impressions text, spend text)`, [t.id, j]]);
n.terms = await load("terms.csv", (j) => [`insert into ad_search_terms (tenant_id, source, platform, campaign, search_term, month, spend, clicks, conversions)
  select $1, 'test', x.platform, x.campaign, x.search_term, x.month::date, coalesce(${num("spend")},0), coalesce(${num("clicks")},0), coalesce(${num("conversions")},0)
  from jsonb_to_recordset($2::jsonb) as x(platform text, campaign text, search_term text, month text, spend text, clicks text, conversions text)`, [t.id, j]]);
// The keyword report was the table that passed 600,000 rows; it is rebuilt at that size from the search terms (each term in four ad groups).
n.keywords = await load("terms.csv", (j) => [`insert into ad_keywords (tenant_id, source, platform, campaign, adgroup, keyword, month, quality_score, spend, impressions)
  select $1, 'test', x.platform, x.campaign, g::text, x.search_term || case when g = 1 then '' else ' ' || g end, x.month::date, 1 + (length(x.search_term) % 10), coalesce(${num("spend")},0) / 4, coalesce(${num("clicks")},0) * 10
  from jsonb_to_recordset($2::jsonb) as x(platform text, campaign text, search_term text, month text, spend text, clicks text), generate_series(1, 4) g`, [t.id, j]]);
console.log(`loaded in ${((Date.now() - t0) / 1000).toFixed(1)}s:`, JSON.stringify(n));

let bad = 0;
for (const agent of ["indices", "forensics"] as const) {
  const t1 = Date.now();
  const r = await runAgent(t.id, cid, agent).catch((e) => `threw: ${(e as Error).message}`);
  const row = await tx([t.id], (q) => q.one<{ status: string; error: string | null; gate: { passed?: boolean; hard?: boolean; reason?: string } | null; md: number; log: { msg: string }[] }>(
    `select status, error, gate, length(coalesce(markdown,''))::int md, log from agent_runs where campaign_id = $1 and agent = $2`, [cid, agent]));
  const ok = row?.status === "done";
  if (!ok) bad++;
  console.log(`${ok ? "✓" : "✗"} ${agent}: ${row?.status} in ${((Date.now() - t1) / 1000).toFixed(1)}s (returned ${String(r)}) · doc ${row?.md} chars · gate ${row?.gate ? (row.gate.passed ? "passed" : (row.gate.hard ? "FAILED: " : "flag: ") + row.gate.reason) : "—"}${row?.error ? `\n   error: ${row.error}` : ""}`);
  for (const l of (row?.log ?? []).slice(-(process.env.LOG ? 80 : 8))) console.log("     ·", l.msg);
}
const counts = await tx([t.id], (q) => q.one<Record<string, number>>(`select (select count(*)::int from index_values where campaign_id = $1) index_values, (select count(*)::int from cells where campaign_id = $1) cells`, [cid]));
console.log("stored:", JSON.stringify(counts));
process.exit(bad ? 1 : 0);
