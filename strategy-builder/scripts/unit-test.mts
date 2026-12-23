// Pure-function checks: input fitting and chunking, document checks, crawler field mapping, and the model layer's
// learning (fetch is stubbed — no model or tool is called).
//   SB_DATA_DIR=$(mktemp -d) SB_PROVIDERS=off SB_SCHEDULER=off SB_ALLOW_LIVE_MODEL=1 node --conditions=react-server --import tsx scripts/unit-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { chunkText, clip, fitMarkdown } from "@/server/agents/shared";
import { missingSections, parseActions } from "@/server/agents/strategy";
import { pick, toCount, toIso } from "@/server/gather/apify";
import { TASKS, runLLM, squeeze } from "@/server/llm";
import { learn, lesson } from "@/server/lessons";
import { putCredential } from "@/server/vault";
import { tx } from "@/server/db";

let n = 0;
const ok = (name: string) => console.log(`ok ${++n} ${name}`);

// fitting: always valid JSON-ish, never over budget, most important detail kept
const big = { brands: Array.from({ length: 30 }, (_, i) => ({ name: `Brand ${i}`, copy: "x".repeat(3000), posts: Array.from({ length: 50 }, (_, j) => ({ text: "post ".repeat(40), n: j })) })) };
for (const budget of [200_000, 60_000, 12_000, 3_000]) {
  const s = clip(big, budget, 40);
  assert.ok(s.length <= budget + 30, `clip stays in budget ${budget}: ${s.length}`);
  assert.ok(s.includes("Brand 0"), "first item survives");
}
assert.equal(clip({ a: 1 }, 100), '{"a":1}');
ok("clip fits any budget without losing the head");

const doc = ["# T", ...Array.from({ length: 12 }, (_, i) => `## Section ${i}\n\n${"A sentence here. ".repeat(200)}`)].join("\n\n");
const parts = chunkText(doc, 6000);
assert.ok(parts.length > 4 && parts.every((p) => p.length <= 6000), "chunks within size");
assert.ok(parts.every((p) => /[.!?#\w]$/.test(p.trim())), "no chunk ends mid-word");
const fitted = fitMarkdown(doc, 9000);
assert.ok(fitted.length <= 9000 + 12 * 30 && Array.from({ length: 12 }, (_, i) => fitted.includes(`## Section ${i}`)).every(Boolean), "every heading kept");
assert.ok(squeeze("a\n".repeat(50000), 10000).length < 10400 && squeeze("short", 100) === "short");
ok("chunkText / fitMarkdown / squeeze");

const md = "## 1. Where the brand stands today\nx\n## The benchmark: global reference brands and competitors\ny\n## Action plan\n\n| # | Brand | Action | Owner | When | KPI | Target | Priority |\n|---|---|---|---|---|---|---|---|\n| 1 | A | Do **this** | Lead | Q1 | reach | 10% | 1 |\n| 2 | B | Do that | Writer | Q2 | views | 5k | P2 |\n";
assert.deepEqual(missingSections(md, [{ h: "Where the brand stands today" }, { h: "The benchmark: global reference brands and competitors" }, { h: "Roadmap" }, { h: "Action plan" }]), ["Roadmap"]);
const acts = parseActions(md, "T", "s_technical");
assert.equal(acts.length, 2);
assert.deepEqual([acts[0].title, acts[0].priority, acts[1].priority, acts[1].owner], ["Do this", 1, 2, "Writer"]);
ok("missingSections / parseActions");

assert.equal(pick({ a: { b: [{ c: 5 }] } }, "a.b.0.c"), 5);
assert.deepEqual(pick({ tags: [{ name: "x" }, { name: "y" }] }, "tags[].name"), ["x", "y"]);
assert.equal(pick({}, "a.b"), undefined);
assert.deepEqual([toCount("12,345 followers"), toCount("1.2M"), toCount("3 lakh"), toCount(null), toCount(7)], [12345, 1200000, 300000, null, 7]);
assert.equal(toIso(1760000000)?.slice(0, 4), "2025");
assert.equal(toIso("not a date"), null);
ok("crawler field mapping");

// the model layer learns: "too long" → the model is sent less and asked again; a cut-off reply → more room next time
const { tenantId, campaignId } = await fixture({ brands: [{ name: "Unit Brand" }] });
await tx([tenantId], (q) => putCredential(q, tenantId, "openrouter", { api_key: "sk-or-v1-" + "t".repeat(40) }));
const sent: number[] = [];
let mode: "long" | "cut" = "long";
const real = globalThis.fetch;
globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
  const body = JSON.parse(init?.body ?? "{}");
  const size = JSON.stringify(body.messages).length;
  sent.push(size);
  if (mode === "long" && size > 50_000) return new Response(JSON.stringify({ error: { message: "This endpoint's maximum context length is 1000 tokens" } }), { status: 400 });
  // 12,000 sits between the first request for this task (its 3,000 plus the 8,000 reasoning room) and the retry with more room
  if (mode === "cut" && body.max_tokens < 12_000) return new Response(JSON.stringify({ choices: [{ message: { content: "half a rep" }, finish_reason: "length" }], usage: {} }), { status: 200 });
  return new Response(JSON.stringify({ choices: [{ message: { content: "fine" }, finish_reason: "stop" }], model: body.model, usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
}) as typeof fetch;
try {
  const r = await runLLM({ tenantId, campaignId, task: "s_pr", system: "s", prompt: "p ".repeat(20_000), cache: "c\n".repeat(60_000) });
  assert.equal(r.text, "fine");
  assert.ok(sent[0] > 50_000 && sent[sent.length - 1] < 50_000, `second attempt was smaller: ${sent.join(",")}`);
  const learnt = await lesson(`model:openrouter|${TASKS.s_pr.model}`);
  assert.ok(Number(learnt.max_chars) > 0, "max_chars learnt");
  sent.length = 0;
  await runLLM({ tenantId, campaignId, task: "s_pr", system: "s", prompt: "p ".repeat(20_000), cache: "c\n".repeat(60_000) });
  assert.equal(sent.length, 1, "next call fits first time");
  ok("too-long input is learnt and fitted");
  mode = "cut";
  const r2 = await runLLM({ tenantId, campaignId, task: "lookup", system: "s", prompt: "short" });
  assert.equal(r2.text, "fine");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(Number((await lesson("task:lookup")).max_tokens) >= 6_000, "task room learnt");
  sent.length = 0;
  const r3 = await runLLM({ tenantId, campaignId, task: "lookup", system: "s", prompt: "short" });
  assert.ok(r3.text === "fine" && sent.length === 1, "next call has the room first time");
  ok("cut-off reply gives the task more room");
} finally {
  globalThis.fetch = real;
}
await learn("job:test", { fails: 3, skip_until: Date.now() + 1000 });
assert.equal(Number((await lesson("job:test")).fails), 3);
ok("lessons persist");
console.log(`— ${n} groups passed`);
process.exit(0);
