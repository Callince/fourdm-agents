/* eslint-disable @typescript-eslint/no-explicit-any */
// S3 (Keywords) test: runs the four agents through runAgent on a scratch DB with models and paid tools switched off.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s3-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, sysOne, tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { runPy } from "@/server/py";
import { createTenant } from "@/server/tenants";

if (process.env.SCM_LLM !== "off" || process.env.SCM_PROVIDERS !== "off") throw new Error("Run with SCM_LLM=off SCM_PROVIDERS=off");
const only = process.argv[2];
const t0 = Date.now();
const lap = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const words = (md: string) => md.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
const KEYS: Record<string, string[]> = {
  competitors: ["competitors", "sov", "keyword_gap", "cluster_ownership", "what_worked", "final_table", "learnings"],
  keywords: ["portfolio", "mix", "clusters", "excluded", "tracked", "model"],
  analyser: ["windows", "tolerance", "by_cluster"],
  serp: ["keywords", "feature_counts", "winnable"],
};
const TYPES = ["category", "secondary", "long_tail", "ai", "location", "citation", "meta", "programmatic", "brand", "striking"];

async function runOne(tenantId: string, campaignId: string, agent: "competitors" | "keywords" | "analyser" | "serp", opt: { minWords?: number } = {}) {
  const ok = await runAgent(tenantId, campaignId, agent);
  const row = await tx([tenantId], (q) => q.one<{ status: string; error: string | null; output: Record<string, any>; markdown: string; mode: string; ms: number; log: { msg: string }[] }>(
    `select status, error, output, markdown, mode, ms, log from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));
  if (!ok || row?.status !== "done") {
    console.log((row?.log ?? []).map((l) => "   " + l.msg).join("\n"));
    throw new Error(`${agent} failed: ${row?.error}`);
  }
  const o = row.output;
  for (const k of [...KEYS[agent], "actions", "evidence", "coverage"]) assert.ok(k in o, `${agent}: output.${k} is missing`);
  assert.ok(Array.isArray(o.actions) && Array.isArray(o.evidence) && Array.isArray(o.coverage.sources) && Array.isArray(o.coverage.gaps), `${agent}: common keys have the wrong shape`);
  assert.equal(row.mode, "rules", `${agent}: with SCM_LLM=off the document must be rules-mode`);
  const ids = new Set(o.evidence.map((e: any) => e.id));
  for (const a of o.actions) {
    for (const f of ["id", "title", "detail", "how_to", "workstream", "owner", "priority", "evidence_ids"]) assert.ok(a[f] != null && a[f] !== "", `${agent}: action ${a.id} lacks ${f}`);
    assert.ok(a.how_to.length > 60, `${agent}: action ${a.id} how_to is not a real instruction`);
    for (const e of a.evidence_ids) assert.ok(ids.has(e), `${agent}: action ${a.id} cites unknown evidence ${e}`);
  }
  assert.equal(new Set(o.actions.map((a: any) => a.id)).size, o.actions.length, `${agent}: duplicate action ids`);
  if (process.env.S3_DUMP) {
    const fs = await import("node:fs");
    fs.mkdirSync(process.env.S3_DUMP, { recursive: true });
    const tag = `${agent}-${campaignId.slice(0, 4)}-${Date.now() % 100000}`;
    fs.writeFileSync(`${process.env.S3_DUMP}/${tag}.md`, row.markdown);
    fs.writeFileSync(`${process.env.S3_DUMP}/${tag}.json`, JSON.stringify(o, null, 1));
    fs.writeFileSync(`${process.env.S3_DUMP}/${tag}.log`, row.log.map((l) => `${(l as { at?: string }).at?.slice(11, 23) ?? ""} ${l.msg}`).join("\n"));
  }
  const w = words(row.markdown), bytes = Buffer.byteLength(JSON.stringify(o));
  assert.ok(w >= (opt.minWords ?? 600) && w <= 1500, `${agent}: markdown is ${w} words (need ${opt.minWords ?? 600}-1500)`);
  assert.ok(bytes <= 220_000, `${agent}: output is ${bytes} bytes`);
  lap(`${agent}: done in ${(row.ms / 1000).toFixed(1)}s · ${w} words · ${o.actions.length} actions · ${o.evidence.length} evidence · ${(bytes / 1024).toFixed(0)} KB · gaps ${o.coverage.gaps.length}`);
  return o;
}

/** Search Console rows straight from scm.demoworld, used only while S1's demo seeder is still a stub. */
async function ensureGsc(tenantId: string, campaignId: string) {
  await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId).catch((e) => console.log("   connect seedDemo failed:", (e as Error).message));
  const have = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1`, [tenantId]));
  if (have?.n) return lap(`Search Console demo rows from S1's seeder: ${have.n}`);
  const d = await runPy<{ rows: [string, string, string, number, number, number][] }>("kwselect_demo_gsc", { days: 480 });
  for (let i = 0; i < d.rows.length; i += 2000)
    await tx([tenantId], (q) => q.q(
      `insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position, country, device, search_type)
       select $1, 'demo', 'voltramotors.example', x.date, x.query, x.page, x.clicks, x.impressions, x.position, 'ind', 'MOBILE', 'web'
         from jsonb_to_recordset($2::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8)`,
      [tenantId, JSON.stringify(d.rows.slice(i, i + 2000).map(([date, query, page, clicks, impressions, position]) => ({ date, query, page, clicks, impressions, position })))]));
  lap(`Search Console demo rows generated in the test from scm.demoworld (S1's seeder is still a stub): ${d.rows.length}`);
}

