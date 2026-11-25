/* eslint-disable @typescript-eslint/no-explicit-any -- test script: agent outputs are untyped JSON */
// S4 (Site) slice test — seeds the demo crawl, runs technical / onpage / architecture / international through
// runAgent on a scratch database with models and providers off, and asserts the contract's output keys.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s4-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { seedDemo } from "@/server/crawl/demo";
import { loadSite, quickHealth, storeCrawl } from "@/server/crawl";

const t0 = Date.now();
const { tenantId, campaignId } = await fixture();
let failed = 0;
const ok = (name: string, fn: () => void) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${(e as Error).message.split("\n")[0]}`); } };
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
type Out = Record<string, any>;
async function result(agent: string): Promise<{ status: string; error: string | null; output: Out; markdown: string; mode: string | null; log: { msg: string }[] }> {
  const r = await tx([tenantId], (q) => q.one<any>(`select status, error, output, markdown, mode, log from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));
  return { status: r?.status ?? "missing", error: r?.error ?? null, output: r?.output ?? {}, markdown: r?.markdown ?? "", mode: r?.mode ?? null, log: r?.log ?? [] };
}
function common(agent: string, r: Awaited<ReturnType<typeof result>>, keys: string[], prefix: string) {
  ok(`${agent}: finished (status ${r.status}${r.error ? ` — ${r.error}` : ""})`, () => assert.equal(r.status, "done"));
  ok(`${agent}: rules-mode document`, () => assert.equal(r.mode, "rules"));
  ok(`${agent}: required keys ${keys.join(", ")}`, () => { for (const k of keys) assert.ok(k in r.output, `missing ${k}`); });
  ok(`${agent}: actions[], evidence[], coverage{sources, gaps}`, () => {
    assert.ok(Array.isArray(r.output.actions) && Array.isArray(r.output.evidence));
    assert.ok(Array.isArray(r.output.coverage?.sources) && Array.isArray(r.output.coverage?.gaps));
    const ids = new Set<string>();
    const evIds = new Set((r.output.evidence as Out[]).map((e) => e.id));
    for (const a of r.output.actions as Out[]) {
      assert.ok(a.id.startsWith(prefix) && !ids.has(a.id), `action id ${a.id}`); ids.add(a.id);
      for (const k of ["title", "detail", "how_to", "workstream", "owner", "priority", "evidence_ids"]) assert.ok(a[k] != null && a[k] !== "", `action ${a.id} has no ${k}`);
      assert.ok(String(a.how_to).length >= 30, `action ${a.id} how_to is too short to follow`);
      assert.ok(a.evidence_ids.length && a.evidence_ids.every((e: string) => evIds.has(e)), `action ${a.id} evidence`);
      assert.ok(a.impact == null || ["observed", "estimated", "assumed"].includes(a.impact.basis), `action ${a.id} impact basis`);
    }
  });
  ok(`${agent}: markdown ${words(r.markdown)} words (600–1500)`, () => assert.ok(words(r.markdown) >= 600 && words(r.markdown) <= 1500));
  ok(`${agent}: output ${Math.round(JSON.stringify(r.output).length / 1024)} KB (≤ ~200 KB)`, () => assert.ok(JSON.stringify(r.output).length < 230_000));
}

