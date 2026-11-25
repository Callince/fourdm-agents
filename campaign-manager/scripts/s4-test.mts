// S4 first-party funnel — end-to-end against a scratch database, no model calls:
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s4-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { tick, runFunnel, history, latestSnapshots, analyse } from "@/server/firstparty";
import { seedDemo, seedDemoRows, topUpDemo } from "@/server/firstparty/demo";
import { run as agentRun } from "@/server/agents/firstparty";
import { factSheet, grounded, groundNarrative, narrativePrompt, rulesNarrative } from "@/server/firstparty/narrative";
import type { Analysis } from "@/server/firstparty/types";
import type { AgentCtx } from "@/server/agents/types";
import { runPy } from "@/server/py";
import { createTenant } from "@/server/tenants";

assert.equal(process.env.PCM_LLM, "off", "run with PCM_LLM=off");
const t0 = Date.now();
const ok = (m: string) => console.log(`  ok  ${m}`);
const f = await fixture();
const c = await getCampaign(f.tenantId, f.campaignId);
const snaps = () => tx([f.tenantId], (q) => q.q<{ kind: string; n: number }>(`select kind, count(*)::int n from funnel_snapshots where campaign_id = $1 group by kind order by kind`, [f.campaignId]));

// 1 — nothing connected: an honest empty result, no invented numbers
const empty = await analyse(f.tenantId, c);
assert.equal(empty.has_data, false);
assert.deepEqual([empty.funnel, empty.buckets, empty.activation], [[], [], []]);
ok("empty brand → has_data:false, no funnel/buckets/activation");

// 2 — seedDemo: rows + one snapshot of each kind
await seedDemo(f.tenantId, f.campaignId);
const counts = (await tx([f.tenantId], (q) => q.one<{ ga: number; hourly: number; daily: number; gsc: number; days: number; src: number }>(
  `select (select count(*) from ga4_rows)::int ga, (select count(*) from ga4_rows where hour is not null)::int hourly, (select count(*) from ga4_rows where hour is null)::int daily,
          (select count(*) from gsc_rows)::int gsc, (select count(distinct date) from ga4_rows)::int days, (select count(*) from ga4_rows where source <> 'demo')::int src`)))!;
assert.ok(counts.hourly > 5000 && counts.daily > 5000 && counts.gsc > 2000, `demo rows: ${JSON.stringify(counts)}`);
assert.ok(counts.days >= 119 && counts.src === 0);
assert.deepEqual(await snaps(), [{ kind: "hourly", n: 1 }, { kind: "report", n: 1 }]);
ok(`seedDemo → ${counts.ga} GA4 rows (${counts.hourly} hourly, ${counts.daily} daily, ${counts.days} days), ${counts.gsc} Search Console rows, 1 snapshot of each kind`);

// 3 — the report snapshot the dashboard reads
const latest = await latestSnapshots(f.tenantId, f.campaignId);
const a = latest.report!.data as Analysis;
assert.equal(a.has_data, true);
assert.deepEqual(a.funnel.map((s) => s.key), ["search_impressions", "search_clicks", "sessions", "engaged_sessions", "key_events", "leads", "purchases"]);
const by = Object.fromEntries(a.funnel.map((s) => [s.key, s]));
// funnel values equal an independent SQL sum over the same window
const sql = (await tx([f.tenantId], (q) => q.one<{ s: number; e: number; l: number; cl: number }>(
  `select (select sum(sessions) from ga4_rows where date between $1::date and $2::date)::float s, (select sum(engaged_sessions) from ga4_rows where date between $1::date and $2::date)::float e,
          (select sum(leads) from ga4_rows where date between $1::date and $2::date)::float l, (select sum(clicks) from gsc_rows where date between $1::date and $2::date)::float cl`, [a.window!.from, a.window!.to])))!;
