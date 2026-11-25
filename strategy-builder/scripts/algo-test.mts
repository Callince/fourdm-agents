// The algorithm agent must finish "done" whatever the feeds do. This seeds the knowledge base, plants one source that
// refuses automated reading and one that cannot be reached, runs the agent through the real pipeline, and checks that
// the refused source is remembered and not asked again. No model, no paid tool.
//   SB_DATA_DIR=<scratch dir> SB_LLM=off SB_PROVIDERS=off SB_SCHEDULER=off node --conditions=react-server --import tsx scripts/algo-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { algoState, ensureSeed, pointersFor, refreshAlgoUpdates } from "@/server/algo";
import { lesson } from "@/server/lessons";

const { tenantId, campaignId } = await fixture({ brands: [{ name: "Algo Test Brand" }] });
const seed = await ensureSeed();
console.log("seed", seed);
assert.ok(seed.platforms >= 40 && seed.pointers >= 400, "seed loaded");
const noFeed = await sys<{ key: string }>(`select key from algo_platforms where jsonb_array_length(feeds) = 0`);
assert.equal(noFeed.length, 0, "every platform has a change source");

const CLOSED = "https://www.linkedin.com/blog/member", DEAD = "http://127.0.0.1:9/never-answers";
await sys(`update algo_platforms set feeds = feeds || $1::jsonb where key = 'linkedin'`, [JSON.stringify([{ url: CLOSED, kind: "html", official: true }, { url: DEAD, kind: "rss", official: true }])]);

await startBuild(tenantId, campaignId, { only: "algorithms" });
while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 1000));
const run = await tx([tenantId], (q) => q.one<{ status: string; error: string | null; ms: number; log: { msg: string }[]; gaps: number; blocks: number; words: number }>(
  `select status, error, ms, log, coalesce(jsonb_array_length(output->'coverage'->'gaps'),0) gaps, coalesce(jsonb_array_length(output->'display'),0) blocks,
          coalesce(array_length(regexp_split_to_array(coalesce(markdown,''), '\\s+'),1),0) words from agent_runs where campaign_id = $1 and agent = 'algorithms'`, [campaignId]));
console.log(`agent: ${run?.status} in ${Math.round((run?.ms ?? 0) / 1000)}s · ${run?.blocks} blocks · ${run?.words} words · ${run?.gaps} gaps${run?.error ? ` · ERROR ${run.error}` : ""}`);
for (const l of run?.log ?? []) console.log("   ·", l.msg.slice(0, 200));
assert.equal(run?.status, "done", "the agent finishes");
assert.equal(run?.gaps, 0, "a closed or silent feed is not reported as a gap in the strategy");
assert.ok(Number((await lesson(`feed:${CLOSED}`)).closed_until) > Date.now(), "the refusing source is remembered");
assert.equal(Number((await lesson(`feed:${DEAD}`)).closed_until || 0), 0, "a source that merely did not answer is tried again");

const again = await refreshAlgoUpdates({ maxAgeHours: 0 });
console.log("second read:", { sources: again.sources, ok: again.sources_ok, added: again.added, closed: again.closed.length, failed: again.failed });
assert.ok(again.closed.includes(CLOSED) && !again.error, "the refusing source is left alone on the next read");
assert.ok(again.failed.every((f) => f.startsWith(DEAD)), "only the planted dead source did not answer");

// with the whole feed step broken, the reader still returns instead of throwing
await sys(`update algo_platforms set feeds = '[{"url": 12345}]'::jsonb, last_checked = null where key = 'linkedin'`);
const odd = await refreshAlgoUpdates({ maxAgeHours: 0 });
assert.ok(Array.isArray(odd.failed), "malformed feed data does not throw");
const p = await pointersFor("social", { assets: ["social"], max: 40 });
assert.ok(p.count > 20 && p.text.includes("Instagram"), "strategy builders still get their pointers");
console.log("state", await algoState());
console.log("— algorithm agent holds up");
process.exit(0);