console.log("— demo crawl seed");
const seeded = await seedDemo(tenantId, campaignId);
const rows = await tx([tenantId], (q) => q.q<Out>(`select url, status, is_own, indexable, depth, title, meta_description, word_count, images_missing_alt, render_diff, redirect_to, schema_types, facts from crawl_pages where campaign_id = $1`, [campaignId]));
const own = rows.filter((r) => r.is_own);
const byPath = (p: string) => own.find((r) => new URL(r.url).pathname === p);
ok(`crawl_pages filled (${own.length} own, ${rows.length - own.length} competitor rows; seed reports ${seeded.pages} pages, ${seeded.rendered} rendered)`, () => assert.ok(own.length >= 30 && rows.length - own.length >= 8));
ok("no demo URL was fetched (every own row is on voltramotors.example and marked demo)", () => assert.ok(own.every((r) => r.url.startsWith("https://voltramotors.example") && r.facts?.source === "demo")));
ok("imperfections present: missing descriptions", () => assert.ok(own.filter((r) => r.status === 200 && r.indexable && !r.meta_description).length >= 5));
ok("imperfections present: duplicate titles on /s1 and /s2", () => assert.equal(byPath("/s1")?.title, byPath("/s2")?.title));
ok("imperfections present: thin subsidy guide", () => assert.ok(byPath("/guides/ev-subsidy")!.word_count < 200));
ok("imperfections present: JavaScript-only product copy (render_diff)", () => { const d = byPath("/s1")?.render_diff ?? byPath("/s2")?.render_diff; assert.ok(d && d.words_rendered > 5 * d.words_raw); });
ok("imperfections present: no Product / FAQPage schema", () => assert.ok(!byPath("/s2")!.schema_types.includes("Product") && !byPath("/faq")!.schema_types.includes("FAQPage")));
ok("imperfections present: orphan city pages", () => assert.equal(own.filter((r) => r.facts?.orphan).length, 5));
ok("imperfections present: redirect chain /scooters → /electric-scooter → /electric-scooters", () => assert.ok(byPath("/scooters")?.redirect_to?.endsWith("/electric-scooter") && byPath("/electric-scooter")?.redirect_to?.endsWith("/electric-scooters")));
ok("imperfections present: images without alt", () => assert.ok(own.reduce((s, r) => s + (r.images_missing_alt ?? 0), 0) >= 8));
const site = await loadSite(tenantId, campaignId);
ok("crawl_sites row with robots.txt and sitemap", () => assert.ok(site && site.robots_status === 200 && (site.sitemap_urls ?? []).length > 20 && site.source === "demo"));

console.log("— technical (Agent 13)");
assert.ok(await runAgent(tenantId, campaignId, "technical"), "technical agent threw");
const te = await result("technical");
common("technical", te, ["score", "areas", "issues", "wins", "schema", "js", "cwv", "platform", "vs_competitors", "crawl"], "T-");
ok("technical: six areas scored, overall 0–100", () => { assert.equal(te.output.areas.length, 6); assert.ok(te.output.score > 0 && te.output.score < 100); });
ok("technical: issue rows carry the contract fields", () => { for (const i of te.output.issues) for (const k of ["id", "area", "check", "severity", "status", "urls_affected", "sample_urls", "template", "why", "fix", "effort_hours", "risk"]) assert.ok(k in i, `${i.id} lacks ${k}`); });
ok("technical: finds the JS-only product template", () => assert.ok(te.output.js.templates.some((t: Out) => t.risk === "high" && t.words_rendered > t.words_raw * 5)));
ok("technical: schema build pack has ready JSON-LD with marked placeholders for Product, FAQPage, LocalBusiness", () => {
  for (const t of ["Product", "FAQPage", "LocalBusiness"]) { const m = te.output.schema.missing.find((x: Out) => x.type === t); assert.ok(m, `${t} not listed as missing`); assert.ok(m.jsonld.includes('"@type": "' + t + '"') && m.jsonld.includes("application/ld+json")); }
  assert.ok(te.output.schema.missing.find((x: Out) => x.type === "Product").jsonld.includes("REPLACE:"));
  assert.ok(te.output.schema.missing.find((x: Out) => x.type === "FAQPage" && x.page_type === "faq").jsonld.includes("How long does the Voltra S2 battery last?"));
});
ok("technical: redirect chain, orphans, broken link and canonicalised city pages are in the register", () => { const all = te.output.issues.map((i: Out) => i.check).join(" | "); for (const s of ["Redirects go straight", "reachable through internal links", "missing pages (4xx)", "canonicalised to another URL"]) assert.ok(all.includes(s), s); });
ok("technical: platform detected from the crawl (Next.js)", () => assert.equal(te.output.platform.cms, "Next.js"));
ok("technical: competitor comparison present and labelled crawl", () => assert.ok(te.output.vs_competitors.length >= 4 && te.output.vs_competitors.every((v: Out) => v.basis === "crawl")));
ok("technical: speed figures are labelled as demo lab values, not field data", () => assert.ok(/demo/.test(te.output.cwv.source) && te.output.cwv.field == null));
ok("technical: says the algorithm agent has not run", () => assert.ok(te.output.coverage.gaps.some((g: string) => /algorithm agent has not run/.test(g))));

