// Apify runs fit inside the time limit of the step that asked for them, so no step is killed with what it read.
// No Apify call is made: the Python tests fake the network, and the end-to-end check below runs out of time before any start.
//   bash scripts/fixer-test.sh scripts/apify-time-test.mts
import { spawnSync } from "node:child_process";
import path from "node:path";
import { PY_DIR, pythonBin, runPy } from "@/server/py";

let fail = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "  ok " : "  FAIL"} ${what}`); if (!ok) fail++; };

for (const t of ["test_apify_deadline.py", "test_competitor_reach.py"]) {
  const r = spawnSync(pythonBin(), [path.join(PY_DIR, "tests", t)], { cwd: PY_DIR, encoding: "utf8", timeout: 120_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  process.stdout.write(r.stdout);
  if (r.status !== 0) process.stdout.write(r.stderr.split("\n").slice(-15).join("\n"));
  check(r.status === 0, `python ${t}`);
}

// Through the real bridge: a site nobody answers, a fake token, and a 100s limit. The own crawl fails at once, so the
// Apify fallback is reached — and must decline (not enough time left) instead of being killed by the bridge.
const logs: string[] = [];
const t0 = Date.now();
const pack = await runPy<{ coverage: { gaps: string[] } }>("brand_crawl", { brand: "Nobody", brand_url: "http://127.0.0.1:9/", apify_token: "apify_api_000000000000000000000000", selenium: false, budget_s: 5, max_pages: 3 }, { timeoutMs: 100_000, onLog: (l) => logs.push(l) })
  .catch((e) => { console.log("  brand_crawl:", (e as Error).message); return null; });
check(!!pack, `brand_crawl returned inside its limit (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
const gaps = pack?.coverage.gaps.join(" ") ?? "";
check(/Apify fallback failed — .*was not started — this step had only \d+s left/.test(gaps), "the Apify fallback saw the step's time limit and said so");
check(!/apify_api_0{10}/.test(JSON.stringify(pack) + logs.join("\n")), "the token is not in the output or the log");

console.log(fail ? `APIFY TIME LIMITS: ${fail} FAILED` : "APIFY TIME LIMITS OK");
process.exit(fail ? 1 : 0);