assert.equal(by.sessions.value, sql.s);
assert.equal(by.engaged_sessions.value, sql.e);
assert.equal(by.leads.value, sql.l);
assert.equal(by.search_clicks.value, sql.cl);
assert.ok(Math.abs(by.engaged_sessions.rate! - sql.e / sql.s) < 1e-12);
assert.equal(by.sessions.rate, null, "search clicks → sessions is not a conversion step");
ok(`funnel matches SQL sums for ${a.window!.from}→${a.window!.to}: ${a.funnel.map((s) => `${s.stage} ${Math.round(s.value)}`).join(" → ")}`);
assert.ok(a.buckets.length >= 8 && a.buckets.every((b) => b.size > 0 && b.definition && b.stage && b.platforms.length && typeof b.expected === "string" && ["observed", "estimated"].includes(b.basis)));
assert.ok(a.activation.length >= 5 && a.activation.every((x) => x.basis === "estimated" && (x.expected === null || (x.arithmetic && x.expected.low <= x.expected.mid && x.expected.mid <= x.expected.high))));
assert.ok(a.activation.filter((x) => x.expected).every((x, i, arr) => i === 0 || arr[i - 1].expected!.mid >= x.expected!.mid), "activation ordered by expected impact");
assert.ok(a.heatmap?.available && a.heatmap.cells.length === 168 && a.search?.available && a.breakdowns!.channel.length >= 5 && a.breakdowns!.city.length === 5);
assert.ok(a.search!.current!.brand.clicks > 0 && a.search!.current!.non_brand.impressions > a.search!.current!.brand.impressions);
assert.equal(a.narrative?.mode, "rules");
assert.ok(a.narrative!.paragraphs.length >= 4);
ok(`${a.buckets.length} buckets, ${a.activation.length} activation routes, heatmap 168 cells, narrative mode=rules`);
console.log(`      top route: ${a.activation[0].bucket} → ${a.activation[0].platform}: ${a.activation[0].expected_text}`);
console.log(`      leak: ${a.leak?.text}`);

// 4 — tick, both kinds
await tick(f.tenantId, "hourly");
await tick(f.tenantId, "report");
assert.deepEqual(await snaps(), [{ kind: "hourly", n: 2 }, { kind: "report", n: 2 }]);
const hourlyRow = (await tx([f.tenantId], (q) => q.one<{ data: Analysis; bytes: number }>(`select data, length(data::text)::int bytes from funnel_snapshots where campaign_id = $1 and kind = 'hourly' order by at desc limit 1`, [f.campaignId])))!;
assert.equal(hourlyRow.data.lite, true);
assert.ok(hourlyRow.bytes < 20_000, `hourly snapshot is compact (${hourlyRow.bytes} bytes)`);
const hist = await history(f.tenantId, f.campaignId);
assert.equal(hist.length, 4);
assert.ok(hist.every((h) => h.values.sessions > 0 && h.buckets.visitors_30d > 0));
ok(`tick hourly + report → 2 snapshots of each kind; hourly snapshot ${hourlyRow.bytes} bytes; history ${hist.length} points`);
const alerts = await tx([f.tenantId], (q) => q.q<{ title: string; severity: string }>(`select title, severity from alerts where kind = 'funnel_drop' and resolved_at is null`));
console.log(`      rate-drop alerts raised: ${alerts.length}${alerts.length ? ` — ${alerts.map((x) => `[${x.severity}] ${x.title}`).join(" | ")}` : " (the seeded mobile-form fault needs enough evening hours to be significant)"}`);
// re-running the hourly tick must not duplicate an open alert
await tick(f.tenantId, "hourly");
const alerts2 = await tx([f.tenantId], (q) => q.q(`select 1 from alerts where kind = 'funnel_drop' and resolved_at is null`));
assert.equal(alerts2.length, alerts.length, "alerts are de-duplicated");
ok("alerts de-duplicated across ticks");

// 5 — reproducible seed + a guaranteed sharp drop: seed at a fixed 15:00 IST, then analyse
await seedDemoRows(f.tenantId, f.campaignId, new Date("2026-11-10T09:30:00Z"));
const fixed = await analyse(f.tenantId, c);
const drops = fixed.rate_drops?.drops ?? [];
assert.ok(drops.some((d) => d.key === "lead_rate" && (d.segment === "mobile" || d.segment === "/s2/test-ride" || d.segment === null)), `seeded mobile form fault is detected: ${JSON.stringify(drops.map((d) => [d.key, d.segment, d.change]))}`);
ok(`fixed-clock seed → sharp drop detected: ${drops[0].text}`);
const added = await topUpDemo(f.tenantId, new Date("2026-11-10T12:30:00Z"));
assert.ok(added > 0);
const after = await analyse(f.tenantId, c);
assert.ok(after.funnel.find((s) => s.key === "sessions")!.value > fixed.funnel.find((s) => s.key === "sessions")!.value, "funnel fills as hours are added");
ok(`topUpDemo added ${added} hourly rows; sessions ${fixed.funnel[2].value} → ${after.funnel[2].value}`);

