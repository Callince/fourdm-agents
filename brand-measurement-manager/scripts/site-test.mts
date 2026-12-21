// Slice C1 — website movement and who the audience is. Scratch database: fixture → seedDemo → the three stages →
// seedSiteDemo, then every module function. No model, no provider, no network.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/site-test.mts
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { comparePeriod, daysIn, type Period } from "@/lib/measure";
import type { Scope } from "@/server/measure/period";
import { cellMap, guardText } from "@/server/qa/guard";
import { runPy } from "@/server/py";
import { seedSiteDemo } from "@/server/measure/site/demo";
import { flow, pathTotals } from "@/server/measure/site/flow";
import { behaviour, siteFunnel } from "@/server/measure/site/behaviour";
import { demographics, interests } from "@/server/measure/site/who";
import { intent } from "@/server/measure/site/intent";
import { crawlState, sitePages, startCrawl } from "@/server/measure/site/crawl";
import { audienceFacts, movementFacts, siteFacts, summary } from "@/server/measure/site/facts";

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 1e-6);
const p1 = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

const { tenantId, campaignId } = await fixture();
let t0 = Date.now();
await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
await startBuild(tenantId, campaignId);
while (isBuilding(campaignId)) { if (Date.now() - t0 > 15 * 60_000) break; await new Promise((r) => setTimeout(r, 500)); }
const campaign = await getCampaign(tenantId, campaignId);
ok(campaign.is_demo && !!campaign.start_date && !!campaign.end_date, "demo brief seeded and the three stages ran", `${campaign.start_date} → ${campaign.end_date} · ${((Date.now() - t0) / 1000).toFixed(0)} s`);

t0 = Date.now();
await seedSiteDemo(tenantId, campaignId);
const n = (await tx([tenantId], (q) => q.one<{ g: number; a: number; s: number }>(
  `select (select count(*)::int from ga4_demo where tenant_id = $1) g, (select count(*)::int from ad_demo where tenant_id = $1) a, (select count(*)::int from site_pages where campaign_id = $2) s`, [tenantId, campaignId])))!;
