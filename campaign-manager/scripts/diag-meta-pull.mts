// Read-only timing of the Meta Ads request the pull makes through Windsor, for one named ad account.
// No database, nothing stored, no key printed.   node --conditions=react-server --import tsx scripts/diag-meta-pull.mts <account_id> [test…]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rawMetaAds, rawMetaCreatives, rawWindsorAds, W_META_ADS } from "@/server/connect/sources";

const key = String(JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8")).windsor_api_key ?? "").trim();
const access = { route: "windsor" as const, keys: [{ id: "main", label: "Main Windsor.ai account", key }] };
const acct = [{ id: process.argv[2], name: process.argv[2] }];
const tests = process.argv.slice(3);
const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
async function time(label: string, fn: () => Promise<{ rows: unknown[]; notes: string[] }>) {
  const t0 = Date.now();
  try {
    const r = await fn();
    console.log(`${label}: ${r.rows.length} rows in ${((Date.now() - t0) / 1000).toFixed(0)}s${r.notes.length ? ` · notes: ${r.notes.join("; ")}` : ""}`);
  } catch (e) {
    console.log(`${label}: FAILED after ${((Date.now() - t0) / 1000).toFixed(0)}s — ${(e as Error).message.slice(0, 300)}`);
  }
}
const noAd = W_META_ADS.filter((f) => f !== "ad_name");
const run: Record<string, () => Promise<void>> = {
  full2: () => time("full grain (ad × placement), 2 days", () => rawMetaAds(access, acct, day(3), day(2))),
  full14: () => time("full grain (ad × placement), 14 days — what the pull asks for", () => rawMetaAds(access, acct, day(15), day(2))),
  adset14: () => time("ad set × placement, 14 days", () => rawWindsorAds(access, "facebook", "Meta Ads", noAd, acct, day(15), day(2), 600_000)),
  adset31: () => time("ad set × placement, 31 days", () => rawWindsorAds(access, "facebook", "Meta Ads", noAd, acct, day(32), day(2), 600_000)),
  creative: () => time("creative copy + targeting, 180 days", () => rawMetaCreatives(access, acct, day(181), day(2))),
  par: async () => { const t0 = Date.now(); await Promise.all([0, 1, 2, 3].map((k) => time(`  parallel chunk ${k + 1} (full grain, 7 days)`, () => rawMetaAds(access, acct, day(8 + k * 7), day(2 + k * 7))))); console.log(`4 chunks in parallel: ${((Date.now() - t0) / 1000).toFixed(0)}s wall`); },
};
for (const t of tests.length ? tests : ["full2"]) await run[t]();
process.exit(0);
