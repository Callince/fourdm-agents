// The streamed reader must give exactly what JSON.parse gives, wherever the body is cut.
//   node --import tsx scripts/rowstream-test.mts
import assert from "node:assert/strict";
import { RowStream } from "../src/server/connect/rowstream";

const tricky = [
  { account_id: "https://x.in/", query: 'he said "hi" {not a brace} [nor this]', page: "https://x.in/a\\b", clicks: 3, nested: { a: [1, { b: "}" }], c: null } },
  { account_id: "https://x.in/", query: "தமிழ் காபி ☕ \\\\", page: "data", clicks: 0, position: 1.5e-3 },
  { account_id: "sc-domain:x.in", query: "", page: 'ends with backslash \\', clicks: 12, flag: true },
  { query: '"data":[', page: "]}", list: [] },
];
const many = Array.from({ length: 1300 }, (_, i) => ({ ...tricky[i % tricky.length], i }));

const read = (text: string, size: number) => {
  const rs = new RowStream();
  for (let i = 0; i < text.length; i += size) rs.push(text.slice(i, i + size));
  return { env: rs.end(), rows: rs.rows };
};

const bodies: [string, unknown, unknown[]][] = [
  [JSON.stringify({ data: many }), { data: [] }, many],
  [JSON.stringify({ meta: { data: [1, 2], note: "data" }, data: many, total: many.length }), { meta: { data: [1, 2], note: "data" }, data: [], total: many.length }, many],
  [JSON.stringify(many), [], many],
  [JSON.stringify({ data: many }, null, 2), { data: [] }, many],
  [JSON.stringify({ data: [] }), { data: [] }, []],
  [JSON.stringify({ error: "Unexpected field(s): {'a'}. Did you mean: a -> b", code: "unknown_field", details: { configured: [{ id: "1", name: "x" }] } }), { error: "Unexpected field(s): {'a'}. Did you mean: a -> b", code: "unknown_field", details: { configured: [{ id: "1", name: "x" }] } }, []],
  [JSON.stringify({ other: "data", list: [{ a: 1 }], data: [{ a: 2 }] }), { other: "data", list: [{ a: 1 }], data: [] }, [{ a: 2 }]],
];
for (const [text, env, rows] of bodies)
  for (const size of [1, 2, 3, 7, 64, 1021, 65536, text.length + 1]) {
    const r = read(text, size);
    assert.deepEqual(r.env, env, `envelope, pieces of ${size}`);
    assert.deepEqual(r.rows, rows, `rows, pieces of ${size}`);
  }
console.log("  ✓ rows and envelope equal JSON.parse for every body shape, at every cut size");

// A body that was cut off, or is not JSON, is reported — never half-accepted.
const whole = JSON.stringify({ data: many });
for (const cut of [10, 500, whole.length - 1, whole.length - 2]) assert.equal(read(whole.slice(0, cut), 100).env, null, `cut at ${cut}`);
assert.equal(read("<html>502 Bad Gateway</html>", 5).env, null);
assert.equal(read("", 5).env, null);
console.log("  ✓ a truncated or non-JSON body is rejected");

// Size: a large body is read without one long pause.
const big = JSON.stringify({ data: Array.from({ length: 200_000 }, (_, i) => ({ account_id: "https://x.in/", date: "2026-11-01", query: `filter coffee powder ${i}`, page: `https://x.in/p/${i % 900}`, country: "ind", device: "mobile", clicks: i % 7, impressions: i, position: 4.2 })) });
let worst = 0;
const t0 = Date.now();
const rs = new RowStream();
for (let i = 0; i < big.length; i += 65536) {
  const t = Date.now();
  rs.push(big.slice(i, i + 65536));
  worst = Math.max(worst, Date.now() - t);
}
assert.ok(rs.end() && rs.rows.length === 200_000);
assert.ok(worst < 250, `one piece took ${worst} ms`);
console.log(`  ✓ ${Math.round(big.length / 1e6)} MB / 200,000 rows read in ${Date.now() - t0} ms, longest single step ${worst} ms`);
console.log("rowstream: all checks passed");