console.log("— onpage (Agent 12), no upstream output");
assert.ok(await runAgent(tenantId, campaignId, "onpage"), "onpage agent threw");
let on = await result("onpage");
common("onpage", on, ["inventory", "pages", "gaps", "metadata", "alt", "briefs", "calendar"], "O-");
ok("onpage: metadata counts keys", () => { for (const k of ["missing_title", "dup_title", "long_title", "missing_desc", "dup_desc", "missing_h1", "multi_h1"]) assert.ok(k in on.output.metadata.counts, k); assert.ok(on.output.metadata.counts.missing_desc >= 5 && on.output.metadata.counts.dup_title >= 2); });
ok("onpage: every rewrite passes the code checks (title ≤ 60, description 70–160)", () => { assert.ok(on.output.metadata.rewrites.length >= 5); for (const r of on.output.metadata.rewrites) { if (r.title_new) assert.ok(r.title_new.length <= 60, r.title_new); if (r.desc_new) assert.ok(r.desc_new.length <= 160, r.desc_new); } });
ok("onpage: alt audit with rewrites marked for review", () => assert.ok(on.output.alt.missing >= 8 && on.output.alt.rewrites.length >= 5 && on.output.alt.rewrites.every((a: Out) => a.alt_new && a.needs_review)));
ok("onpage: decisions are one of keep / improve / merge / redirect / remove", () => assert.ok(on.output.pages.length >= 30 && on.output.pages.every((p: Out) => ["keep", "improve", "merge", "redirect", "remove"].includes(p.decision))));
ok("onpage: says Search Console / the portfolio are missing instead of filling them", () => assert.ok(on.output.coverage.gaps.some((g: string) => /keyword agent|portfolio/i.test(g))));

console.log("— architecture (Agent 14), no upstream output");
assert.ok(await runAgent(tenantId, campaignId, "architecture"), "architecture agent threw");
let ar = await result("architecture");
common("architecture", ar, ["depth", "deep_targets", "orphans", "authority", "cannibalisation", "hubs", "internal_links", "redirects"], "A-");
ok("architecture: depth histogram, 5 orphans, PageRank for every listed page", () => { assert.ok(ar.output.depth.length >= 3); assert.equal(ar.output.orphans.length, 5); assert.ok(ar.output.authority.length >= 10 && ar.output.authority.every((a: Out) => a.internal_rank >= 0 && a.internal_rank <= 100)); });
ok("architecture: internal link list rows are from / to / anchor", () => { assert.ok(ar.output.internal_links.length >= 5); for (const l of ar.output.internal_links) assert.ok(l.from && l.to && l.anchor && l.from !== l.to); });
ok("architecture: redirect map collapses the chain and maps the 404", () => assert.ok(ar.output.redirects.some((r: Out) => r.from.endsWith("/scooters") && r.to.endsWith("/electric-scooters")) && ar.output.redirects.some((r: Out) => r.from.endsWith("/charging/installation"))));