ok(n.g > 500 && n.a > 200 && n.s >= 12, "seedSiteDemo fills ga4_demo, ad_demo and site_pages", `${n.g} / ${n.a} / ${n.s} rows · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await seedSiteDemo(tenantId, campaignId);
const n2 = (await tx([tenantId], (q) => q.one<{ g: number; a: number; s: number }>(
  `select (select count(*)::int from ga4_demo where tenant_id = $1) g, (select count(*)::int from ad_demo where tenant_id = $1) a, (select count(*)::int from site_pages where campaign_id = $2) s`, [tenantId, campaignId])))!;
ok(n2.g === n.g && n2.a === n.a && n2.s === n.s, "seeding again replaces the rows (deterministic, no duplicates)");

// demo breakdowns never exceed the month's site totals, in any dimension that does not overlap
const over = await tx([tenantId], (q) => q.q<{ month: string; dim: string }>(
  `with site as (select date_trunc('month', date)::date m, sum(sessions) s, sum(engaged_sessions) e, sum(key_events) k, sum(views) v from ga4_rows where tenant_id = $1 group by 1),
        d as (select month m, dim, sum(sessions) s, sum(engaged_sessions) e, sum(key_events) k, sum(views) v, bool_or(engaged_sessions > sessions) bad from ga4_demo where tenant_id = $1 and channel = '' and dim <> 'interest' group by 1, 2)
   select to_char(d.m,'YYYY-MM') "month", d.dim from d join site on site.m = d.m where d.s > site.s + 0.01 or d.e > site.e + 0.01 or d.k > site.k + 0.01 or d.v > site.v + 0.01 or d.bad`, [tenantId]));
ok(over.length === 0, "ga4_demo: no dimension's month total exceeds the site's month total", over.slice(0, 4).map((o) => `${o.month} ${o.dim}`).join(", "));
const overI = await tx([tenantId], (q) => q.q<{ val: string }>(
  `select d.val from ga4_demo d join (select date_trunc('month', date)::date m, sum(sessions) s from ga4_rows where tenant_id = $1 group by 1) site on site.m = d.month where d.tenant_id = $1 and d.dim = 'interest' and d.sessions > site.s`, [tenantId]));
ok(overI.length === 0, "ga4_demo: no interest category exceeds the site's sessions");
const overA = await tx([tenantId], (q) => q.q<{ month: string }>(
  `with a as (select platform, campaign, date_trunc('month', date)::date m, sum(impressions) i, sum(spend) s from ad_rows where tenant_id = $1 group by 1, 2, 3),
        d as (select platform, campaign, month m, dim, sum(impressions) i, sum(spend) s from ad_demo where tenant_id = $1 group by 1, 2, 3, 4)
   select to_char(d.m,'YYYY-MM') "month" from d join a using (platform, campaign, m) where d.i > a.i + 0.01 or d.s > a.s + 0.5`, [tenantId]));
ok(overA.length === 0, "ad_demo: no breakdown exceeds its campaign-month in ad_rows");

const period: Period = { from: campaign.start_date!, to: campaign.end_date! };
const scope = (p: Period, mode: "prev" | "yoy" | "none" = "prev"): Scope => ({ tenantId, campaign, campaignId, period: p, compare: comparePeriod(p, mode), compareMode: mode, days: daysIn(p) });
const s = scope(period);

// ── flow
t0 = Date.now();
const f = await flow(s);
const pt = await pathTotals(s);
ok(f.page && f.type && f.source === "reconstructed" && !f.exact, "flow: labelled reconstructed, by page and by page type", `${f.page?.nodes.length} nodes / ${f.page?.links.length} links · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const key of ["page", "type"] as const) {
  const v = f[key]!;
  const drawn = v.links.reduce((a, l) => a + l.value, 0);
  ok(near(drawn + v.totals.beyond, pt.sessions, 2) && near(v.totals.links, pt.sessions, 2), `flow by ${key}: link totals reconcile with ga4_paths`, `${drawn.toFixed(0)} drawn + ${v.totals.beyond.toFixed(0)} beyond = ${pt.sessions.toFixed(0)} stored`);
  ok(near(v.totals.exits, pt.exits, 2), `flow by ${key}: exits reconcile with ga4_paths`, `${v.totals.exits.toFixed(0)} = ${pt.exits.toFixed(0)}`);
  const idx = new Set(v.nodes.map((_, i) => i));
  ok(v.links.every((l) => idx.has(l.source) && idx.has(l.target) && l.source !== l.target && l.value > 0), `flow by ${key}: every link joins two different nodes`);
  const exitNode = v.nodes.findIndex((x) => x.kind === "exit");
  ok(exitNode >= 0 && near(v.links.filter((l) => l.target === exitNode).reduce((a, l) => a + l.value, 0) , v.nodes[exitNode].sessions, 1), `flow by ${key}: the exit node carries its links`);
  ok(v.nodes.filter((x) => x.depth === 1 && x.kind !== "exit").length <= f.top_n + 1, `flow by ${key}: at most top-N pages and “other pages” per step`);
}
const entrySum = f.page!.entries.reduce((a, e) => a + e.sessions, 0);
const entriesSql = (await tx([tenantId], (q) => q.one<{ s: number }>(`select sum(sessions)::float8 s from ga4_rows where tenant_id = $1 and date between $2 and $3`, [tenantId, period.from, period.to])))!.s;
ok(near(entrySum, f.page!.totals.entries, 2) && Math.abs(entrySum - entriesSql) / entriesSql < 0.01, "flow: entries add up to the period's GA4 sessions", `${entrySum.toFixed(0)} entries vs ${entriesSql.toFixed(0)} sessions`);
ok(f.page!.before_key_event.length > 0 && f.page!.before_key_event[0].path.length >= 2, "flow: routes that precede a key event", f.page!.before_key_event[0]?.path.join(" → "));
ok(f.type!.entries.some((e) => e.page === "product") && f.type!.nodes.some((x) => x.name === "form"), "flow by type: home / product / form story", f.type!.entries.slice(0, 4).map((e) => `${e.page} ${p1(e.share)}`).join(", "));
ok(f.compare && f.compare.entries.before != null && f.compare.entries.change != null, "flow: comparison period computed", `entries ${f.compare?.entries.before?.toFixed(0)} → ${f.compare?.entries.now?.toFixed(0)}`);
const fPaid = await flow(s, { channel: "Paid Search" });
const ptPaid = await pathTotals(s, { channel: "Paid Search" });
ok(fPaid.page && near(fPaid.page.totals.links, ptPaid.sessions, 2) && ptPaid.sessions < pt.sessions, "flow: channel filter reconciles too", `${ptPaid.sessions.toFixed(0)} of ${pt.sessions.toFixed(0)}`);
ok(f.filters.channels.includes("Paid Search") && f.filters.campaigns.length > 0, "flow: filter lists (channels, paid campaigns)", `${f.filters.channels.length} channels, ${f.filters.campaigns.length} campaigns`);

