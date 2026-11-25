/* eslint-disable @typescript-eslint/no-explicit-any -- test assertions read loosely-typed agent output */
// S5 — the REAL-brand collection path (Ahrefs / DataForSEO → backlinks, ai_probes, local_rows) with the network replaced by a stub.
// Nothing leaves the machine: global fetch is replaced before anything runs and throws on any URL it does not know; the keys
// are fake and HOME is a temp dir so the shared key store is never read.
//   HOME=$(mktemp -d) SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_ALGO_FETCH=off SCM_AUTO_PULL=off SCM_SCHEDULER=off \
//   DATAFORSEO_LOGIN=fake DATAFORSEO_PASSWORD=fake AHREFS_API_KEY=fake node --conditions=react-server --import tsx scripts/s5-providers.mts
// What this proves: the agents' request → store → pandas path works end to end for a non-demo brand, a second source is
// shown beside the first, a failing endpoint is reported and not retried, and no demo row is written.
// What it does NOT prove: that the live APIs answer in exactly these shapes — the fixtures follow the providers' published docs.
import assert from "node:assert/strict";
import os from "node:os";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { createTenant } from "@/server/tenants";

assert.ok(process.env.SCM_PROVIDERS !== "off", "run this script WITHOUT SCM_PROVIDERS=off (the network is stubbed instead)");
assert.ok(!os.homedir().startsWith("/Users/") || process.env.HOME?.includes("tmp") || os.homedir().includes("/var/folders/"), "set HOME to a temp dir so the real key store is not read");
assert.equal(process.env.AHREFS_API_KEY, "fake");

const BRAND = "northwind-clinics.test";
const calls: Record<string, number> = {};
const hit = (k: string) => (calls[k] = (calls[k] ?? 0) + 1);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const dfsOk = (result: unknown[]) => json({ status_code: 20000, status_message: "Ok.", cost: 0.002, tasks: [{ status_code: 20000, status_message: "Ok.", cost: 0.002, result }] });
const refs = (target: string) => {
  const n = target === BRAND ? 30 : 55;
  return Array.from({ length: n }, (_, i) => ({ domain: i < 12 ? `citynews${i}.example` : `${target.split(".")[0]}-ref${i}.example`, domain_rating: 20 + ((i * 7) % 60), links_to_target: 1 + (i % 4), dofollow_links: i % 4 ? 1 : 0,
    first_seen: `2026-0${1 + (i % 9)}-1${i % 9}T00:00:00Z`, last_seen: i % 11 === 0 ? "2026-10-01T00:00:00Z" : null })).filter((r) => target !== BRAND || !/citynews[4-9]|citynews1[01]/.test(r.domain));
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const u = new URL(url);
  const body = init?.body ? JSON.parse(String(init.body))[0] : {};
  if (u.hostname === "api.ahrefs.com") {
    const target = u.searchParams.get("target") ?? "";
    if (u.pathname.endsWith("/domain-rating")) return hit("ahrefs domain-rating"), json({ domain_rating: { domain_rating: target === BRAND ? 24 : 51, ahrefs_rank: 1 } });
    if (u.pathname.endsWith("/refdomains")) return hit("ahrefs refdomains"), json({ refdomains: refs(target) });
    if (u.pathname.endsWith("/all-backlinks")) return hit("ahrefs all-backlinks"), json({ backlinks: refs(target).map((r, i) => ({ url_from: `https://www.${r.domain}/story-${i}`, url_to: `https://${target}/${i % 3 ? "treatments/implants" : ""}`, anchor: i % 3 ? "Northwind Clinics" : "dental implants cost", is_dofollow: i % 4 !== 0, domain_rating_source: r.domain_rating })) });
    if (u.pathname.endsWith("/broken-backlinks")) return hit("ahrefs broken-backlinks"), json({ error: "Insufficient plan" }, 403); // a plan that lacks one endpoint
  }
  if (u.hostname === "api.dataforseo.com") {
    if (u.pathname.includes("/backlinks/referring_domains/")) return hit("dfs referring_domains"), dfsOk([{ items: refs(body.target).slice(0, 26).map((r) => ({ domain: r.domain, rank: r.domain_rating * 10, backlinks: r.links_to_target, first_seen: r.first_seen, lost_date: r.last_seen, backlinks_spam_score: 5 })) }]);
    if (u.pathname.includes("/ai_optimization/gemini/")) return hit("dfs gemini (failing)"), json({ status_code: 20000, tasks: [{ status_code: 40501, status_message: "Invalid Field: 'model_name'." }] });
    if (u.pathname.includes("/ai_optimization/")) {
      hit("dfs llm_responses");
      const named = /best|which/i.test(body.user_prompt) && body.tag !== "scm-run-3";
      return dfsOk([{ items: [{ sections: [{ type: "text", text: `${named ? "Northwind Clinics and Clove Dental are often recommended." : "Clove Dental and Sabka Dentist are large chains."} Compare prices before booking.`,
        annotations: [{ title: "x", url: "https://www.practo.com/dentists" }, ...(named ? [{ title: "n", url: `https://${BRAND}/treatments` }] : [{ title: "c", url: "https://clovedental.in/" }])] }] }] }]);
    }
    if (u.pathname.includes("/serp/google/maps/")) return hit("dfs maps"), dfsOk([{ items: [
      { type: "maps_search", rank_absolute: 1, title: "Clove Dental Clinic", domain: "clovedental.in", rating: { value: 4.7, votes_count: 1200 } },
      { type: "maps_search", rank_absolute: 2, title: "Sabka Dentist", domain: "www.sabkadentist.com", rating: { value: 4.5, votes_count: 800 } },
      ...(/mumbai/i.test(body.keyword) ? [{ type: "maps_search", rank_absolute: 4, title: "Northwind Clinics Andheri", domain: BRAND, rating: { value: 4.8, votes_count: 140 } }] : [])] }]);
    if (u.pathname.includes("/serp/google/organic/")) return hit("dfs organic"), dfsOk([{ items: [
      { type: "local_pack", rank_group: 1, title: "Clove Dental Clinic", domain: "clovedental.in", rating: { value: 4.7, votes_count: 1200 } },
      { type: "organic", rank_group: 1, title: "Northwind Clinics", domain: BRAND, url: `https://${BRAND}/` }, { type: "organic", rank_group: 2, title: "Northwind Clinics reviews and complaints", domain: "mouthshut.com", url: "https://mouthshut.com/x" },
      { type: "knowledge_graph", rank_group: 1, title: "Northwind Clinics" }] }]);
  }
  if (u.hostname === BRAND && u.pathname === "/robots.txt") return hit("robots.txt"), new Response("User-agent: *\nAllow: /\n\nUser-agent: PerplexityBot\nDisallow: /\n", { status: 200 });
  throw new Error(`BLOCKED: the test tried to reach ${u.hostname}${u.pathname} — no real network call is allowed`);
}) as typeof fetch;

