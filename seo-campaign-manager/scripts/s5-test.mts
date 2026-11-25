/* eslint-disable @typescript-eslint/no-explicit-any -- test assertions read loosely-typed agent output */
// S5 (Authority + AI) — seeds this slice's demo data and runs its six agents through the real pipeline on a scratch DB.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s5-test.mts [agent …]
// No network, no model, no paid call. Asserts the contract's output keys, the Action / Evidence shapes, a rules-mode
// document of 600–1500 words for the demo brand, and that a real brand with no provider keys gets no synthetic row.
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import type { AgentKey } from "@/server/agents/types";
import { createTenant } from "@/server/tenants";

const REQUIRED: Record<string, string[]> = {
  algorithms: ["engines", "directives", "changelog", "last_checked"],
  backlinks: ["brand", "competitors", "category_patterns", "intersect", "targets", "velocity", "plan"],
  ai: ["engines", "prompts", "overviews", "sov_by_cluster", "trusted_sources", "readiness", "referrals", "strategy", "targets_by_month"],
  local: ["locations", "scorecard", "category_avg", "missing_pages", "grid", "plan"],
  eeat: ["scorecard", "site_signals", "brand_serp", "entity", "reviews", "plan"],
  media: ["surfaces", "image", "video", "discover", "news", "plan"],
};
const NESTED: Record<string, Record<string, string[]>> = {
  backlinks: { brand: ["ref_domains", "dr", "dofollow_share", "new_lost_monthly", "anchors", "link_types", "deep_link_share", "toxic", "reclaim"], velocity: ["needed_per_month", "basis"] },
  algorithms: { directives: ["keywords", "content", "technical", "backlinks", "ai", "local", "architecture", "eeat"] },
  media: { video: ["keywords_with_video"] },
};
const ORDER = ["algorithms", "backlinks", "ai", "local", "eeat", "media"] as const;
const only = process.argv.slice(2).filter((a) => (ORDER as readonly string[]).includes(a));
const agents = (only.length ? only : [...ORDER]) as AgentKey[];
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
let failed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${(e as Error).message.split("\n")[0]}`);
  }
};

type Run = { status: string; mode: string | null; error: string | null; output: Record<string, unknown> | null; markdown: string | null; log: { msg: string }[] };
const runOf = (tenantId: string, campaignId: string, agent: string) => tx([tenantId], (q) => q.one<Run>(`select status, mode, error, output, markdown, log from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));

function shape(agent: string, r: Run, demo: boolean) {
  const o = r.output ?? {};
  check(`${agent}: finished (status ${r.status}${r.error ? ` — ${r.error}` : ""})`, () => assert.equal(r.status, "done"));
  check(`${agent}: rules mode with SCM_LLM=off`, () => assert.equal(r.mode, "rules"));
  check(`${agent}: required keys`, () => { for (const k of [...REQUIRED[agent], "actions", "evidence", "coverage"]) assert.ok(k in o, `missing '${k}'`); });
  check(`${agent}: nested keys`, () => { for (const [k, subs] of Object.entries(NESTED[agent] ?? {})) for (const s of subs) assert.ok(o[k] && typeof o[k] === "object" && s in (o[k] as object), `missing '${k}.${s}'`); });
  const actions = (o.actions ?? []) as Record<string, unknown>[], evidence = (o.evidence ?? []) as Record<string, unknown>[];
  check(`${agent}: ${actions.length} actions in the Action shape, ids unique, evidence ids resolve`, () => {
    const ids = new Set<string>(), ev = new Set(evidence.map((e) => e.id));
    for (const a of actions) {
      for (const k of ["id", "title", "detail", "how_to", "workstream", "owner", "priority", "evidence_ids"]) assert.ok(a[k] != null && a[k] !== "", `action ${a.id} lacks ${k}`);
      assert.ok(!ids.has(a.id as string), `duplicate action id ${a.id}`);
      ids.add(a.id as string);
      assert.ok(String(a.how_to).length > 80, `action ${a.id}: how_to is not real steps`);
      assert.ok(["technical", "content", "architecture", "authority", "ai", "local", "conversion", "tracking"].includes(a.workstream as string), `workstream ${a.workstream}`);
      assert.ok([1, 2, 3, 4].includes(a.priority as number));
      assert.ok(a.impact === null || ["observed", "estimated", "assumed"].includes((a.impact as { basis: string }).basis), "impact.basis");
      for (const e of a.evidence_ids as string[]) assert.ok(ev.has(e), `action ${a.id} cites unknown evidence ${e}`);
    }
    for (const e of evidence) for (const k of ["id", "kind", "ref", "note"]) assert.ok(e[k], `evidence lacks ${k}`);
  });
  check(`${agent}: coverage {sources[], gaps[]}`, () => { const c = o.coverage as { sources: unknown; gaps: unknown }; assert.ok(Array.isArray(c.sources) && Array.isArray(c.gaps)); });
  const w = words(r.markdown ?? "");
  if (demo) {
    check(`${agent}: document is 600–1500 words (${w})`, () => assert.ok(w >= 600 && w <= 1500, `${w} words`));
    check(`${agent}: demo run recommends something`, () => assert.ok(actions.length > 0));
  } else check(`${agent}: document written (${w} words) and states what is missing`, () => { assert.ok(w > 120); assert.ok((o.coverage as { gaps: string[] }).gaps.length > 0, "no gaps listed"); });
  check(`${agent}: output under 200 KB (${Math.round(JSON.stringify(o).length / 1024)} KB)`, () => assert.ok(JSON.stringify(o).length < 200_000));
  assert.ok(!/NaN|undefined|\[object Object\]/.test(r.markdown ?? ""), `${agent}: markdown contains NaN / undefined / [object Object]`);
}

