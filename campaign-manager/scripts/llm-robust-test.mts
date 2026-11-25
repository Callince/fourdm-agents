// Model calls that cannot end in a failure: JSON recovery, the retry ladder, and brief documents read in parts.
// No network: fetch is replaced, so no key is ever sent anywhere and nothing is billed.
//   PCM_DATA_DIR=<scratch> PCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/llm-robust-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";

delete process.env.PCM_LLM;
process.env.OPENROUTER_API_KEY ||= "test-openrouter";
process.env.ANTHROPIC_API_KEY ||= "test-anthropic";

type Req = { url: string; model: string; max_tokens: number; system: string; prompt: string; formatted: boolean };
type Reply = { status?: number; content?: string | null; finish?: string; error?: string; timeout?: boolean };
let handler: (r: Req, n: number) => Reply = () => ({ content: "{}" });
let calls: Req[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("api.anthropic.com")) {
    calls.push({ url, model: "anthropic-direct", max_tokens: 0, system: "", prompt: "", formatted: false });
    return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "simulated outage" } }), { status: 500, headers: { "content-type": "application/json", "x-should-retry": "false" } });
  }
  if (!url.includes("openrouter.ai/api/v1/chat/completions")) throw new Error(`test: unexpected network call to ${url}`);
  const b = JSON.parse(String(init?.body));
  const req: Req = { url, model: b.model, max_tokens: b.max_tokens, system: b.messages[0].content, prompt: b.messages[1].content, formatted: !!b.response_format };
  calls.push(req);
  const r = handler(req, calls.filter((c) => c.url === url).length);
  if (r.timeout) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
  if (r.error || (r.status && r.status >= 400)) return new Response(JSON.stringify({ error: { message: r.error ?? "failed" } }), { status: r.status ?? 500 });
  return new Response(JSON.stringify({ model: b.model, choices: [{ message: { content: r.content }, finish_reason: r.finish ?? "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0 } }), { status: 200 });
}) as typeof fetch;

const { readJson, runLLM } = await import("@/server/llm");
const { analyseText, cleanText, splitParts } = await import("@/server/documents");

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const quiet = console.error;
console.error = () => {};

// ── 1. Reading JSON ──
const good = { doc_type: "brief", summary: "A relaunch.", key_facts: ["Budget ₹40 lakh", "Launch 1 Dec"] };
const cases: [string, string, string][] = [
  ["as written", JSON.stringify(good), "none"],
  ["in a code fence with prose around it", "Here is the JSON you asked for:\n```json\n" + JSON.stringify(good, null, 2) + "\n```\nLet me know if you need more.", "cleaned"],
  ["with raw line breaks inside a string", '{"doc_type":"brief","summary":"A\nrelaunch.","key_facts":["Budget ₹40 lakh","Launch 1 Dec"]}', "cleaned"],
  ["with trailing commas and Python literals", '{"doc_type":"brief","summary":"A relaunch.","key_facts":["Budget ₹40 lakh","Launch 1 Dec",],"x": None,}', "cleaned"],
  ["after a bracketed note", '[1] As requested: {"doc_type":"brief","summary":"A relaunch.","key_facts":["Budget ₹40 lakh","Launch 1 Dec"]}', "cleaned"],
  ["cut off inside a string", '{"doc_type":"brief","summary":"A relaunch.","key_facts":["Budget ₹40 lakh","Launch 1 D', "truncated"],
  ["cut off after a key", '{"doc_type":"brief","summary":"A relaunch.","key_facts":["Budget ₹40 lakh"],"objectives":', "truncated"],
];
for (const [name, text, want] of cases) {
  const r = readJson(text);
  assert.ok(r, `${name}: nothing recovered`);
  assert.equal(r.repaired, want, name);
  const v = r.value as typeof good;
  assert.equal(v.doc_type, "brief", name);
  assert.equal(v.key_facts[0], "Budget ₹40 lakh", name);
}
assert.equal(readJson(""), null);
assert.equal(readJson("I could not read the document."), null);
ok(`JSON is recovered from ${cases.length} kinds of imperfect reply; a reply with no JSON is reported as such`);

// ── 2. The ladder ──
const f = await fixture();
const call = (over?: Record<string, unknown>) => runLLM({ tenantId: f.tenantId, campaignId: f.campaignId, task: "doc_analysis", json: true, system: "Return JSON.", prompt: "hello", override: { provider: "openrouter", model: "google/gemini-4-hydrogen", ...over } });
const cut = '{"doc_type":"brief","summary":"A relaunch of the brand in two ci';

calls = []; handler = (_r, i) => (i === 1 ? { content: cut, finish: "length" } : { content: JSON.stringify(good) });
let r = await call();
assert.equal(r.attempts, 2);
assert.deepEqual(r.json, good);
assert.ok(calls[1].max_tokens > calls[0].max_tokens && /previous reply could not be read/.test(calls[1].system) && !/previous reply/.test(calls[0].system));
ok(`a reply cut off for lack of room is asked again with more room (${calls[0].max_tokens} → ${calls[1].max_tokens} tokens) and a stricter format note`);

calls = []; handler = (q) => (q.formatted ? { status: 400, error: "response_format is not supported" } : { content: JSON.stringify(good) });
r = await call();
assert.equal(r.attempts, 1);
assert.deepEqual(calls.map((c) => c.formatted), [true, false]);
ok("a model that rejects the JSON response format is asked again without it");

calls = []; handler = () => ({ content: null });
await assert.rejects(call(), /empty reply/);
assert.deepEqual(calls.map((c) => c.model), ["google/gemini-4-hydrogen", "google/gemini-4-hydrogen", "anthropic-direct"]);
ok("an empty reply goes through all three attempts: same model, same model with more room, then the other lab");

calls = []; handler = (q) => (q.model.startsWith("google/") ? { content: cut, finish: "length" } : { content: "nope" });
r = await call();
assert.equal(r.repaired, true);
assert.equal((r.json as { doc_type: string }).doc_type, "brief");
ok("when every attempt falls short, the cut-off reply is closed at its last complete item and used, flagged as repaired");

calls = []; handler = () => ({ timeout: true });
await assert.rejects(call(), /timed out/);
assert.equal(calls.filter((c) => c.model.startsWith("google/")).length, 1);
ok("a model that timed out is not asked a second time; the call moves straight to the stand-in");

calls = []; handler = () => ({ content: JSON.stringify(good) });
r = await runLLM({ tenantId: f.tenantId, campaignId: f.campaignId, task: "flow_report", json: true, system: "Return JSON.", prompt: "hello", override: { provider: "anthropic", model: "claude-opus-5-5" } });
assert.equal(r.provider, "openrouter");
assert.equal(r.model, "anthropic/claude-opus-5.5");
assert.equal(r.fallback, true);
ok(`an Anthropic outage is covered by the same model through OpenRouter (attempt ${r.attempts})`);

// ── 3. Brief documents in parts ──
const para = (i: number) => `Section ${i}. The relaunch targets ${i * 3 + 20} cities with a budget of Rs ${i * 5 + 10} lakh for month ${i}. ` + "The brand wants more enquiries from young households and a clear reason to switch from the market leader. ".repeat(9);
const long = Array.from({ length: 30 }, (_, i) => para(i + 1)).join("\n\n") + "\n\n" + "x".repeat(21000);
const parts = splitParts(cleanText(long));
assert.ok(parts.length >= 5 && parts.every((p) => p.length <= 9000));
assert.equal(parts.join("").replace(/\s+/g, "").length, long.replace(/\s+/g, "").length);
ok(`a ${long.length.toLocaleString()}-character document is split into ${parts.length} parts of at most 9,000 characters, losing nothing`);

const parsed = (text: string) => ({ text, chars: text.length, truncated: false, type: "docx" });
const ctx = { brand: "Voltra", category: "EV", objective: "Leads" };
const partNo = (q: Req) => Number(q.prompt.match(/part (\d+) of/)?.[1] ?? 0);
const digest = (q: Req) => JSON.stringify({ doc_type: "Relaunch brief", summary: `Part ${partNo(q)} covers the relaunch.`, key_facts: [`Fact from part ${partNo(q)}`, "Budget Rs 15 lakh"], objectives: ["More enquiries"], constraints: [{ rule: "No discount claims", note: "legal" }] });
const whole = '{"doc_type":"Relaunch brief","summary":"One summary of the whole document."}';

calls = []; handler = (q) => (q.prompt.includes("Part summaries") ? { content: whole } : { content: digest(q) });
let a = await analyseText(f.tenantId, f.campaignId, "brief.docx", parsed(long), ctx);
assert.equal(a.mode, "model");
assert.equal(a.parts_read_by_model, parts.length);
assert.equal(a.summary, "One summary of the whole document.");
assert.equal((a.key_facts as string[]).filter((x) => x === "Budget Rs 15 lakh").length, 1);
assert.equal((a.key_facts as string[]).length, parts.length + 1);
assert.deepEqual(a.constraints, ["No discount claims — legal"]);
assert.ok(calls.every((c) => c.prompt.length < 9600 || c.prompt.includes("Part summaries")));
ok(`all ${parts.length} parts read, facts merged without repeats, one summary written; the largest request was ${Math.max(...calls.map((c) => c.prompt.length)).toLocaleString()} characters`);

calls = []; handler = (q) => (q.prompt.includes("Part summaries") ? { content: whole } : partNo(q) === 2 ? { content: "Sorry, I can't." } : { content: digest(q) });
a = await analyseText(f.tenantId, f.campaignId, "brief.docx", parsed(long), ctx);
assert.equal(a.mode, "model");
assert.equal(a.parts_read_by_model, parts.length - 1);
assert.match(String(a.reading_note), /1 of \d+ parts were read by rule/);
assert.ok((a.key_facts as string[]).some((x) => /Rs \d+ lakh for month/.test(x)));
ok("one part the model cannot read is read by rule; the rest of the document is unaffected and the result says so");

calls = []; handler = () => ({ content: "<html>502 Bad Gateway</html>" });
a = await analyseText(f.tenantId, f.campaignId, "brief.docx", parsed(long), ctx);
assert.equal(a.mode, "extracted");
assert.match(String(a.summary), /^Read without a model/);
assert.ok((a.key_facts as string[]).length >= 5 && String(a.reading_note).includes("malformed JSON"));
ok("with every model down the document still gets a digest (opening text + the lines with figures), labelled as not model-written");

// The case that failed live: a short brief whose first reply is not valid JSON.
const short = "Levista relaunch sketch. " + "The brand relaunches in 4 states with a budget of Rs 25 lakh. ".repeat(40);
calls = []; handler = (_q, i) => (i === 1 ? { content: '{"doc_type":"Relaunch sketch","summary":"The brand relaunches', finish: "length" } : { content: '{"doc_type":"Relaunch sketch","summary":"The brand relaunches in 4 states.","key_facts":["Budget Rs 25 lakh"]}' });
a = await analyseText(f.tenantId, f.campaignId, "sketch.docx", parsed(short), ctx);
assert.equal(a.mode, "model");
assert.equal(a.parts, 1);
assert.equal(a.reading_note, undefined);
assert.deepEqual(a.key_facts, ["Budget Rs 25 lakh"]);
ok(`a ${short.length.toLocaleString()}-character brief whose first reply was cut off is read on the second attempt`);

// "Read again": a stored document that the model failed on is re-read from its file.
const { reanalyseDocument } = await import("@/server/documents");
const { sys } = await import("@/server/db");
const fsm = await import("node:fs");
const file = `${process.env.PCM_DATA_DIR}/sketch.txt`;
fsm.writeFileSync(file, short);
const docId = "11111111-2222-4333-8444-555555555555";
await sys(`insert into documents (id, tenant_id, campaign_id, kind, filename, mime, size, path, status, analysis) values ($1,$2,$3,'brief','sketch.txt','text/plain',$4,$5,'analysed',$6)`,
  [docId, f.tenantId, f.campaignId, short.length, file, JSON.stringify({ mode: "extracted", summary: "Text extracted, but the reading model failed: The model returned malformed JSON" })]);
calls = []; handler = () => ({ content: '{"doc_type":"Relaunch sketch","summary":"The brand relaunches in 4 states.","key_facts":["Budget Rs 25 lakh"]}' });
const again = (await reanalyseDocument(f.tenantId, docId))!;
assert.equal(again.analysis?.mode, "model");
assert.equal(again.analysis?.summary, "The brand relaunches in 4 states.");
ok("a document left in the failed state is read again from its stored file and becomes Analysed");

console.error = quiet;
console.log(`\nLLM ROBUST OK — ${n} checks`);
process.exit(0);
