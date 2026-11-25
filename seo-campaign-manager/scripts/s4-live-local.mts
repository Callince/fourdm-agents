/* eslint-disable @typescript-eslint/no-explicit-any -- test script: agent outputs are untyped JSON */
// S4 live-path test against a LOCAL fixture site (127.0.0.1 — nothing leaves this machine): a non-demo brand goes through
// the real Scrapy crawl, the real Selenium render pass (headless Chrome), the store, the technical agent and quickHealth.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s4-live-local.mts
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { crawlSite, quickHealth } from "@/server/crawl";

const state = { noindexA: false };
const page = (title: string, body: string, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${head}</head><body><nav><a href="/">Home</a><a href="/old">Guide</a></nav><main>${body}</main></body></html>`;
const words = (n: number, w = "widget") => Array.from({ length: n }, (_, i) => `${w}${i % 7}`).join(" ");
const server = http.createServer((req, res) => {
  const u = (req.url ?? "/").split("?")[0];
  const send = (code: number, body: string, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) => { res.writeHead(code, { "content-type": type, ...extra }); res.end(body); };
  if (u === "/robots.txt") return send(200, `User-agent: *\nDisallow: /private/\n\nSitemap: http://127.0.0.1:${port}/sitemap.xml\n`, "text/plain");
  if (u === "/sitemap.xml") return send(200, `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${["/", "/a", "/js", "/b"].map((p) => `<url><loc>http://127.0.0.1:${port}${p}</loc></url>`).join("")}</urlset>`, "application/xml");
  if (u === "/") return send(200, page("Acme Widgets", `<h1>Acme widgets</h1><p>${words(120)}</p><a href="/a">Widget guide</a><a href="/js">Catalogue</a><a href="/missing">Old offer</a><a href="/private/x">Account</a><img src="/hero.jpg">`, '<meta name="description" content="Acme makes widgets for workshops.">'));
  if (u === "/a") return send(200, page("Widget guide | Acme", `<h1>Widget guide</h1><p>${words(260, "guide")}</p><a href="/">Acme</a>`, state.noindexA ? '<meta name="robots" content="noindex">' : ""));
  if (u === "/old") return send(301, "", "text/html", { location: "/mid" });
  if (u === "/mid") return send(302, "", "text/html", { location: "/a" });
  if (u === "/js") return send(200, page("Catalogue | Acme", `<div id="app">Loading…</div><script>document.getElementById("app").innerHTML = "<h1>Catalogue</h1><p>${words(300, "item")}</p><a href='/b'>B</a><a href='/c'>C</a><a href='/d'>D</a>";</script>`));
  if (["/b", "/c", "/d"].includes(u)) return send(200, page(`Widget ${u.slice(1).toUpperCase()} | Acme`, `<h1>Widget ${u.slice(1)}</h1><p>${words(80)}</p>`));
  if (u === "/private/x") return send(200, page("Account", "<h1>Account</h1>"));
  return send(404, page("Not found", "<h1>Not found</h1>"));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;

const { tenantId } = await fixture();
const c = await tx([tenantId], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, site_scope, priority_pages, geography, languages, competitors, objective, targets, business_value, platform, seed_keywords, brand_terms, negative_terms, scope, depth, status, is_demo)
   values ($1,'Local fixture site','Acme','Widgets',$2,'domain',$3::jsonb,'India','English','[]','Grow organic clicks','{}','{}','{}','[]','["acme"]','[]','["technical","onpage"]','standard','connected',false) returning id`, [tenantId, base, JSON.stringify([`${base}/a`])]));
const campaignId = c!.id;
let failed = 0;
const ok = (name: string, fn: () => void) => { try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${(e as Error).message.split("\n")[0]}`); } };

