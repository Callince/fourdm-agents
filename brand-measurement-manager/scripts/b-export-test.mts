// The stage export must carry a large account: more than a million rows, read in batches, nothing dropped or reordered.
// (A real brand's S5 stopped on "more than 600000 rows" — the demo brand never came near that.)
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/b-export-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./_fixture.mts";
import { createTenant } from "@/server/tenants";
import { sys } from "@/server/db";
import { exportCsv } from "@/server/agents/data";

const { agencyId } = await fixture();
const t = await createTenant(agencyId, { name: "Export Test Brand", domain: "export-test.example", industry: "Test", isDemo: false });
const N = 1_300_000;
const t0 = Date.now();
const big = await exportCsv(t.id, `select g n, 'kw "' || g || '", x' keyword, (g % 7)::float8 spend from generate_series(1, $1::int) g`, [N]);
assert.equal(big.rows, N, "row count");
const text = fs.readFileSync(big.path, "utf8").trimEnd().split("\n");
assert.equal(text.length, N + 1, "lines in the file");
assert.equal(text[0], "n,keyword,spend");
assert.equal(text[1], `1,"kw ""1"", x",1`);
assert.equal(text[N], `${N},"kw ""${N}"", x",${N % 7}`);
fs.rmSync(big.path);
console.log(`${N.toLocaleString()} rows exported in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const exact = await exportCsv(t.id, `select g n from generate_series(1, 50000) g`);
assert.equal(exact.rows, 50_000, "a result of exactly one batch"); fs.rmSync(exact.path);
const none = await exportCsv(t.id, `select 1 n where false`);
assert.equal(none.rows, 0); assert.equal(fs.readFileSync(none.path, "utf8").trim(), ""); fs.rmSync(none.path);
await assert.rejects(exportCsv(t.id, `select * from no_such_table`));
const after = await exportCsv(t.id, `select count(*)::int n from ad_rows where tenant_id = $1`, [t.id]);
assert.equal(after.rows, 1, "a failed export leaves the database usable"); fs.rmSync(after.path);
await sys(`delete from tenants where id = $1`, [t.id]);
console.log("EXPORT STREAMS LARGE RESULTS, EMPTY RESULTS AND FAILURES CORRECTLY");
process.exit(0);