console.log("— with first-party rows and a keyword portfolio (partial upstream)");
const { DEMO_DOMAIN } = await import("@/server/demo/brief");
const U = (p: string) => `https://${DEMO_DOMAIN}${p}`;
const today = new Date();
const day = (n: number) => new Date(+today - n * 864e5).toISOString().slice(0, 10);
const gsc: [string, string, number, number, number, number][] = [ // page, query, clicks/day recent, clicks/day before, impressions/day, position
  [U("/guides/ev-subsidy"), "electric scooter subsidy", 0.1, 0.4, 30, 38], [U("/blog/old-fame-subsidy-explained"), "electric scooter subsidy", 0.3, 0.6, 35, 14],
  [U("/guides/ev-subsidy"), "pm e drive subsidy", 0.1, 0.2, 20, 41], [U("/blog/old-fame-subsidy-explained"), "pm e drive subsidy", 0.1, 0.2, 22, 18],
  [U("/charging"), "electric scooter charging", 1.2, 0.8, 60, 9], [U("/compare"), "ather vs ola", 0.2, 1.1, 50, 21], [U("/electric-scooters"), "electric scooter", 2.5, 2.4, 900, 27],
  [U("/s2"), "voltra s2", 40, 38, 160, 1.2], [U("/s2/price"), "electric scooter price", 1.5, 1.4, 400, 19], [U("/technology/battery-range"), "electric scooter range", 2.2, 1.5, 120, 8],
];
await tx([tenantId], async (q) => {
  for (const [page, query, cNow, cPrev, imp, pos] of gsc)
    for (const d of [5, 35, 65, 95, 125, 155])
      await q.q(`insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position, search_type) values ($1,'demo',$2,$3,$4,$5,$6,$7,$8,'web')`,
        [tenantId, DEMO_DOMAIN, day(d), query, page, (d <= 90 ? cNow : cPrev) * 30, imp * 30, pos]);
  for (const p of ["/s2", "/charging", "/electric-scooters", "/guides/ev-subsidy"])
    await q.q(`insert into ga4_pages (tenant_id, source, date, channel, page_path, views, users, sessions, entrances, engagement_seconds, key_events) values ($1,'demo',$2,'Organic Search',$3,900,600,700,650,42000,21)`, [tenantId, day(10), p]);
  const kw = (keyword: string, cluster: string, page: string | null, volume: number, intent: string, extra: Out = {}) => ({ keyword, cluster, kw_type: "secondary", intent, volume, difficulty: 40, position: null, win_prob_top3: 0.2, win_prob_top10: 0.5,
    target_position: 5, target_month: null, target_page: page ? U(page) : U("/rent"), page_action: page ? "improve" : "create", exp_clicks: Math.round(volume * 0.03), exp_conversions: null, basis: "estimated", ...extra });
  const portfolio = [kw("electric scooter", "electric scooter (category)", "/electric-scooters", 450000, "commercial"), kw("best electric scooter in india", "electric scooter (category)", "/electric-scooters", 90500, "commercial"),
    kw("electric scooter price", "price & on-road cost", "/s2/price", 165000, "transactional"), kw("electric scooter subsidy", "subsidy & policy", "/guides/ev-subsidy", 33100, "informational"),
    kw("pm e drive subsidy", "subsidy & policy", "/guides/ev-subsidy", 27100, "informational"), kw("electric scooter charging", "charging", "/charging", 18100, "informational"),
    kw("how to charge electric scooter at home", "charging", "/charging", 4400, "informational"), kw("electric scooter range", "range & battery", "/technology/battery-range", 40500, "informational"),
    kw("ather vs ola", "comparisons", "/compare", 14800, "commercial"), kw("electric scooter on rent in bengaluru", "city pages (programmatic)", null, 1950, "transactional"),
    kw("is it worth renting an electric scooter", "city pages (programmatic)", null, 700, "informational")];
  await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, output, markdown, mode, started_at, finished_at) values ($1,$2,'keywords','done',$3::jsonb,'(test portfolio)','rules',now(),now())
             on conflict (campaign_id, agent) do update set status = 'done', output = excluded.output`, [tenantId, campaignId, JSON.stringify({ portfolio, clusters: [], tracked: portfolio.length })]);
});
assert.ok(await runAgent(tenantId, campaignId, "onpage"), "onpage agent threw (second run)");
on = await result("onpage");
common("onpage (with data)", on, ["inventory", "pages", "gaps", "metadata", "alt", "briefs", "calendar"], "O-");
const pg = (p: string) => on.output.pages.find((x: Out) => new URL(x.url).pathname === p);
ok("onpage: traffic joined from gsc_rows / ga4_pages and labelled observed", () => { const t = pg("/charging").traffic; assert.equal(t.basis, "observed"); assert.equal(Math.round(t.clicks), 108); assert.equal(t.sessions, 700); });
ok("onpage: decayed page found (/compare clicks down)", () => assert.ok(pg("/compare").issues.some((i: string) => /decayed/.test(i))));
ok("onpage: cannibalising old blog post is merged or redirected into the target page", () => { const p = pg("/blog/old-fame-subsidy-explained"); assert.ok(["merge", "redirect"].includes(p.decision), p.decision); assert.equal(p.merge_into, "/guides/ev-subsidy"); });
ok("onpage: thin subsidy guide is to be improved, compared with the competitor page that ranks", () => { const p = pg("/guides/ev-subsidy"); assert.equal(p.decision, "improve"); assert.ok(p.vs_top && p.vs_top.competitor_words > p.words); });
ok("onpage: content gap for the portfolio keywords with no page", () => assert.ok(on.output.gaps.some((g: Out) => g.keywords.includes("electric scooter on rent in bengaluru") && g.page_to_create)));
ok("onpage: briefs carry the contract fields", () => { assert.ok(on.output.briefs.length >= 3); for (const b of on.output.briefs) for (const k of ["id", "page", "page_action", "keyword", "cluster", "intent", "outline", "questions", "proof", "internal_links", "schema", "title", "description"]) assert.ok(k in b, `${b.id} lacks ${k}`); });
ok("onpage: calendar sized to content_per_month (12) and ordered", () => { assert.ok(on.output.calendar.length >= 5); for (const m of on.output.calendar) assert.ok(m.items.filter((i: Out) => i.counts_to_capacity).length <= 12, m.month); });
assert.ok(await runAgent(tenantId, campaignId, "architecture"), "architecture agent threw (second run)");
ar = await result("architecture");
common("architecture (with data)", ar, ["depth", "deep_targets", "orphans", "authority", "cannibalisation", "hubs", "internal_links", "redirects"], "A-");
ok("architecture: cannibalisation on 'electric scooter subsidy' with a decision and the page to keep", () => { const c = ar.output.cannibalisation.find((x: Out) => x.keyword === "electric scooter subsidy"); assert.ok(c && ["merge", "redirect", "differentiate"].includes(c.decision) && c.keep.endsWith("/guides/ev-subsidy") && c.urls.length === 2); });
ok("architecture: battery-range target page is flagged four clicks deep", () => assert.ok(ar.output.deep_targets.some((d: Out) => d.url.endsWith("/technology/battery-range") && d.depth === 4)));
ok("architecture: topic hubs with a pillar per priority cluster", () => assert.ok(ar.output.hubs.length >= 4 && ar.output.hubs.some((h: Out) => h.cluster === "charging" && h.pillar?.endsWith("/charging"))));

console.log("— international (Agent 18)");
assert.ok(await runAgent(tenantId, campaignId, "international"), "international agent threw");
let it = await result("international");
ok("international: skipped while the brief's scope leaves it out", () => assert.equal(it.status, "skipped"));
await tx([tenantId], (q) => q.q(`update campaigns set scope = scope || '["international"]'::jsonb, geography = 'India, United Arab Emirates, Germany', languages = 'English, German' where id = $1`, [campaignId]));
assert.ok(await runAgent(tenantId, campaignId, "international"), "international agent threw (in scope)");
it = await result("international");
common("international", it, ["in_scope", "markets", "structure", "hreflang", "plan"], "I-");
ok("international: three markets, no hreflang found, folders recommended with a ready hreflang set", () => { assert.equal(it.output.markets.length, 3); assert.equal(it.output.hreflang.found, 0); assert.ok(it.output.hreflang.issues.length >= 1); assert.ok(/hreflang="de-DE"/.test(it.output.hreflang.snippet)); });

console.log("— a real brand whose site cannot be read");
const real = await tx([tenantId], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, site_scope, priority_pages, geography, languages, competitors, objective, targets, business_value, platform, seed_keywords, brand_terms, negative_terms, scope, depth, status, is_demo)
   values ($1,'Blocked site test','Acme','Widgets','','domain','[]','India','English','[]','Grow organic clicks','{}','{}','{}','[]','["acme"]','[]','["technical","onpage"]','standard','connected',false) returning id`, [tenantId]));