// ── behaviour
t0 = Date.now();
const b = await behaviour(s);
ok(near(b.totals.sessions.now!, entriesSql, 0.5) && b.totals.sessions.before != null && b.totals.engaged_rate.now! > 0 && b.totals.engaged_rate.now! < 1, "behaviour: tiles with comparison",
  `${b.totals.sessions.now} sessions (${p1(b.totals.sessions.change)}), engaged ${p1(b.totals.engaged_rate.now)}, key events ${p1(b.totals.key_event_rate.now)} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
ok(near(b.by_channel.reduce((a, r) => a + r.sessions, 0), entriesSql, 0.5) && near(b.by_device.reduce((a, r) => a + r.sessions, 0), entriesSql, 0.5), "behaviour: channel and device rows add up to the site");
ok(b.by_channel.every((r) => !r.engaged_rate.quoted || (r.engaged_rate.low! <= r.engaged_rate.value! && r.engaged_rate.value! <= r.engaged_rate.high!)), "behaviour: every quoted rate sits inside its Wilson interval");
ok(b.by_channel.some((r) => r.engaged_vs_site.verdict === "above") && b.by_channel.some((r) => r.engaged_vs_site.verdict === "below"), "behaviour: channels above and below the site, with significance", b.by_channel.map((r) => `${r.key} ${p1(r.engaged_rate.value)} ${r.engaged_vs_site.verdict}`).join(" · "));
ok(b.by_new_returning.length === 2 && b.returning_share.now != null, "behaviour: new against returning from ga4_demo", `returning ${p1(b.returning_share.now)}`);
ok(!b.heatmap.available && b.gaps.some((g) => /hour/i.test(g)), "behaviour: no hourly rows → the heatmap is a stated gap, not zeros");
ok(b.by_landing_type.some((r) => r.key === "product") && b.landings.length >= 6, "behaviour: landing pages and landing-page types", b.by_landing_type.map((r) => `${r.key} ${p1(r.share)}`).join(", "));

// ── funnel + paid vs organic
const fn = await siteFunnel(s);
ok(fn.steps.length === 5 && fn.steps[0].now === b.totals.sessions.now && fn.steps[1].now! < fn.steps[0].now! && fn.steps[2].basis === "estimated" && fn.steps[2].low! <= fn.steps[2].high!, "site funnel: five steps, the page step is an estimate with a range",
  fn.steps.map((x) => `${x.key} ${x.now?.toFixed(0)}`).join(" → "));
ok(fn.steps.every((x) => x.before != null && x.change != null) && fn.by_channel.length >= 5, "site funnel: comparison and by channel");
const paid = fn.paid.groups.find((g) => g.key === "paid"), org = fn.paid.groups.find((g) => g.key === "organic_search");
ok(paid && org && near(fn.paid.groups.reduce((a, g) => a + g.sessions, 0), entriesSql, 0.5) && fn.paid.contrasts.length >= 1, "paid against organic: groups add up, contrast computed",
  `paid ${p1(paid?.engaged_rate.value)} vs organic ${p1(org?.engaged_rate.value)} (${fn.paid.contrasts[0]?.engaged_rate.verdict})`);
ok(fn.paid.campaigns.length >= 8 && fn.paid.campaigns.every((c) => c.platform && c.campaign), "paid against organic: per platform campaign", `${fn.paid.campaigns.length} campaigns`);

// ── demographics
t0 = Date.now();
const w = await demographics(s);
for (const d of ["age", "gender", "country", "region", "city", "language", "device", "os", "browser"] as const) {
  const t = w.dims[d];
  const sum = t.rows.reduce((a, r) => a + (r.share ?? 0), 0);
  ok(t.available && sum <= 1 + 1e-9 && sum > 0.9 && t.total_sessions <= w.site.sessions + 0.5 && (t.coverage == null || t.coverage <= 1), `demographics: ${d} shares sum to ≤ 1 and stay within the site total`, `Σ ${sum.toFixed(4)}, coverage ${p1(t.coverage)}`);
}
ok(w.dims.age.coverage! > 0.55 && w.dims.age.coverage! < 0.7 && w.gaps.some((g) => /GA4 reports age for/.test(g)), "demographics: thresholding coverage stated as a gap", p1(w.dims.age.coverage));
const young = w.reached_vs_visited.age?.rows.find((r) => r.val === "18-24");
ok(young && young.verdict === "over" && young.ad_share! > 0.25 && young.engaged_share! < 0.15, "reached against visited: ads over-reach 18-24", `ads ${p1(young?.ad_share)} vs engaged ${p1(young?.engaged_share)}`);
const kochi = w.dims.city.rows.find((r) => r.val === "Kochi");
ok(kochi && kochi.key_index.quoted && kochi.key_index.low! > 100 && w.dims.city.rows.every((r) => r === kochi || (r.key_index.value ?? 0) < kochi.key_index.value!), "demographics: Kochi over-indexes on intent", `index ${kochi?.key_index.value?.toFixed(0)} (${kochi?.key_index.low?.toFixed(0)}–${kochi?.key_index.high?.toFixed(0)})`);
console.log(`       demographics in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// ── index = 100 for a value at the site average; a rate under 385 sessions is flagged, not quoted
{
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const file = path.join(os.tmpdir(), `bmm-site-test-${process.pid}.csv`);
  fs.writeFileSync(file, ["side,dim,val,sessions,users,new_users,engaged_sessions,engagement_seconds,views,key_events",
    "now,region,Average,2000,1800,900,1200,90000,5000,40", "now,region,Tiny,384,300,200,300,9000,900,30", "now,region,Hot,1000,900,400,700,50000,3000,60"].join("\n") + "\n");
  const r = await runPy<{ dims: Record<string, { rows: { val: string; engaged_rate: { value: number | null; quoted: boolean; note: string }; key_index: { value: number | null; quoted: boolean }; engaged_index: { value: number | null } }[] }> }>(
    "whois_demographics", { demo: file, site: { now: { sessions: 10000, engaged_sessions: 6000, key_events: 200 } } });
  const row = (v: string) => r.dims.region.rows.find((x) => x.val === v)!;
  ok(near(row("Average").key_index.value!, 100, 1e-9) && near(row("Average").engaged_index.value!, 100, 1e-9), "index is exactly 100 for a value at the site average", `${row("Average").key_index.value}`);
  ok(near(row("Hot").key_index.value!, 300, 1e-6), "index is 300 for a value at three times the site rate");
  ok(row("Tiny").engaged_rate.value === null && row("Tiny").engaged_rate.quoted === false && /384/.test(row("Tiny").engaged_rate.note) && row("Tiny").key_index.value === null, "a rate from 384 sessions is flagged, not quoted", row("Tiny").engaged_rate.note);
  ok(!fs.existsSync(file), "Python removes the CSV it was handed");
}

// ── interests
const it = await interests(s);
ok(it.interests.available && it.interests.share_of === "site" && it.interests.rows.every((r) => (r.share ?? 0) <= 1) && it.interests.rows.length >= 8, "interests: categories by share of site sessions", it.interests.rows.slice(0, 3).map((r) => `${r.val.split("/").pop()} ${p1(r.share)}`).join(", "));
ok(it.interests.by_key_index?.[0]?.includes("Motorcycles"), "interests: ranked by index — motorcycles first", it.interests.by_key_index?.[0]);
const tsum = it.affinity.by_type.reduce((a, r) => a + (r.view_share ?? 0), 0);
ok(it.affinity.available && near(tsum, 1, 1e-6) && it.affinity.by_topic.length >= 3 && it.affinity.typed_view_share! > 0.99, "content affinity: page types cover all views, topics present", it.affinity.by_type.slice(0, 4).map((r) => `${r.key} ${p1(r.view_share)}`).join(", "));
ok(it.affinity.channel_type.channels.length >= 3 && it.affinity.channel_type.cells.length > 0, "content affinity: per channel");

// ── intent
t0 = Date.now();
const inn = await intent(s);
const tn = inn.tiers.now!;
ok(inn.tiers.available && near(tn.bounced! + tn.browsing! + tn.evaluating! + tn.high_intent!, 1, 1e-9) && near(tn.sessions, entriesSql, 0.5) && inn.tiers.before != null, "intent tiers: four tiers cover every session; comparison computed",
  `bounced ${p1(tn.bounced)} · browsing ${p1(tn.browsing)} · evaluating ${p1(tn.evaluating)} · high intent ${p1(tn.high_intent)} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
ok(inn.actions.some((a) => a.event === "generate_lead" && a.is_key_event && a.kind === "form") && inn.actions.some((a) => a.kind === "whatsapp") && inn.actions.some((a) => a.kind === "call") && !inn.actions.some((a) => a.event === "page_view"), "high-intent actions: key events and pattern matches only", inn.actions.map((a) => a.event).join(", "));
const gscSql = (await tx([tenantId], (q) => q.one<{ c: number; cb: number }>(
  `select (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and date between $2 and $3) c, (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and date between $4 and $5) cb`, [tenantId, period.from, period.to, s.compare!.from, s.compare!.to])))!;
const intentClicks = inn.search.intents.reduce((a, x) => a + x.clicks, 0);
ok(inn.search.available && near(intentClicks, gscSql.c, 0.5) && near(inn.search.total_clicks, gscSql.c, 0.5), "search intent: clicks add up to the period's gsc_rows clicks", `${intentClicks} = ${gscSql.c}`);
ok(near(inn.search.intents.reduce((a, x) => a + (x.clicks_before ?? 0), 0), gscSql.cb, 0.5) && inn.search.intents.every((x) => x.clicks === 0 || x.clicks_change != null), "search intent: comparison period adds up too");
ok(inn.search.intents.length === 6 && inn.search.intents.find((x) => x.key === "brand")!.clicks > 0 && inn.search.intents.find((x) => x.key === "local")!.top.some((q) => /near me|dealers|showroom/.test(q.query)) && inn.search.intents.find((x) => x.key === "commercial")!.top.some((q) => / vs |best/.test(q.query)),
  "search intent: six intents with their top queries", inn.search.intents.map((x) => `${x.key} ${p1(x.click_share)}`).join(" · "));
ok(inn.geo.city.available && inn.geo.city.rows[0].key_index.quoted, "intent by geography", inn.geo.city.rows.map((r) => `${r.val} ${r.key_index.value?.toFixed(0)}`).join(", "));

// ── a period with no data: empty + gaps, never a throw
const empty = scope({ from: "2019-01-01", to: "2019-01-31" });
const [ef, eb, efn, ew, ei, ein, esum] = await Promise.all([flow(empty), behaviour(empty), siteFunnel(empty), demographics(empty), interests(empty), intent(empty), summary(empty)]);
ok(ef.page === null && ef.gaps.length > 0 && /stored for/.test(ef.gaps[0]), "empty period: flow is empty with a gap naming the dates available", ef.gaps[0]);
ok(eb.totals.sessions.now === null && eb.by_channel.length === 0 && eb.gaps.length > 0 && /GA4 data is stored for/.test(eb.gaps[0]), "empty period: behaviour is empty with a gap");
ok(efn.steps.length === 0 && efn.gaps.length > 0 && efn.paid.groups.length === 0, "empty period: funnel is empty with a gap");
ok(!ew.dims.age.available && ew.gaps.length > 0 && !ei.interests.available && !ei.affinity.available && ei.gaps.length > 0, "empty period: demographics and interests are empty with gaps");
ok(!ein.tiers.available && ein.actions.length === 0 && !ein.search.available && ein.gaps.length >= 3, "empty period: intent is empty with gaps");
ok(esum.sessions.now === null && esum.top_entry === null, "empty period: summary is null, not zero");
const emptyFacts = await siteFacts(empty);
ok(emptyFacts.facts.length === 0 && emptyFacts.gaps.length > 0, "empty period: no facts, only gaps");
// a part-month period: month-grain tables are pro-rated and say so
const part = scope({ from: period.to.slice(0, 8) + "05", to: period.to.slice(0, 8) + "20" });
const pw = await demographics(part);
ok(!pw.aligned && pw.dims.age.available && pw.gaps.some((g) => /calendar month/.test(g)) && pw.dims.age.total_sessions <= pw.site.sessions, "part-month period: breakdowns pro-rated and flagged");
const none = await behaviour(scope(period, "none"));
ok(none.totals.sessions.before === null && none.totals.sessions.change === null && near(none.totals.sessions.now!, entriesSql, 0.5), "no comparison: the comparison side is null");

// ── summary
const sum = await summary(s);
ok(near(sum.sessions.now!, entriesSql, 0.5) && near(sum.engaged_rate.now!, b.totals.engaged_rate.now!, 1e-9) && sum.returning_share.now != null && sum.top_entry?.page === f.page!.entries[0].page && sum.sessions.before != null, "summary: headline deltas agree with the modules",
  `${sum.sessions.now} sessions, engaged ${p1(sum.engaged_rate.now)}, returning ${p1(sum.returning_share.now)}, top entry ${sum.top_entry?.page}`);

// ── the site read as a job (demo brand: generated pages, no network)
const job = await startCrawl(s);
ok(job.status === "running", "site read: the job starts");
let st = await crawlState(s);
for (let i = 0; i < 240 && st.job?.status === "running"; i++) { await new Promise((r) => setTimeout(r, 250)); st = await crawlState(s); }
ok(st.job?.status === "done" && st.result!.pages >= 12 && st.pages >= 12 && !st.stale && st.job.log.length > 0 && st.view_share! > 0.99, "site read: job finishes, pages stored, not stale", `${st.result?.pages} pages · ${st.result?.topics.method.slice(0, 40)}… · silhouette ${st.result?.topics.silhouette}`);
const pages = await sitePages(s);
const typeOf = (p: string) => pages.find((x) => x.page_path === p)?.page_type;
ok(typeOf("/") === "home" && typeOf("/s2") === "product" && typeOf("/s2/price") === "pricing" && typeOf("/compare") === "compare" && typeOf("/dealers") === "locator" && typeOf("/s2/test-ride") === "form" && typeOf("/charging") === "support" && typeOf("/blog/electric-scooter-buying-guide") === "article",
  "site pages: typed as designed", pages.map((x) => `${x.page_path}=${x.page_type}`).join(" "));
ok(pages.every((x) => x.topic && x.intent) && pages[0].views! > 0, "site pages: every page has a topic and an intent; views joined");

// ── facts
t0 = Date.now();
const [mf, af, all] = await Promise.all([movementFacts(s), audienceFacts(s), siteFacts(s)]);
const ids = all.facts.map((x) => x.id);
ok(all.facts.length >= 40 && mf.facts.length >= 30 && af.facts.length >= 30, "siteFacts: at least 40 facts", `${mf.facts.length} web.* + ${af.facts.length} aud.* = ${all.facts.length} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
ok(new Set(ids).size === ids.length, "siteFacts: ids are unique");
ok(mf.facts.every((x) => x.id.startsWith("web.")) && af.facts.every((x) => x.id.startsWith("aud.")), "siteFacts: web.* for movement, aud.* for audience");
ok(all.facts.every((x) => x.display && x.display !== "—" && x.label && x.group), "siteFacts: every fact has a display, a label and a group");
for (const [name, pack] of [["movement", mf], ["audience", af], ["site", all]] as const) {
  const cells = cellMap(pack.facts.map((x) => ({ id: x.id, display: x.display })));
  const bad = pack.rules.findings.map((x) => ({ x, g: guardText(x.body, cells, { allow: pack.allow }) })).filter((r) => !r.g.ok);
  ok(pack.rules.findings.length >= 4 && pack.rules.findings.length <= 8 && bad.length === 0, `${name} rules: ${pack.rules.findings.length} findings, every body passes guardText`, bad.map((r) => `${r.x.title}: ${r.g.problems.map((p) => p.figure).join(", ")}`).join(" | "));
  ok(pack.rules.findings.every((x) => x.evidence.length > 0 && x.evidence.every((e) => ids.includes(e))) && !/\d/.test(pack.rules.headline), `${name} rules: evidence ids exist; the headline carries no figure`);
}
console.log("\n— what the rules say —");
for (const x of all.rules.findings) console.log(`  [${x.kind}] ${x.title}: ${x.body}`);

await sys(`select 1`);
console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll checks passed`);
process.exit(failed ? 1 : 0);