try {
  console.log(`— crawlSite on ${base} (Scrapy + Selenium)`);
  const log: string[] = [];
  const r = await crawlSite(tenantId, campaignId, { onLog: (l) => log.push(l) });
  console.log(log.map((l) => `     ${l}`).join("\n"));
  const rows = await tx([tenantId], (q) => q.q<Record<string, any>>(`select url, status, depth, indexable, redirect_to, render_diff, facts, is_own, word_count, template from crawl_pages where campaign_id = $1`, [campaignId]));
  const at = (p: string) => rows.find((x) => new URL(x.url).pathname === p);
  ok(`crawl stored: ${r.pages} pages read, ${r.rendered} template(s) rendered, source ${r.source}`, () => { assert.equal(r.source, "crawl"); assert.ok(r.pages >= 4); });
  ok("status codes and redirect hops recorded (/old 301 → /mid 302 → /a, /missing 404)", () => { assert.equal(at("/old")?.status, 301); assert.ok(at("/old")?.redirect_to.endsWith("/mid")); assert.equal(at("/mid")?.status, 302); assert.equal(at("/missing")?.status, 404); });
  ok("robots.txt obeyed: /private/x was not fetched and is recorded as blocked", () => { assert.equal(at("/private/x")?.status, null); assert.equal(at("/private/x")?.facts?.robots_blocked, true); });
  ok("sitemap-only page found and marked orphan (/b is linked only by JavaScript)", () => { assert.equal(at("/b")?.status, 200); assert.equal(at("/b")?.facts?.orphan, true); assert.equal(at("/c"), undefined); });
  ok("Selenium render pass ran and found the JavaScript-only copy and links on /js", () => { const d = at("/js")?.render_diff; assert.ok(d, r.gaps.join(" | ") || "no render_diff"); assert.ok(d.words_rendered > d.words_raw + 250, JSON.stringify(d)); assert.ok(d.links_only_rendered.length >= 3); });
  ok("browser lab timings captured for a rendered page", () => assert.ok(rows.some((x) => x.facts?.lab && typeof x.facts.lab.ttfb === "number")));

  console.log("— technical agent on the real (non-demo) crawl");
  assert.ok(await runAgent(tenantId, campaignId, "technical"));
  const te = await tx([tenantId], (q) => q.one<Record<string, any>>(`select status, error, output, markdown from agent_runs where campaign_id = $1 and agent = 'technical'`, [campaignId]));
  const o = te!.output;
  ok(`technical finished (score ${o?.score}, ${o?.issues?.length} issues)`, () => { assert.equal(te!.status, "done", te!.error ?? ""); assert.ok(o.score > 0 && o.score < 100); });
  const checks = (o.issues as Record<string, any>[]).map((i) => i.check).join(" | ");
  ok("register: JS-only content, redirect chain, broken link, robots-blocked page, orphan", () => { for (const s of ["Main content is in the raw HTML", "Redirects go straight", "missing pages (4xx)", "robots.txt does not block", "reachable through internal links"]) assert.ok(checks.includes(s), s); });
  ok("PageSpeed unavailable → says so, and labels the browser timings as lab readings (not field data)", () => { assert.ok(o.coverage.gaps.some((g: string) => /PageSpeed/.test(g) && /lab readings/.test(g))); assert.ok(/headless Chrome/.test(o.cwv.source)); assert.equal(o.cwv.field, null); assert.ok(o.cwv.lab.every((x: Record<string, any>) => x.inp == null)); });
  ok("no demo data in a real brand's rows", () => assert.ok(rows.every((x) => x.facts?.source !== "demo" && x.url.startsWith(base))));

  console.log("— quickHealth");
  const q1 = await quickHealth(tenantId, campaignId);
  ok(`first re-check: nothing changed (${q1.pages_checked} pages checked)`, () => { assert.deepEqual(q1.changed, []); assert.equal(q1.score, o.score); });
  state.noindexA = true;
  const q2 = await quickHealth(tenantId, campaignId);
  ok("priority page gains noindex → reported as critical, score reduced", () => { const ch = q2.changed.find((x) => x.kind === "noindex"); assert.ok(ch && ch.url.endsWith("/a") && ch.severity === "critical", JSON.stringify(q2.changed)); assert.ok((q2.score ?? 100) < o.score); });
  const q3 = await quickHealth(tenantId, campaignId);
  ok("the same change is reported once, not on every tick", () => assert.deepEqual(q3.changed, []));
} finally {
  server.close();
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all S4 live-path checks passed"}`);
process.exit(failed ? 1 : 0);