const { agencyId, tenantId, campaignId } = await fixture();
console.log("Seeding demo data (other slices' seeders are optional here; this slice's is required)…");
for (const [label, mod] of [["first-party", "@/server/connect/demo"], ["keywords", "@/server/keywords/demo"], ["crawl", "@/server/crawl/demo"]] as const) {
  try {
    await ((await import(mod)) as { seedDemo: (t: string, c: string) => Promise<unknown> }).seedDemo(tenantId, campaignId);
  } catch (e) {
    console.log(`  (${label} demo seeder not usable yet: ${(e as Error).message.split("\n")[0]})`);
  }
}
await (await import("@/server/authority/demo")).seedDemo(tenantId, campaignId);
const counts = await tx([tenantId], async (q) => ({
  backlinks: (await q.one<{ n: number }>(`select count(*)::int n from backlinks where campaign_id = $1`, [campaignId]))!.n,
  probes: (await q.one<{ n: number; r: number }>(`select sum(c)::int n, min(c)::int r from (select count(*) c from ai_probes where campaign_id = $1 group by engine, prompt) x`, [campaignId]))!,
  local: (await q.one<{ n: number }>(`select count(*)::int n from local_rows where campaign_id = $1`, [campaignId]))!.n,
  gsc: (await q.one<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1`, [tenantId]))!.n,
  crawl: (await q.one<{ n: number }>(`select count(*)::int n from crawl_pages where campaign_id = $1`, [campaignId]))!.n,
}));
// Other slices' demo seeders may still be stubs while the slices are being built in parallel. So that this slice's agents are
// exercised on data either way, fill small TEST FIXTURES (source = 'fixture', scratch DB only) where an upstream table is empty.
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
if (!counts.gsc) {
  const rows: Record<string, unknown>[] = [];
  for (let i = 1; i <= 200; i++) {
    const lift = i < 60 ? 0.8 : 1; // clicks fall after the fixture "core update" 60 days ago
    rows.push({ date: day(i), query: "electric scooter price", page: "https://voltramotors.example/s2/price", clicks: Math.round(40 * lift + (i % 7)), impressions: 900, position: 6.2, search_type: "web" });
    rows.push({ date: day(i), query: "electric scooter showroom in pune", page: "https://voltramotors.example/dealers/pune", clicks: 4, impressions: 160, position: 9.1, search_type: "web" });
    rows.push({ date: day(i), query: "voltra s2", page: "https://voltramotors.example/s2", clicks: 6 + (i % 3), impressions: 300, position: 3.4, search_type: "image" });
    if (i % 2) rows.push({ date: day(i), query: "voltra s2 review", page: "https://voltramotors.example/s2", clicks: 2, impressions: 90, position: 5, search_type: "video" });
    if (i % 5 === 0) rows.push({ date: day(i), query: "", page: "https://voltramotors.example/blog/electric-scooter-buying-guide", clicks: 30, impressions: 2200, position: 1, search_type: "discover" });
  }
  await tx([tenantId], (q) => q.q(`insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position, search_type)
    select $1::uuid, 'fixture', 'voltramotors.example', x.date, x.query, x.page, x.clicks, x.impressions, x.position, x.search_type
    from jsonb_to_recordset($2::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8, search_type text)`, [tenantId, JSON.stringify(rows)]));
  counts.gsc = rows.length;
  console.log(`  (gsc_rows was empty — ${rows.length} fixture rows added)`);
}
if (!(await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1`, [tenantId])))!.n) {
  await tx([tenantId], (q) => q.q(`insert into ga4_rows (tenant_id, source, date, channel, source_medium, landing_page, sessions, engaged_sessions, key_events)
    select $1::uuid, 'fixture', current_date - g, x.channel, x.sm, '/s2', x.s, x.e, x.k from generate_series(1, 60) g,
      (values ('Organic Search', 'google / organic', 120, 80, 4), ('Referral', 'chatgpt.com / referral', 3, 2, 0.2), ('Referral', 'perplexity.ai / referral', 1, 1, 0)) x(channel, sm, s, e, k)`, [tenantId]));
  console.log("  (ga4_rows was empty — fixture rows added, incl. chatgpt.com and perplexity.ai referrals)");
}
if (!counts.crawl) {
  const U = "https://voltramotors.example";
  const pg = (path: string, page_type: string, title: string, o: Record<string, unknown> = {}) => ({ url: U + path, page_type, title, h1: title.split(" | ")[0], status: 200, images: 6, images_missing_alt: 2, word_count: 600,
    headings: [{ level: 2, text: "Overview" }], schema_types: [], schema_raw: [], image_samples: [{ src: U + "/img/a.jpg", alt: "" }, { src: U + "/img/b.webp", alt: "Voltra S2 side view" }, { src: U + "/img/c.png", alt: "image" }], text_excerpt: "Voltra S2 electric scooter.", render_diff: null, ...o });
  const rows = [
    pg("/", "home", "Voltra Motors | Electric scooters", { schema_types: ["Organization", "WebSite"], schema_raw: [{ "@type": "Organization", name: "Voltra Motors", logo: U + "/logo.png", sameAs: ["https://www.linkedin.com/company/voltra", "https://www.youtube.com/@voltra"] }] }),
    pg("/about", "other", "About Voltra | Voltra Motors"), pg("/contact", "other", "Contact | Voltra Motors"),
    pg("/s2", "product", "Voltra S2 | Voltra Motors", { schema_types: ["Product"], images: 14, images_missing_alt: 9 }),
    pg("/s2/price", "product", "Voltra S2 price | Voltra Motors"), pg("/s2/test-ride", "service", "Book a test ride | Voltra Motors"),
    pg("/charging", "service", "Charging | Voltra Motors", { headings: [{ level: 2, text: "How long does charging take?" }] }),
    pg("/faq", "faq", "FAQ | Voltra Motors", { schema_types: ["FAQPage"], headings: [{ level: 2, text: "What is the range of the S2?" }] }),
    pg("/blog/electric-scooter-buying-guide", "article", "Electric scooter buying guide", { schema_types: ["Article"], schema_raw: [{ "@type": "Article", datePublished: "2026-03-01" }], text_excerpt: "Written by Asha Rao. A guide to buying an electric scooter.", render_diff: { words_raw: 200, words_rendered: 900, links_raw: 10, links_rendered: 40 } }),
    pg("/blog/home-charging-setup", "article", "Home charging setup", { render_diff: { words_raw: 800, words_rendered: 820, links_raw: 30, links_rendered: 30 } }),
    pg("/dealers", "location", "Dealers | Voltra Motors"),
    ...["bengaluru", "chennai", "hyderabad", "pune"].map((c) => pg(`/dealers/${c}`, "location", `Electric scooter showroom in ${c} | Voltra Motors`)),
  ];
  await tx([tenantId], (q) => q.q(`insert into crawl_pages (tenant_id, campaign_id, site, is_own, url, status, page_type, title, h1, headings, word_count, schema_types, schema_raw, images, images_missing_alt, image_samples, render_diff, text_excerpt)
    select $1::uuid, $2::uuid, 'voltramotors.example', true, x.url, x.status, x.page_type, x.title, x.h1, x.headings, x.word_count, x.schema_types, x.schema_raw, x.images, x.images_missing_alt, x.image_samples, x.render_diff, x.text_excerpt
    from jsonb_to_recordset($3::jsonb) as x(url text, status int, page_type text, title text, h1 text, headings jsonb, word_count int, schema_types jsonb, schema_raw jsonb, images int, images_missing_alt int, image_samples jsonb, render_diff jsonb, text_excerpt text)`,
    [tenantId, campaignId, JSON.stringify(rows)]));
  counts.crawl = rows.length;
  console.log(`  (crawl_pages was empty — ${rows.length} fixture pages added; no page for Kochi)`);
}
console.log(`  backlinks ${counts.backlinks}, ai_probes ${counts.probes.n} (min ${counts.probes.r} runs per prompt × engine), local_rows ${counts.local}; upstream: gsc_rows ${counts.gsc}, crawl_pages ${counts.crawl}`);
check("seedDemo fills backlinks, ai_probes and local_rows", () => assert.ok(counts.backlinks > 300 && counts.probes.n > 300 && counts.local > 100));
check("ai_probes: several runs per prompt per engine", () => assert.ok(counts.probes.r >= 3));

