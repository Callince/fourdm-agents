// The brand crawl reads the site with the static crawler and headless Chrome side by side, merges the reads, and hands
// back what it read before the step's time limit. Everything runs against a small site served by this script — no internet,
// no Apify (no token), and Chrome is switched off for the end-to-end part (PCM_NO_SELENIUM) so no browser is downloaded.
//   bash scripts/fixer-test.sh scripts/brand-crawl-parallel-test.mts
import { spawnSync } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { PY_DIR, pythonBin, runPy } from "@/server/py";

let fail = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "  ok " : "  FAIL"} ${what}`); if (!ok) fail++; };

const r = spawnSync(pythonBin(), [path.join(PY_DIR, "tests", "test_crawl_parallel.py")], { cwd: PY_DIR, encoding: "utf8", timeout: 120_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
process.stdout.write(r.stdout);
if (r.status !== 0) process.stdout.write(r.stderr.split("\n").slice(-15).join("\n"));
check(r.status === 0, "python test_crawl_parallel.py");
// the existing brand / category crawl tests (demo fixture, parsing, fact pack) still pass
const s1 = spawnSync(pythonBin(), ["-m", "unittest", "tests.test_s1"], { cwd: PY_DIR, encoding: "utf8", timeout: 300_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PCM_NO_SELENIUM: "1" } });
if (s1.status !== 0) process.stdout.write(s1.stderr.split("\n").slice(-25).join("\n"));
check(s1.status === 0, `python tests.test_s1 (${(s1.stderr.match(/Ran \d+ tests?/) ?? ["no result"])[0]})`);

// A small brand site: three pages with real copy, then many pages that answer only after 8s (a slow site).
const copy = (t: string) => `<p>${`${t} electric scooters with a 120 km range, fast charging and a three-year warranty for city riders. `.repeat(12)}</p>`;
const server = http.createServer((req, res) => {
  const u = req.url ?? "/";
  if (u === "/robots.txt") return res.end("User-agent: *\nAllow: /\n");
  const send = (body: string) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(`<!doctype html><html><head><title>Volt ${u}</title><meta name="description" content="Volt scooters"></head><body><main><h1>Volt ${u}</h1>${body}</main></body></html>`); };
  if (u === "/") return send(`${copy("Home")}<a href="/about">About us</a><a href="/pricing">Pricing</a>${Array.from({ length: 30 }, (_, i) => `<a href="/slow/${i}">Model ${i}</a>`).join("")}`);
  if (u === "/about" || u === "/pricing") return send(copy(u.slice(1)));
  if (u.startsWith("/slow/")) return void setTimeout(() => { if (!res.destroyed) send(copy("Model")); }, 8000);
  res.writeHead(404).end();
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
process.env.PCM_NO_SELENIUM = "1";

type Pack = { pages_crawled: number; method: string; coverage: { gaps: string[]; notes: string[] } };
// 1. Normal read: the pages with copy are read, and Chrome being unavailable is a note, not a failure.
let pack = await runPy<Pack>("brand_crawl", { brand: "Volt", brand_url: site, budget_s: 12, max_pages: 6 }, { timeoutMs: 120_000 })
  .catch((e) => { console.log("  brand_crawl:", (e as Error).message); return null; });
check((pack?.pages_crawled ?? 0) >= 3 && /scrapy/.test(pack?.method ?? ""), `the site was read (${pack?.pages_crawled ?? 0} pages via ${pack?.method ?? "-"})`);
check(!!pack?.coverage.notes.some((n) => /headless Chrome read nothing \(Selenium is switched off/.test(n)), "headless Chrome ran alongside and its outcome is reported");
check(!(pack?.coverage.gaps ?? []).some((g) => /browser render failed/.test(g)), "no false 'browser failed' gap when the static crawl read the copy");

// 2. A step limit far shorter than the crawl budget: the crawl stops in time and returns the pages it already has.
const t0 = Date.now();
pack = await runPy<Pack>("brand_crawl", { brand: "Volt", brand_url: site, budget_s: 300, max_pages: 40 }, { timeoutMs: 80_000 })
  .catch((e) => { console.log("  brand_crawl:", (e as Error).message); return null; });
const took = (Date.now() - t0) / 1000;
check(!!pack && took < 70, `brand_crawl handed back before its limit (${took.toFixed(0)}s of 80s)`);
check((pack?.pages_crawled ?? 0) >= 1, `the pages read before the limit were kept (${pack?.pages_crawled ?? 0})`);

server.close();
console.log(fail ? `BRAND CRAWL PARALLEL: ${fail} FAILED` : "BRAND CRAWL PARALLEL OK");
process.exit(fail ? 1 : 0);