let failed = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${(e as Error).message.split("\n")[0]}`); }
};
const { agencyId } = await fixture();
const real = await createTenant(agencyId, { name: "Northwind Clinics", domain: BRAND, industry: "Healthcare", isDemo: false });
const cid = (await tx([real.id], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, languages, competitors, objective, brand_terms, seed_keywords, scope, status, is_demo)
   values ($1, 'Northwind', 'Northwind Clinics', 'Dental clinics', 'https://${BRAND}', current_date, current_date + 150, 'India — Mumbai, Pune', 'English',
     '[{"name":"Clove Dental","url":"https://clovedental.in"},{"name":"Sabka Dentist","url":"https://sabkadentist.com"}]'::jsonb, 'Grow organic appointment enquiries', '["Northwind"]'::jsonb,
     '["dental clinic near me","which is the best dental clinic for implants"]'::jsonb, '["onpage","technical","backlinks","ai","local","media"]'::jsonb, 'connected', false) returning id`, [real.id])))!.id;
const out: Record<string, Record<string, any>> = {};
for (const a of ["backlinks", "ai", "local", "eeat"] as const) {
  await runAgent(real.id, cid, a);
  const r = (await tx([real.id], (q) => q.one<{ status: string; error: string | null; output: Record<string, any>; log: { msg: string }[] }>(`select status, error, output, log from agent_runs where campaign_id = $1 and agent = $2`, [cid, a])))!;
  check(`${a}: finished${r.error ? ` — ${r.error}` : ""}`, () => assert.equal(r.status, "done"));
  if (r.status !== "done") console.log(r.log.slice(-5).map((l) => `    | ${l.msg}`).join("\n"));
  out[a] = r.output ?? {};
}
console.log("  stubbed calls:", JSON.stringify(calls));
const src = await tx([real.id], (q) => q.q<{ t: string; source: string; n: number }>(
  `select 'backlinks' t, source, count(*)::int n from backlinks where tenant_id = $1 group by 2 union all select 'ai_probes', source, count(*)::int from ai_probes where tenant_id = $1 group by 2 union all select 'local_rows', source, count(*)::int from local_rows where tenant_id = $1 group by 2`, [real.id]));
