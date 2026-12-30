// Every card that opens must have a key the details API accepts, or a click would show "There is no such card".
//   node --import tsx scripts/card-detail-test.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DETAIL_KEYS, detailKey } from "@/components/measure/detail-types";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const opens = (key: string, where: string) => assert.ok(detailKey(key), `${where}: "${key}" has no details`);

assert.deepEqual(detailKey("perf.spend"), { group: "perf", name: "spend" });
for (const bad of [null, "", "perf", "perf.", "perf.nope", "perf.spend.x", "constructor.name", "__proto__.x", "perf.length"]) assert.equal(detailKey(bad), null, String(bad));

// Cards that name their key.
const pages = ["app/(app)/performance/page.tsx", "app/(app)/funnel/page.tsx", "app/(app)/narratives/page.tsx", "app/(app)/journeys/page.tsx", "components/measure/seo/achievements.tsx", "components/measure/scorecard.tsx"];
let n = 0;
for (const p of pages) for (const [, k] of read(p).matchAll(/opens=\{\{ m, k: "([^"]+)" \}\}/g)) { opens(k, p); n++; }
assert.ok(n >= 20, `only ${n} cards name a key: has the pattern changed?`);

// The Overview builds its keys from "<group>.<tile>".
const route = read("app/api/measure/overview/route.ts");
let tiles = 0;
for (const part of route.split(/\{ key: "/).slice(1)) {
  const group = part.slice(0, part.indexOf('"'));
  for (const [, k] of part.matchAll(/\bt\("(\w+)"/g)) { opens(`${group}.${k}`, "Overview"); tiles++; }
}
assert.ok(tiles >= 15, `only ${tiles} Overview tiles found`);
console.log(`card-detail: ok (${Object.values(DETAIL_KEYS).flat().length} keys, ${n} cards, ${tiles} Overview tiles)`);