await storeCrawl(tenantId, real!.id, { site: "acme.invalid", start_url: "https://acme.invalid/", rows: [], site_info: { robots_status: 403, robots_txt: "", robots: {}, sitemaps: [], sitemap_urls: [], sitemap_url_count: 0 },
  summary: { pages: 0, method: "scrapy", rendered: 0, render_error: null }, gaps: ["No page of acme.invalid could be read — the server refused the crawler (12 × HTTP 403/429). The technical findings below are limited to robots.txt and the sitemap."], notes: [] }, "crawl");
// keep the stored (blocked) crawl: a brief without a URL cannot be re-crawled, so the agents must work from what is stored and say so
for (const agent of ["technical", "onpage", "architecture"] as const) {
  assert.ok(await runAgent(tenantId, real!.id, agent), `${agent} threw on the blocked site`);
  const r = await tx([tenantId], (q) => q.one<any>(`select status, error, output, markdown, mode from agent_runs where campaign_id = $1 and agent = $2`, [real!.id, agent]));
  ok(`${agent} on a blocked site: finishes, invents nothing, states the reason`, () => {
    assert.equal(r.status, "done", r.error ?? "");
    assert.ok(r.output.coverage.gaps.some((g: string) => /could not be read|could not be crawled|no brand URL|No page/i.test(g)), JSON.stringify(r.output.coverage.gaps).slice(0, 200));
    assert.equal(r.output.actions.length, 0);
    if (agent === "technical") { assert.equal(r.output.score, null); assert.equal(r.output.issues.length, 0); }
    if (agent === "onpage") assert.equal(r.output.pages.length, 0);
    assert.ok(/could not|not be read|no stored|nothing/i.test(r.markdown));
  });
}
const no = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from crawl_pages where campaign_id = $1`, [real!.id]));
ok("no synthetic row was written for the real brand", () => assert.equal(no?.n, 0));

if (process.env.S4_DUMP) { // optional: write the four documents out to read them (S4_DUMP=<dir>)
  const fs = await import("node:fs");
  for (const a of ["technical", "onpage", "architecture", "international"]) fs.writeFileSync(`${process.env.S4_DUMP}/s4-${a}.md`, (await result(a)).markdown);
  fs.writeFileSync(`${process.env.S4_DUMP}/s4-outputs.json`, JSON.stringify({ technical: te.output, onpage: on.output, architecture: ar.output, international: it.output }));
}
console.log("— quickHealth");
const qh = await quickHealth(tenantId, campaignId);
ok("quickHealth (demo): returns the last audit's score and no live fetch", () => { assert.equal(qh.score, te.output.score); assert.deepEqual(qh.changed, []); assert.ok(/synthetic/.test(qh.note ?? "")); });

console.log(`\n${failed ? `${failed} check(s) FAILED` : "all S4 checks passed"} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