console.log("  rows stored:", src.map((s) => `${s.t}/${s.source}=${s.n}`).join(", "));
check("no demo or fixture row for the real brand", () => assert.ok(src.length > 0 && src.every((s) => ["ahrefs", "dataforseo"].includes(s.source))));
{
  const o = out.backlinks;
  check("backlinks: profile from Ahrefs, DataForSEO shown beside it (not averaged)", () => { assert.equal(o.source, "ahrefs"); assert.ok(o.brand.ref_domains > 0 && o.cross_check.dataforseo_ref_domains > 0 && o.cross_check.ahrefs_ref_domains === o.brand.ref_domains); });
  check("backlinks: authority, gap, intersect and targets from the stored rows", () => { assert.equal(o.brand.dr, 24); assert.ok(o.competitors.every((c: any) => c.gap > 0 && c.dr === 51)); assert.ok(o.intersect.length > 0 && o.targets.length > 0 && o.velocity.needed_per_month > 0); });
  check("backlinks: anchors and deep links read for the brand; labelled a third-party estimate", () => { assert.ok(o.brand.anchor_mix.some((m: any) => m.kind === "brand") && o.brand.deep_link_share > 0); assert.match(o.basis, /third-party estimate \(ahrefs\)/); });
  check("backlinks: an endpoint the plan lacks is reported once and the run carries on", () => { assert.equal(calls["ahrefs broken-backlinks"], 1); assert.ok(o.coverage.gaps.some((g: string) => /broken backlinks/.test(g) && /plan/.test(g))); });
}
{
  const o = out.ai, by = Object.fromEntries(o.engines.map((e: any) => [e.engine, e]));
  check("ai: ChatGPT, Claude and Perplexity measured with 3 runs per prompt", () => { for (const e of ["chatgpt", "claude", "perplexity"]) { assert.ok(by[e].runs === by[e].prompts * 3 && by[e].runs > 0, e); assert.ok(by[e].mention_rate > 0 && by[e].mention_rate < 1, `${e} rate ${by[e].mention_rate}`); } });
  check("ai: a failing engine and uncovered engines are 'not measured' (null), not zero", () => { for (const e of ["gemini", "copilot", "google_ai_mode"]) assert.ok(by[e].runs === 0 && by[e].mention_rate === null, e); assert.ok(o.coverage.gaps.some((g: string) => /gemini answers/.test(g))); assert.ok((calls["dfs gemini (failing)"] ?? 0) <= 2, "failing endpoint retried"); });
  check("ai: citations, competitors and third-party sources read from the answers", () => { assert.ok(o.overall.citation_rate > 0); assert.ok(o.competitor_mentions.some((c: any) => c.name === "Clove Dental")); assert.ok(o.trusted_sources.some((s: any) => s.domain === "practo.com")); });
  check("ai: robots.txt read from the brand's site; blocked crawler found", () => { assert.equal(calls["robots.txt"], 1); assert.ok(o.crawlers.some((b: any) => b.bot === "PerplexityBot" && b.allowed === false)); assert.ok(o.actions.some((a: any) => /PerplexityBot/.test(a.title))); });
}
{
  const o = out.local;
  check("local: grid stored and scored (2 cities); brand found in Mumbai only", () => { assert.ok(o.has_data && o.locations.length === 2); const m = o.locations.find((l: any) => l.location === "Mumbai"), p = o.locations.find((l: any) => l.location === "Pune"); assert.ok(m.avg_rank === 4 && m.reviews === 140 && p.avg_rank === null && p.rating === null); });
  check("local: competitors matched by domain (with or without www)", () => assert.ok(o.scorecard.find((s: any) => s.entity === "Sabka Dentist").score > 0));
}
{
  const o = out.eeat;
  check("eeat: brand results page read live; negative result and knowledge panel found; reviews from the local rows", () => { const k = o.brand_serp.keywords[0]; assert.ok(o.brand_serp.measured && k.owns_position_1 && k.negative_results.length === 1 && k.knowledge_panel === true); assert.ok(o.reviews[0].count === 140 && o.reviews[0].vs_competitors.length === 2); });
}
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll S5 provider-path checks passed (network stubbed)");
process.exit(failed ? 1 : 0);