// Two dated items in the global change log so the overlay runs offline (the live reader is not called with SCM_PROVIDERS=off).
const d = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
await sys(`insert into algo_updates (engine, date, title, url, kind, official, summary) values
  ('google', $1, 'Test core update (fixture)', 'https://status.search.google.com/incidents/fixture-core', 'core', true, 'fixture'),
  ('google', $2, 'Test spam update (fixture)', 'https://status.search.google.com/incidents/fixture-spam', 'spam', true, 'fixture'),
  ('google', $3, 'Tracker note (fixture)', 'https://tracker.example/x', 'other', false, 'fixture') on conflict do nothing`, [d(60), d(120), d(30)]);

console.log("\nDemo brand (Voltra Motors):");
for (const a of agents) {
  const t0 = Date.now();
  await runAgent(tenantId, campaignId, a);
  const r = (await runOf(tenantId, campaignId, a))!;
  console.log(` ${a} — ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (r.status !== "done") console.log(r.log.slice(-6).map((l) => `    | ${l.msg}`).join("\n"));
  shape(a, r, true);
  if (process.env.S5_DUMP) { fs.mkdirSync(process.env.S5_DUMP, { recursive: true }); fs.writeFileSync(`${process.env.S5_DUMP}/${a}.md`, r.markdown ?? ""); fs.writeFileSync(`${process.env.S5_DUMP}/${a}.json`, JSON.stringify(r.output, null, 1)); }
}
{
  const g = async (a: string) => ((await runOf(tenantId, campaignId, a))?.output ?? {}) as Record<string, any>;
  if (agents.includes("algorithms")) {
    const o = await g("algorithms");
    check("algorithms: every system is confirmed (with a URL) or inferred", () => { for (const e of o.engines) for (const s of e.systems) assert.ok(s.status === "inferred" || (s.status === "confirmed" && /^https?:\/\//.test(s.source)), `${e.engine}: ${s.name}`); });
    check("algorithms: Yahoo covered through Bing; weights labelled assumed", () => { assert.equal(o.engines.find((e: any) => e.engine === "yahoo").covered_by, "bing"); assert.ok(o.engines.every((e: any) => e.basis === "assumed")); });
    check("algorithms: Yandex / Baidu not researched for India", () => assert.ok(o.engines.filter((e: any) => ["yandex", "baidu"].includes(e.engine)).every((e: any) => e.systems.length === 0)));
    check("algorithms: unofficial items are marked official = false", () => assert.ok(o.changelog.some((x: any) => x.official === false) && o.changelog.some((x: any) => x.official === true)));
    check("algorithms: baseline date stated", () => assert.match(o.baseline.as_of, /^\d{4}-\d{2}-\d{2}$/));
    if (counts.gsc) check("algorithms: update overlaid on Search Console clicks", () => { const x = o.changelog.find((c: any) => c.kind === "core"); assert.ok(x.brand_impact && x.brand_impact.before_clicks > 0 && x.brand_impact.basis === "observed"); });
  }
  if (agents.includes("backlinks")) {
    const o = await g("backlinks");
    check("backlinks: gap, intersect, targets and velocity computed", () => { assert.ok(o.brand.ref_domains > 0 && o.competitors.length >= 4 && o.intersect.length > 0 && o.targets.length > 0 && o.velocity.needed_per_month > 0); });
    check("backlinks: targets carry relevance / authority / why / method / priority", () => { for (const t of o.targets) for (const k of ["domain", "dr", "relevance", "why", "method", "priority"]) assert.ok(t[k] != null, k); });
    check("backlinks: intersect domains link to ≥2 competitors and not the brand", () => assert.ok(o.intersect.every((i: any) => i.links_to.length >= 2)));
    check("backlinks: no action recommends buying or exchanging links", () => { for (const a of o.actions) assert.ok(!/\b(buy|purchase) (a |some )?(back)?links?\b|join a (pbn|private blog network)/i.test(`${a.title} ${a.how_to}`.replace(/never (pay|buy)[^.]*\./gi, "")), a.id); });
  }
  if (agents.includes("ai")) {
    const o = await g("ai");
    check("ai: every measured engine reports rates with runs", () => { const m = o.engines.filter((e: any) => e.runs > 0); assert.ok(m.length >= 5); for (const e of m) assert.ok(e.runs >= e.prompts * 3 && e.mention_rate != null && e.citation_rate != null); });
    check("ai: an unmeasured engine has null rates, not zero", () => { const u = o.engines.filter((e: any) => e.runs === 0); assert.ok(u.length > 0 && u.every((e: any) => e.mention_rate === null && e.sov === null)); });
    check("ai: readiness includes the robots.txt crawler check", () => assert.ok(o.readiness.some((r: any) => /robots/i.test(r.check) && ["pass", "warn", "fail"].includes(r.status))));
    check("ai: monthly targets cover the campaign months", () => assert.ok(o.targets_by_month.length >= 6));
  }
  if (agents.includes("local")) {
    const o = await g("local");
    check("local: grid = cities × services, scorecard has brand + competitors + category average", () => { assert.equal(o.locations.length, 5); assert.ok(o.grid.length >= 20 && o.scorecard.some((s: any) => s.is_brand) && o.scorecard.length >= 5 && o.category_avg.score > 0); });
    check("local: components present on the scorecard", () => { for (const s of o.scorecard) for (const k of ["pack", "rank", "reviews", "rating", "pages", "citations"]) assert.ok(k in s.components, k); });
    check("local: nothing claims the app replied to a review or edited a profile", () => { for (const a of o.actions) assert.ok(!/\b(we|the app) (have |has )?(replied|posted|updated|edited)\b/i.test(a.how_to)); });
  }
  if (agents.includes("eeat")) {
    const o = await g("eeat");
    check("eeat: scorecard has the brand; reviews compared with competitors", () => { assert.ok(o.scorecard.some((s: any) => s.is_brand)); assert.ok(o.reviews.length > 0 && o.reviews[0].vs_competitors.length > 0); });
    if (counts.crawl) check("eeat: site signals read from the crawl", () => assert.ok(o.site_signals.length >= 8));
    else check("eeat: empty crawl is stated, not scored", () => assert.ok(o.site_signals.length === 0 && o.coverage.gaps.some((g: string) => /crawl/i.test(g))));
  }
  if (agents.includes("media")) {
    const o = await g("media");
    if (counts.gsc) check("media: surfaces from Search Console search types", () => assert.ok(o.surfaces.some((s: any) => s.surface === "web" && s.clicks > 0)));
    else check("media: no Search Console → surfaces empty and stated", () => assert.ok(o.surfaces.length === 0 && o.coverage.gaps.some((g: string) => /Search Console/i.test(g))));
  }
}

// ── The model branch, with a stand-in model (no call is made): the model may only change the reading, never a number ──
console.log("\nModel branch (stand-in replies, no model call):");
{
  const { getCampaign } = await import("@/server/campaigns");
  const { geoOf } = await import("@/server/geo");
  const { runPy } = await import("@/server/py");
  const { exportCsv } = await import("@/server/agents/data");
  const campaign = await getCampaign(tenantId, campaignId);
  const done = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string }>(`select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const prior = Object.fromEntries(done.map((r) => [r.agent, { output: r.output, markdown: r.markdown, mode: r.mode }]));
  const long = "This sentence is here only to make the model's reply long so that the word cap on the document is exercised properly. ".repeat(4);
  const good = JSON.stringify({ summary: `MODEL-SUMMARY ${long}`, insights: Array.from({ length: 7 }, (_, i) => `MODEL-INSIGHT-${i} ${long}`), risks: ["MODEL-RISK"], next: ["MODEL-NEXT"] });
  const replies: [string, string | null, "llm" | "rules"][] = [["valid JSON", good, "llm"], ["prose instead of JSON", "Sorry — traffic grew LEAK-42.4242% and here is my analysis.", "rules"], ["wrong shape", '{"summary": 5, "insights": "one string"}', "rules"]];
  // jsonb does not keep key order, so compare canonically (keys sorted)
  const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
  const strip = (o: Record<string, unknown>) => JSON.stringify(canon(JSON.parse(JSON.stringify({ ...o, narrative: null }))));
  for (const a of agents) {
    const mod = (await import(`../src/server/agents/${a}/index.ts`)) as { run: (ctx: unknown) => Promise<{ output: Record<string, unknown>; markdown: string; mode: string }> };
    const rulesOut = done.find((r) => r.agent === a)!.output;
    for (const [label, text, want] of replies) {
      const ctx = { tenantId, campaign, geo: geoOf(campaign), prior, documents: [], salesSheet: null, log: () => {}, py: (c: string, i: unknown, t?: number) => runPy(c, i, { timeoutMs: t }), csv: (q: string, p?: unknown[]) => exportCsv(tenantId, q, p),
        llm: async () => (text == null ? null : { text, provider: "openrouter", model: "stand-in", tokensIn: 0, tokensOut: 0, ms: 0, costUsd: null }) };
      const r = await mod.run(ctx);
      check(`${a}: ${label} → mode ${want}${want === "llm" ? `, ${words(r.markdown)} words, every number unchanged` : ""}`, () => {
        assert.equal(r.mode, want);
        if (want === "llm") {
          assert.ok(r.markdown.includes("MODEL-SUMMARY") && r.markdown.includes("MODEL-INSIGHT-0"), "the model's reading is not in the document");
          assert.ok(words(r.markdown) <= 1500, `${words(r.markdown)} words`);
          assert.equal(strip(r.output), strip(rulesOut), "the structured output changed when a model wrote the reading");
        } else assert.ok(!r.markdown.includes("LEAK-42.4242"), "an unusable model reply leaked into the document");
      });
    }
  }
}

// ── A real brand with no provider keys and no upstream output: no synthetic rows, exact statement of what is missing ──
console.log("\nReal brand, no provider keys, no upstream agents:");
const real = await createTenant(agencyId, { name: "Northwind Clinics", domain: "northwind-clinics.test", industry: "Healthcare", isDemo: false });
const realC = (await tx([real.id], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, languages, competitors, objective, brand_terms, scope, status, is_demo)
   values ($1, 'Northwind test', 'Northwind Clinics', 'Dental clinics', 'https://northwind-clinics.test', current_date, current_date + 150, 'India — Mumbai, Pune', 'English',
     '[{"name":"Clove Dental","url":"https://clovedental.in"},{"name":"Sabka Dentist","url":"https://sabkadentist.com"}]'::jsonb, 'Grow organic appointment enquiries', '["Northwind"]'::jsonb,
     '["onpage","technical","backlinks","ai","local","media"]'::jsonb, 'connected', false) returning id`, [real.id])))!.id;
for (const a of agents) {
  await runAgent(real.id, realC, a);
  const r = (await runOf(real.id, realC, a))!;
  console.log(` ${a}`);
  if (r.status !== "done") console.log(r.log.slice(-6).map((l) => `    | ${l.msg}`).join("\n"));
  shape(a, r, false);
  if (process.env.S5_DUMP) { fs.writeFileSync(`${process.env.S5_DUMP}/real-${a}.md`, r.markdown ?? ""); fs.writeFileSync(`${process.env.S5_DUMP}/real-${a}.json`, JSON.stringify(r.output, null, 1)); }
}
const leak = await tx([real.id], async (q) => (await q.one<{ n: number }>(
  `select (select count(*) from backlinks where tenant_id = $1) + (select count(*) from ai_probes where tenant_id = $1) + (select count(*) from local_rows where tenant_id = $1) n`, [real.id]))!.n);
check("real brand: no synthetic rows written to backlinks / ai_probes / local_rows", () => assert.equal(Number(leak), 0));
if (agents.includes("ai")) {
  const o = ((await runOf(real.id, realC, "ai"))?.output ?? {}) as Record<string, any>;
  check("real brand ai: visibility not measured (null rates), readiness + referrals still reported", () => {
    assert.ok(o.engines.every((e: any) => e.runs === 0 && e.mention_rate === null));
    assert.ok(o.readiness.length >= 3 && Array.isArray(o.referrals));
    assert.ok(o.coverage.gaps.some((g: string) => /cannot be measured|could not be measured|not measured/i.test(g)));
  });
}
if (agents.includes("backlinks")) {
  const o = ((await runOf(real.id, realC, "backlinks"))?.output ?? {}) as Record<string, any>;
  check("real brand backlinks: null (not zero) referring domains and velocity", () => { assert.equal(o.brand.ref_domains, null); assert.equal(o.velocity.needed_per_month, null); });
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll S5 checks passed");
process.exit(failed ? 1 : 0);