async function demoBrand() {
  const { tenantId, campaignId } = await fixture();
  await ensureGsc(tenantId, campaignId);
  await (await import("@/server/keywords/demo")).seedDemo(tenantId, campaignId);
  await (await import("@/server/keywords/demo")).seedDemo(tenantId, campaignId);      // idempotent
  const n = await tx([tenantId], async (q) => ({
    kw: (await q.one<{ n: number }>(`select count(*)::int n from kw_metrics`))!.n, dk: (await q.one<{ n: number }>(`select count(*)::int n from domain_keywords where campaign_id = $1`, [campaignId]))!.n,
    serp: (await q.one<{ n: number }>(`select count(*)::int n from serp_rows where campaign_id = $1`, [campaignId]))!.n, rh: (await q.one<{ n: number }>(`select count(*)::int n from rank_history where campaign_id = $1`, [campaignId]))!.n,
  }));
  assert.ok(n.kw >= 70 && n.dk > 3000 && n.serp > 800 && n.rh > 20000, `demo seed counts ${JSON.stringify(n)}`);
  lap(`demo seed: ${n.kw} kw_metrics, ${n.dk} domain_keywords, ${n.serp} serp_rows, ${n.rh} rank_history`);

  const comp = await runOne(tenantId, campaignId, "competitors");
  assert.ok(comp.sov.overall.length >= 5, "share of voice covers the brand and competitors");
  const total = comp.sov.overall.reduce((s: number, x: any) => s + x.sov, 0);
  assert.ok(Math.abs(total - 1) < 0.01, `shares of voice sum to ${total}`);
  assert.ok(comp.competitors.length > 0 && comp.competitors.every((x: any) => x.kind === "listed"), "only the competitors named in the brief are analysed — nothing is discovered");
  assert.equal(comp.sov.basis, "estimated");
  assert.ok(comp.sov.trend.length >= 6 && comp.sov.by_cluster.length >= 5 && comp.sov.by_location.length >= 1, "trend, cluster and location cuts");
  assert.ok(comp.keyword_gap.missing.length && comp.keyword_gap.weak.length, "gap tables");

  const kw = await runOne(tenantId, campaignId, "keywords");
  const types = new Set(kw.portfolio.map((p: any) => p.kw_type));
  for (const t of TYPES) assert.ok(kw.mix.some((m: any) => m.kw_type === t && typeof m.why === "string" && m.why.length > 20), `mix lists ${t} with a reason`);
  lap(`keywords: portfolio ${kw.portfolio.length}, types in portfolio ${[...types].sort().join(", ")}; model ${kw.model.status}; tracked ${kw.tracked}`);
  const pageOf = new Map<string, string>();
  for (const p of kw.portfolio) {
    assert.ok(p.target_page && ["improve", "create"].includes(p.page_action), `${p.keyword}: no target page`);
    assert.ok(!pageOf.has(p.keyword), `${p.keyword} appears twice in the portfolio`);
    pageOf.set(p.keyword, p.target_page);
    assert.ok(p.win_prob_top3 >= 0 && p.win_prob_top3 <= p.win_prob_top10 + 1e-9 && p.win_prob_top10 <= 1, `${p.keyword}: probabilities out of range`);
  }
  const tracked = await tx([tenantId], (q) => q.q<{ keyword: string; n: number }>(`select keyword, count(*)::int n from tracked_keywords where campaign_id = $1 group by 1`, [campaignId]));
  assert.ok(tracked.length > 0 && tracked.length <= 1000, `tracked keywords ${tracked.length} (cap 1000)`);
  assert.equal(tracked.length, kw.tracked);
  assert.ok(tracked.every((t) => t.n === 1), "a keyword is tracked once");
  const model = await tx([tenantId], (q) => q.one<{ status: string; metrics: any; kind: string }>(`select kind, status, metrics from ml_models where campaign_id = $1 and kind = 'win_probability' order by created_at desc limit 1`, [campaignId]));
  assert.ok(model && ["ready", "insufficient_data"].includes(model.status), "ml_models row for the win-probability model");
  for (const t of ["top3", "top10"]) {
    const m = model.metrics?.[t];
    if (m?.status === "ready") assert.ok(m.n_test >= 40 && m.accuracy >= 0 && m.accuracy <= 1 && /hold-out/.test(m.measured_on), `${t} metrics are hold-out metrics`);
    else if (m) assert.ok(typeof m.need === "string" && m.need.length > 20, `${t} says what is needed`);
  }
  lap(`win-probability: ${model.status} · top10 ${JSON.stringify(model.metrics?.top10 && { status: model.metrics.top10.status, acc: model.metrics.top10.accuracy, auc: model.metrics.top10.roc_auc, n_test: model.metrics.top10.n_test })} · top3 ${JSON.stringify(model.metrics?.top3 && { status: model.metrics.top3.status, acc: model.metrics.top3.accuracy, n_test: model.metrics.top3.n_test })}`);
  const seeded = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from rank_history where campaign_id = $1 and source = 'gsc'`, [campaignId]));
  assert.ok(seeded!.n > 1000, `rank_history seeded from Search Console (${seeded!.n})`);

  const an = await runOne(tenantId, campaignId, "analyser");
  for (const w of ["30", "60"]) {
    const W = an.windows[w];
    assert.ok(W && W.from && W.to && W.prev_from && W.prev_to, `window ${w} has its dates`);
    assert.equal(W.counts.winning + W.counts.lost + W.counts.retention, W.keywords_total, `window ${w}: statuses add up`);
    assert.ok(W.counts.winning > 0 && W.counts.lost > 0 && W.counts.retention > 0, `window ${w}: all three statuses occur in the demo (${JSON.stringify(W.counts)})`);
    for (const k of W.keywords) {
      assert.ok(["winning", "lost", "retention"].includes(k.status) && typeof k.ai === "boolean" && ["evidence", "inferred"].includes(k.reason_basis) && k.reason && k.action && k.strategy, `window ${w}: ${k.keyword} row incomplete`);
      if (k.reason_basis === "evidence" && !["held", "new"].includes(k.reason_check)) assert.ok(k.checks.length > 0, `${k.keyword}: evidence without a fired check`);
    }
    lap(`analyser ${w}d: ${JSON.stringify(W.counts)} · at stake ${JSON.stringify(W.clicks_at_stake)} · reasons ${JSON.stringify(W.reason_counts)}`);
  }
  assert.equal(an.tolerance.tolerance_positions, 1);
  assert.deepEqual(an.tolerance.windows_days, [30, 60]);
  const d30 = (+new Date(an.windows["30"].to) - +new Date(an.windows["30"].from)) / 864e5 + 1, d60 = (+new Date(an.windows["60"].to) - +new Date(an.windows["60"].from)) / 864e5 + 1;
  assert.equal(d30, 30); assert.equal(d60, 60);

  const serp = await runOne(tenantId, campaignId, "serp");
  assert.equal(serp.keywords.length, kw.portfolio.length, "one results-page row per target keyword");
  assert.ok(serp.feature_counts.length >= 4 && serp.winnable.length > 0, "features and winnable openings");
  for (const k of serp.keywords) assert.ok(Array.isArray(k.features) && ["observed", "estimated", "assumed"].includes(k.basis), `${k.keyword}: serp row shape`);

  const { statusBoard, refreshRanks } = await import("@/server/keywords");
  for (const w of [30, 60] as const) {
    const b = await statusBoard(tenantId, campaignId, w);
    assert.equal(b.window, w);
    assert.equal(b.counts.winning + b.counts.lost + b.counts.retention, b.keywords_total);
    assert.deepEqual(b.counts, an.windows[String(w)].counts, `board ${w}d agrees with the analyser`);
    assert.ok(b.tracked <= b.cap && b.cap === 1000);
    lap(`statusBoard ${w}d: ${JSON.stringify(b.counts)} · ${b.keywords.length} rows · tracked ${b.tracked}/${b.cap}`);
  }
  const rr = await refreshRanks(tenantId, campaignId);
  assert.ok(rr.demo > 0 && rr.dataforseo === 0, "refreshRanks on the demo brand uses the demo world and no paid call");
  lap(`refreshRanks: ${JSON.stringify({ gsc: rr.gsc, demo: rr.demo, dataforseo: rr.dataforseo })}`);

  // The board is built once and kept until its data changes; reads meanwhile never start a second build.
  const { boardBuilds, clearBoardCache } = await import("@/server/keywords");
  await statusBoard(tenantId, campaignId, 30); // refreshRanks just cleared it, so this builds
  const n0 = boardBuilds();
  await statusBoard(tenantId, campaignId, 60);
  assert.equal(boardBuilds(), n0, "an unchanged board is reused, not rebuilt");
  clearBoardCache(campaignId);
  await Promise.all(([30, 60, 30] as const).map((w) => statusBoard(tenantId, campaignId, w)));
  assert.equal(boardBuilds(), n0 + 1, "reads at the same time after a change share one build");
  const probe = (sql: string) => tx([tenantId], (q) => q.q(sql, [tenantId, campaignId]));
  await probe(`insert into tracked_keywords (tenant_id, campaign_id, keyword) values ($1, $2, 'board cache probe')`);
  await statusBoard(tenantId, campaignId, 30);
  assert.equal(boardBuilds(), n0 + 2, "newer data: the built board is served and one rebuild starts behind it");
  await statusBoard(tenantId, campaignId, 30, { fresh: true });
  await statusBoard(tenantId, campaignId, 60);
  assert.equal(boardBuilds(), n0 + 2, "a snapshot waits for that rebuild, and later reads reuse it");
  await probe(`delete from tracked_keywords where tenant_id = $1 and campaign_id = $2 and keyword = 'board cache probe'`);
  const settled = await statusBoard(tenantId, campaignId, 30, { fresh: true });
  // A restart (memory empty): the stored board is read back, not rebuilt — and it is the same board.
  const mem = (globalThis as any).__scmBoardState;
  mem.done.clear(); mem.epoch.clear();
  const n1 = boardBuilds();
  const afterRestart = await statusBoard(tenantId, campaignId, 30);
  assert.equal(boardBuilds(), n1, "after a restart the stored board is served, not rebuilt");
  assert.deepEqual(afterRestart.counts, settled.counts, "the stored board is the one that was built");
  // An explicit change marks the stored board out of date too, so a restart before the rebuild still rebuilds.
  await clearBoardCache(campaignId);
  const row = await tx([tenantId], (q) => q.one<{ version: string }>(`select version from keyword_boards where campaign_id = $1`, [campaignId]));
  assert.equal(row?.version, "", "a cleared board is marked out of date in the table");
  await statusBoard(tenantId, campaignId, 30);
  assert.equal(boardBuilds(), n1 + 1, "and the next look rebuilds it");
  lap("board cache: reused while unchanged, one shared build per change, stored across a restart");
  return { tenantId, campaignId };
}

/** A real (non-demo) brand with no provider keys and no data at all, then with Search Console only. */
async function realBrand() {
  const agency = (await sysOne<{ id: string }>(`select id from agencies limit 1`))!;
  const t = await createTenant(agency.id, { name: "Northwind Cycles", domain: "northwind.example", industry: "Bicycles" });
  const c = (await sysOne<{ id: string }>(
    `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, competitors, objective, seed_keywords, brand_terms, scope, status, is_demo)
     values ($1,'Northwind test','Northwind Cycles','Bicycles','https://northwind.example', current_date, current_date + 89, 'India — Pune, Mumbai', $2, 'Grow organic enquiries', $3, $4, '["onpage","technical"]', 'connected', false) returning id`,
    [t.id, JSON.stringify([{ name: "Rival Bikes", url: "https://rival.example" }, { name: "No Site Co" }]), JSON.stringify(["city bike", "hybrid bicycle"]), JSON.stringify(["Northwind"])]))!;
  // (a) nothing connected: every agent must still return a full rules-mode document that says what is missing
  for (const a of ["competitors", "keywords", "analyser", "serp"] as const) {
    const o = await runOne(t.id, c.id, a, { minWords: 250 });
    assert.ok(o.coverage.gaps.length > 0, `${a}: a brand with no data must list gaps`);
    assert.ok(!JSON.stringify(o).includes("voltra"), `${a}: demo rows leaked into a real brand`);
  }
  const none = await tx([t.id], (q) => q.one<{ n: number }>(`select (select count(*) from domain_keywords where campaign_id = $1)::int + (select count(*) from serp_rows where campaign_id = $1)::int n`, [c.id]));
  assert.equal(none!.n, 0, "no synthetic rows for a real brand");
  // (b) Search Console only (60 queries, 200 days)
  const rows: Record<string, unknown>[] = [];
  const base = ["city bike", "hybrid bicycle", "bicycle for adults", "gear cycle price", "best city bike under 20000", "northwind cycles", "northwind hybrid", "cycle shop in pune", "cycle shop in mumbai", "how to choose a bicycle size"];
  for (let k = 0; k < 60; k++) {
    const q = k < base.length ? base[k] : `${base[k % base.length]} ${["online", "review", "2026", "for men", "for women", "near me"][Math.floor(k / 10)]}`;
    for (let d = 0; d < 200; d++) {
      const pos = Math.max(1, 4 + (k % 17) + (k % 3 === 0 ? d / 25 : k % 3 === 1 ? -d / 40 : 0) + ((k * 7 + d) % 5) / 5);
      const impr = 20 + ((k * 13) % 90);
      rows.push({ date: new Date(Date.now() - (d + 3) * 864e5).toISOString().slice(0, 10), query: q, page: `https://northwind.example/${["bikes", "hybrid", "guide", "stores"][k % 4]}`, clicks: Math.round(impr * Math.max(0.005, 0.3 / pos)), impressions: impr, position: pos });
    }
  }
  for (let i = 0; i < rows.length; i += 2000)
    await tx([t.id], (q) => q.q(`insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position, country, device, search_type)
      select $1, 'direct', 'northwind.example', x.date, x.query, x.page, x.clicks, x.impressions, x.position, 'ind', 'MOBILE', 'web' from jsonb_to_recordset($2::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8)`, [t.id, JSON.stringify(rows.slice(i, i + 2000))]));
  const comp = await runOne(t.id, c.id, "competitors", { minWords: 250 });
  assert.equal(comp.sov.overall.length, 0, "no share of voice without competitor data");
  assert.ok(comp.coverage.gaps.some((g: string) => /DataForSEO|Ahrefs/.test(g)), "the missing provider is named");
  const kw = await runOne(t.id, c.id, "keywords");
  assert.ok(kw.portfolio.length >= 20, `Search Console alone gives a portfolio (${kw.portfolio.length})`);
  assert.ok(kw.portfolio.every((p: any) => p.volume == null), "no search volume is invented without a keyword tool");
  assert.ok(kw.coverage.gaps.some((g: string) => /volume/i.test(g)), "the missing volumes are stated");
  assert.equal(kw.model.status, "insufficient_data", "200 days of history is not enough for a 90-day horizon with a purged hold-out? (expect insufficient or ready)");
  const an = await runOne(t.id, c.id, "analyser");
  assert.ok(an.windows["30"].keywords_total >= 50 && an.windows["60"].keywords_total >= 50);
  assert.ok(an.windows["60"].keywords.some((k: any) => k.reason_basis === "inferred"), "with no evidence stores, moved keywords are 'inferred'");
  const serp = await runOne(t.id, c.id, "serp", { minWords: 250 });
  assert.ok(serp.keywords.every((k: any) => k.source === "not measured" && k.features.length === 0), "no results-page features are invented");
  lap(`real brand (Search Console only): portfolio ${kw.portfolio.length}, model ${kw.model.status}, 60d ${JSON.stringify(an.windows["60"].counts)}`);
}

if (only !== "real") await demoBrand();
else await fixture();
if (only !== "demo") await realBrand();
await sys(`select 1`);
console.log(`\nS3 OK — all assertions passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