// 6 — the builder agent
const log: string[] = [];
const ctx: AgentCtx = { tenantId: f.tenantId, campaign: c, prior: {}, documents: [], log: (m) => log.push(m), py: (cmd, input, timeoutMs) => runPy(cmd, input, { timeoutMs }), llm: async () => null };
const res = await agentRun(ctx);
assert.equal(res.mode, "rules");
for (const k of ["has_data", "as_of", "funnel", "buckets", "activation", "insights"]) assert.ok(k in res.output, `output.${k}`);
const o = res.output as unknown as Analysis;
assert.ok(o.has_data && o.funnel.every((s) => typeof s.stage === "string" && typeof s.value === "number"));
assert.ok(o.buckets.every((b) => b.name && typeof b.size === "number" && b.definition && b.stage && Array.isArray(b.platforms) && typeof b.expected === "string"));
const words = res.markdown.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length; // table pipes and rules are not words
const bytes = JSON.stringify(res.output).length;
assert.ok(words >= 600 && words <= 1500, `document length ${words} words`);
assert.ok(bytes < 150_000, `output ${bytes} bytes`);
for (const h of ["## What the funnel shows", "## Where it leaks", "## Audience buckets", "## Activate now", "## How to read these numbers"]) assert.ok(res.markdown.includes(h), h);
ok(`agent → mode=rules, ${words} words, output ${bytes} bytes, ${log.length} log lines`);

// 7 — a real (non-demo) brand never sees synthetic rows, and seeding it is refused
const real = await createTenant(f.agencyId, { name: "Real Brand", domain: "real.example", industry: "Retail" });
const rc = (await tx([real.id], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, start_date, end_date) values ($1,'Real','Real Brand', current_date - 5, current_date + 30) returning id`, [real.id])))!;
await assert.rejects(seedDemoRows(real.id, rc.id), /not the demo brand/);
await sys(`insert into ga4_rows (tenant_id, source, date, channel, sessions, engaged_sessions, leads) values ($1,'demo', current_date - 1, 'Direct', 500, 250, 10)`, [real.id]);
const realRun = await runFunnel(real.id, rc.id, { kind: "report" });
assert.equal(realRun.data.has_data, false, "a 'demo' row in a real brand is ignored");
await tick(real.id, "hourly");
const realSnaps = await tx([real.id], (q) => q.q<{ kind: string; has: boolean }>(`select kind, (data->>'has_data')::boolean has from funnel_snapshots where campaign_id = $1 order by at`, [rc.id]));
assert.deepEqual(realSnaps, [{ kind: "report", has: false }, { kind: "hourly", has: false }]);
ok("real brand: synthetic rows refused / ignored; tick stores honest has_data:false snapshots");

// 8 — the grounding check that keeps model prose honest
const sheet = new Set(["1500", "3.33", "50"]);
assert.equal(grounded("1,500 sessions produced 50 leads, a 3.33% lead rate over 30 days.", sheet), true);
assert.equal(grounded("About 1,600 sessions and a 4% lead rate.", sheet), false);
// a model reply (simulated — no model is called): grounded paragraphs are kept, an invented figure is dropped
const meta = { brand: c.brand, category: c.category, geography: c.geography, objective: c.objective };
const sheetText = factSheet(a, meta);
const sessionsTxt = new Intl.NumberFormat("en-IN").format(by.sessions.value), leadsTxt = new Intl.NumberFormat("en-IN").format(by.leads.value);
const fake = { headline: `${sessionsTxt} sessions and ${leadsTxt} leads so far`, paragraphs: [
  `The site recorded ${sessionsTxt} sessions in the window, which produced ${leadsTxt} leads according to GA4.`,
  `Paid search is the strongest channel by lead rate and deserves the next increment of budget in this period.`,
  `Industry benchmarks suggest a 7.35% lead rate is typical, so the brand is 61% below where it should be.`], actions: ["Retarget engaged visitors on Meta with the test-ride offer this week.", "Raise bids on the paid search non-brand ad groups."] };
const gn = groundNarrative(fake, sheetText, rulesNarrative(a), "test/model");
assert.equal(gn.mode, "llm");
assert.equal(gn.paragraphs.length, 2, "the paragraph with invented benchmark figures is removed");
assert.equal(gn.dropped, 1);
assert.equal(groundNarrative({ paragraphs: "nope" }, sheetText, rulesNarrative(a)).mode, "rules", "a wrong-shaped reply falls back to the rules narrative");
assert.ok(narrativePrompt(a, meta).prompt.length < 20_000, "the model only ever receives the aggregated fact sheet");
ok(`narrative grounding: invented figures rejected, wrong shapes fall back; fact sheet is ${sheetText.length} chars`);

console.log(`\nS4 OK — all checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
