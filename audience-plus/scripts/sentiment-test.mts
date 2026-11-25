/**
 * Sentiment module test. Run on a COPY of the template DB:
 *   AUDIENCE_DATA_DIR=<copy> node --conditions=react-server --import tsx scripts/sentiment-test.mts
 * Network is fully mocked (DataForSEO, OpenRouter/Anthropic) — nothing is billed.
 */
import { sys, tx } from "@/server/db";
import { seedDemoMentions } from "@/server/sentiment/demo";
import { analyse, attachSamples, loadInputs, type Inputs } from "@/server/sentiment/engine";
import { lexiconScore, normalizeRegion, normalizeSentiment, scrub } from "@/server/sentiment/lexicon";
import { importMentions } from "@/server/sentiment/importer";
import { fetchDataForSEO, parsePhraseTrends, parseSearch } from "@/server/sentiment/dataforseo";
import { mapItem } from "@/server/sentiment/apify";
import { getConfig, saveConfig, ConfigSchema } from "@/server/sentiment/store";
import { fPValue, grangerF } from "@/server/sentiment/stats";
import { rng } from "@/server/assessments/stats";
import { computeInternal, BY_KEY } from "@/server/assessments/registry";
import { rulesNarrative } from "@/server/research/narrate";
import { verifyNarrative } from "@/server/research/verify";

let fails = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};

const tenantId = (await sys<{ id: string }>("select id from tenants order by created_at limit 1"))[0].id;
await tx([tenantId], async (q) => {
  for (const t of ["brand_mentions_daily", "brand_mention_samples", "sentiment_runs", "sentiment_results"]) await q.q(`delete from ${t} where tenant_id = $1`, [tenantId]);
  await q.q(`update tenants set settings = settings - 'sentiment' where id = $1`, [tenantId]);
});

// Mock network: DataForSEO + LLM providers. Anything else is a test bug.
const realFetch = globalThis.fetch;
let llmMode: "reject" | "labels" = "reject";
const calls: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  calls.push(url);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if (url.includes("openrouter.ai")) {
    if (llmMode === "reject") return json({ error: { message: "invalid key" } }, 401);
    const prompt = JSON.parse(String(init?.body)).messages[1].content as string;
    const n = (prompt.match(/^\d+\. /gm) ?? []).length;
    return json({ model: "mock/labeler", choices: [{ message: { content: JSON.stringify({ labels: Array.from({ length: n }, (_, i) => (i % 3 === 0 ? "negative" : i % 3 === 1 ? "positive" : "neutral")) }) } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0001 } });
  }
  if (url.includes("api.anthropic.com")) return json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
  if (url.includes("api.dataforseo.com")) {
    const body = JSON.parse(String(init?.body))[0];
    if (url.includes("phrase_trends")) {
      const from = Date.parse(body.date_from), to = Date.parse(body.date_to);
      const result = [];
      for (let t = from, i = 0; t <= to; t += 864e5, i++) {
        const total = 40 + (i % 7) * 3;
        // probabilities on even days, counts on odd days — the parser must handle both
        const ct = i % 2 ? { positive: total * 0.5, negative: total * 0.2, neutral: total * 0.3 } : { positive: 0.5, negative: 0.2, neutral: 0.3 };
        result.push({ type: "content_analysis_phrase_trends", date: new Date(t).toISOString().slice(0, 10), total_count: total, rank: 1, connotation_types: ct, sentiment_connotations: { happiness: 12, anger: 3 }, top_domains: [{ domain: "news.example", count: 3 }] });
      }
      return json({ status_code: 20000, cost: 0.02, tasks: [{ status_code: 20000, result }] });
    }
    if (url.includes("content_analysis/search")) {
      const d = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
      return json({ status_code: 20000, cost: 0.05, tasks: [{ status_code: 20000, result: [{ total_count: 3, items_count: 3, items: [
        { type: "content_analysis_search", url: "https://news.example/voltra-range", domain: "news.example", country: "IN", fetch_time: `${d} 10:00:00 +00:00`, content_info: { title: "Voltra range questioned", snippet: "Owners say range drops; call 9876543210 or mail a@b.com", date_published: `${d} 08:00:00 +00:00`, connotation_types: { positive: 0.1, negative: 0.8, neutral: 0.1 } } },
        { type: "content_analysis_search", url: "https://blog.example/voltra-love", domain: "blog.example", country: "IN", fetch_time: `${d} 11:00:00 +00:00`, content_info: { title: "Loving my Voltra", snippet: "Smooth and reliable", date_published: `${d} 09:00:00 +00:00`, connotation_types: { positive: 0.9, negative: 0.05, neutral: 0.05 } } },
        { type: "content_analysis_search", url: "https://x.example/other", domain: "x.example", country: "IN", fetch_time: `${d} 12:00:00 +00:00`, content_info: { title: "Voltra Kitchen appliance sale", snippet: "kitchen mixers", date_published: `${d} 09:00:00 +00:00`, connotation_types: { positive: 0.3, negative: 0.1, neutral: 0.6 } } },
      ] }] }] });
    }
  }
  throw new Error(`Unexpected network call in test: ${url}`);
}) as typeof fetch;

// ── 1. Lexicon + text hygiene ─────────────────────────────
console.log("\n# Lexicon");
const lx: [string, string][] = [
  ["Bahut bekaar service, range nahi milti", "negative"],
  ["Scooter accha nahi hai", "negative"],
  ["Paisa vasool scooter, ekdum mast", "positive"],
  ["No complaints after six months", "positive"],
  ["The battery caught fire outside the showroom", "negative"],
  ["Great range and smooth ride, highly recommend", "positive"],
  ["Voltra opens a new dealership in Pune", "neutral"],
];
for (const [t, want] of lx) check(`lexicon "${t}" → ${want}`, lexiconScore(t).label === want, lexiconScore(t));
check("normalizeSentiment handles labels and scores", normalizeSentiment("Negative") === "negative" && normalizeSentiment(0.7) === "positive" && normalizeSentiment("neu") === "neutral" && normalizeSentiment("") === null);
check("normalizeRegion maps cities/states", normalizeRegion("Bengaluru") === "Karnataka" && normalizeRegion("tamil nadu") === "Tamil Nadu" && normalizeRegion("India") === "IN" && normalizeRegion("Atlantis") === "IN");
check("scrub removes phone + e-mail", !/9876543210|a@b\.com/.test(scrub("call 9876543210 or mail a@b.com")), scrub("call 9876543210 or mail a@b.com"));
check("F p-value sanity (F=4.2, 1, 30 ≈ 0.049)", Math.abs(fPValue(4.2, 1, 30) - 0.0493) < 0.002, fPValue(4.2, 1, 30));

// ── 2. Demo seed → recover the planted ~2-week lag ─────────
console.log("\n# Demo seed + lag recovery");
const seeded = await seedDemoMentions(tenantId);
console.log("  seeded", seeded);
const inp = await tx([tenantId], (q) => loadInputs(q, tenantId));
const t0 = Date.now();
const rep = await tx([tenantId], async (q) => attachSamples(q, tenantId, await analyse(inp)));
console.log(`  analyse ${Date.now() - t0}ms · mode ${rep.maturity.mode} · overlap ${rep.maturity.overlapWeeks} wk · deseasonalised ${rep.deseasonalized.applied} (${rep.deseasonalized.source})`);
console.log(`  headline: ${rep.headline?.text}`);
console.log(`  lags: ${rep.lags.map((l) => `${l.lag}:${l.r}(p${l.p})`).join("  ")}`);
console.log(`  granger: ${JSON.stringify(rep.granger)}  effect: ${JSON.stringify(rep.effect)}  leads: ${JSON.stringify(rep.leads)}`);
check("demo badge: sources = demo only", rep.demo && rep.sourcesUsed.join() === "demo");
check("recovered lag is 2 weeks", rep.best?.lag === 2, rep.best);
check("lag-2 correlation positive and strong (r > 0.4)", (rep.best?.r ?? 0) > 0.4, rep.best?.r);
check("family-wise permutation p < 0.05", (rep.best?.p ?? 1) < 0.05, rep.best?.p);
check("≥ 1,000 permutations", rep.totals.perms >= 1000, rep.totals.perms);
check("effect: −10 pts → a drop, CI excludes 0", !!rep.effect && rep.effect.pctPer10Down < 0 && !!rep.effect.ci && rep.effect.ci[1] < 0, rep.effect);
check("headline has the lag + p", /~2 weeks later/.test(rep.headline?.text ?? "") && /p=/.test(rep.headline?.text ?? ""), rep.headline?.text);
check("overlay has both series", rep.overlay.some((o) => o.sentiment != null && o.demand != null));
check("regional panel present (national mentions)", rep.regional.rows.length > 0 && rep.regional.scope === "national", rep.regional.rows.slice(0, 3));

// ── 2b. Weekly mode on a synthetic 365-day history (the lead's extended seed) ──
console.log("\n# Weekly mode (synthetic 365-day first-party history)");
{
  const r = rng(99);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
  const endDay = inp.endDay, N = 365;
  const iso = (d: number) => new Date(d * 864e5).toISOString().slice(0, 10);
  const lat: number[] = [];
  let a = 0;
  for (let i = 0; i < N + 14; i++) { a = 0.8 * a + gauss() * 0.35; lat.push(a); }
  const sessions: Inputs["sessions"] = [], dealer: Inputs["dealer"] = [], mentions: Inputs["mentions"] = [], leads: Inputs["leads"] = [];
  for (let i = 0; i < N; i++) {
    const d = endDay - N + 1 + i, s = Math.round(300 + gauss() * 20);
    const rate = 0.3 * Math.exp(lat[i] * 0.5);
    const dl = Math.max(0, Math.round(s * rate + gauss() * Math.sqrt(s * rate)));
    sessions.push({ d: iso(d), region: null, n: s }, { d: iso(d), region: "Karnataka", n: Math.round(s * 0.4) }, { d: iso(d), region: "Maharashtra", n: Math.round(s * 0.6) });
    dealer.push({ d: iso(d), region: "Karnataka", n: Math.round(dl * 0.4) }, { d: iso(d), region: "Maharashtra", n: dl - Math.round(dl * 0.4) });
    leads.push({ d: iso(d), n: Math.round(s * 0.02) });
    // sentiment on day i reflects demand's latent state 14 days later (+ noise)
    const net = 20 + 10 * (i + 14 < N ? lat[i + 14] : lat[i]) / 0.55 + gauss() * 6;
    const m = 60, pos = Math.round((m * (0.7 + net / 100)) / 2), neg = Math.round((m * (0.7 - net / 100)) / 2);
    mentions.push({ d: iso(d), source: "csv", region: "IN", m, pos, neg, neu: m - pos - neg, themes: null });
  }
  const wk = await analyse({ ...inp, mentions, sessions, dealer, leads, festival: null });
  console.log(`  mode ${wk.maturity.mode} (${wk.maturity.level}) · ${wk.headline?.text}`);
  console.log(`  lags: ${wk.lags.map((l) => `${l.lag}:${l.r}(p${l.p})`).join("  ")} · granger ${JSON.stringify(wk.granger)}`);
  check("weekly mode selected for ≥ 26 weeks of overlap", wk.maturity.mode === "weekly" && wk.maturity.level === "established", wk.maturity);
  check("weekly: planted 2-week lag recovered, p < 0.05", wk.best?.lag === 2 && (wk.best?.p ?? 1) < 0.05, wk.best);
  check("weekly: parametric Granger p reported", !!wk.granger?.parametricValid && wk.granger.p != null, wk.granger);
}

// ── 3. Spike detection ─────────────────────────────────────
console.log("\n# Spikes");
const near = (a: string, b: string, days = 1) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * 864e5;
const neg = rep.spikes.find((s) => s.kind === "negative" && near(s.start, seeded.negativeSpike));
const pos = rep.spikes.find((s) => s.kind === "positive" && near(s.start, seeded.positiveSpike));
console.log("  spikes:", rep.spikes.map((s) => `${s.kind}@${s.start} z${s.z} min${s.minRelPct}`).join(" | "));
check("planted negative spike detected (±1 day)", !!neg, seeded.negativeSpike);
check("planted positive spike detected (±1 day)", !!pos, seeded.positiveSpike);
check("negative spike has an event study with a dip", !!neg?.study && (neg.minRelPct ?? 0) < 0, neg?.minRelPct);
check("negative spike carries example snippets", (neg?.samples.length ?? 0) > 0);
check("no more than 2 spurious spikes", rep.spikes.length <= 4, rep.spikes.length);

// ── 4. False-positive control (independent sentiment, shuffled series) ──
console.log("\n# False-positive control");
const shuffled = (seed: number): Inputs => {
  const r = rng(seed);
  // Independent random walk in net sentiment, same volume profile, no link to demand.
  let lvl = 0;
  const mentions = inp.mentions.map((m) => {
    lvl = 0.7 * lvl + (r() - 0.5) * 12;
    const net = 20 + lvl;
    const pos = Math.round((m.m * (0.68 + net / 100)) / 2), negc = Math.round((m.m * (0.68 - net / 100)) / 2);
    return { ...m, pos, neg: negc, neu: Math.max(0, m.m - pos - negc) };
  });
  return { ...inp, mentions };
};
let fp = 0;
const RUNS = 20;
for (let s = 1; s <= RUNS; s++) {
  const r = await analyse(shuffled(1000 + s), { seed: s });
  if ((r.best?.p ?? 1) < 0.05) fp++;
}
check(`false-positive rate at p<0.05 over ${RUNS} independent series ≤ 15%`, fp / RUNS <= 0.15, `${fp}/${RUNS}`);
// Circularly-shifted real series (breaks alignment, keeps autocorrelation)
const shift = (k: number): Inputs => {
  const ds = [...new Set(inp.mentions.map((m) => m.d))].sort();
  const idx = new Map(ds.map((d, i) => [d, i]));
  return { ...inp, mentions: inp.mentions.map((m) => ({ ...m, d: ds[(idx.get(m.d)! + k) % ds.length] })) };
};
let fpShift = 0;
for (const k of [60, 120, 180, 240]) if (((await analyse(shift(k))).best?.p ?? 1) < 0.05) fpShift++;
check("circularly shifted demo series lose significance (≤ 1 of 4)", fpShift <= 1, `${fpShift}/4`);
const g = grangerF([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((x) => Math.sin(x)), [0, 1, 0, 1, 0, 1, 0, 1, 0, 1], null, 1, 1);
check("grangerF returns finite F on toy data", !!g && isFinite(g.F), g);

// ── 5. Assessment + rules narrative + verifier ─────────────
console.log("\n# Assessment");
check("registered in the catalog", BY_KEY.has("sentiment_demand"));
const params = { from: new Date(Date.now() - 90 * 864e5).toISOString(), to: new Date().toISOString() };
const ar = await computeInternal(tenantId, "sentiment_demand", params);
const narrative = rulesNarrative({ title: "Sentiment → Dealer Demand", result: ar });
const v = verifyNarrative(narrative, ar.facts);
console.log(`  facts ${ar.facts.length} · charts ${ar.charts.length} · confidence ${ar.confidence} · checked ${v.checked} numbers · cited ${v.cited}`);
if (v.unverified) console.log("  unverified:", v.citations.filter((c) => c.type === "unverified"));
check("assessment produced facts + charts", ar.facts.length >= 10 && ar.charts.length >= 3);
check("rules narrative: 0 unverified numbers", v.unverified === 0, v.unverified);
check("rules narrative: no unknown fact refs", v.unknownRefs.length === 0, v.unknownRefs);
check("fact sources: demand facts cite event_rollup:*", ar.facts.some((f) => f.source === "event_rollup:geo_action"));
console.log("  mention fact source:", ar.facts[0].source);

// ── 6. CSV import (model rejected → lexicon; then model labels) ─────
console.log("\n# CSV import");
const today = new Date();
const dstr = (k: number) => new Date(today.getTime() - k * 864e5).toISOString().slice(0, 10);
const csvRows = [
  { date: dstr(3), text: "Bahut bekaar service, range nahi milti", region: "Chennai" },
  { date: dstr(3), text: "Paisa vasool scooter, ekdum mast", region: "Tamil Nadu" },
  { date: dstr(3), text: "Great range, highly recommend", region: "Bengaluru" },
  { date: dstr(4), sentiment: "Negative", region: "Karnataka", reach: "1,200" },
  { date: dstr(4), sentiment: "positive", text: "love it", region: "IN", url: "https://forum.example/t/1" },
  { date: "31/12/2099", text: "future row" },
  { date: "not a date", text: "bad row" },
  { date: dstr(5), sentiment: "meh?", text: "unknown label" },
];
// A dummy key makes runLLM reach the (mocked) OpenRouter endpoint: first it rejects the key → lexicon fallback,
// later it returns labels → the model path. Never a real call.
const hadKey = process.env.OPENROUTER_API_KEY;
process.env.OPENROUTER_API_KEY = "sk-or-test-mock";
const pv = await importMentions(tenantId, ImportSchemaParse({ rows: csvRows, preview: true }));
console.log("  preview:", JSON.stringify({ valid: pv.valid, invalid: pv.invalid, needsScoring: pv.needsScoring, labels: (pv as { labels?: unknown }).labels }));
check("preview: 5 valid, 3 invalid, 3 need scoring", pv.valid === 5 && pv.invalid === 3 && pv.needsScoring === 3);
const noWrite = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from brand_mentions_daily where tenant_id = $1 and source = 'csv'`, [tenantId]));
check("preview writes nothing", noWrite?.n === 0);
llmMode = "reject";
const im = (await importMentions(tenantId, ImportSchemaParse({ rows: csvRows }))) as unknown as ImportOut;
console.log("  import:", JSON.stringify({ scoredBy: im.scoredBy, dayRows: (im as { dayRows?: number }).dayRows, scoring: (im as { scoring?: unknown }).scoring }));
const csvAgg = await tx([tenantId], (q) => q.q<{ d: string; region: string; m: number; p: number; n: number; u: number; reach: number | null }>(`select to_char(date,'YYYY-MM-DD') d, region, mentions m, positive p, negative n, neutral u, reach from brand_mentions_daily where tenant_id = $1 and source = 'csv' order by 1, 2`, [tenantId]));
console.log("  rows:", JSON.stringify(csvAgg));
const tn = csvAgg.find((r) => r.d === dstr(3) && r.region === "Tamil Nadu");
check("lexicon fallback labels (Tamil Nadu: 1 neg + 1 pos)", scoredLexicon(im) && tn?.n === 1 && tn?.p === 1, tn);
check("region normalised (Bengaluru → Karnataka)", csvAgg.some((r) => r.region === "Karnataka" && r.d === dstr(3) && r.p === 1));
check("reach parsed (1,200)", csvAgg.some((r) => r.reach === 1200));
check("counts sum to valid rows", csvAgg.reduce((s, r) => s + r.m, 0) === 5);
// Re-import (replace) must not double count; model path returns labels only.
llmMode = "labels";
const im2 = (await importMentions(tenantId, ImportSchemaParse({ rows: csvRows }))) as unknown as ImportOut;
const csvAgg2 = await tx([tenantId], (q) => q.one<{ m: number }>(`select sum(mentions)::int m from brand_mentions_daily where tenant_id = $1 and source = 'csv'`, [tenantId]));
check("re-import replaces (no double count)", csvAgg2?.m === 5, csvAgg2);
check("model path used when the key works (labels only, counts in code)", im2.scoredBy === "llm" && (im2 as { scoring?: { llm?: { batches?: number } } }).scoring?.llm?.batches === 1, im2.scoredBy);
const tn2 = await tx([tenantId], (q) => q.one<{ p: number; n: number; u: number }>(`select positive p, negative n, neutral u from brand_mentions_daily where tenant_id = $1 and source = 'csv' and region = 'Tamil Nadu'`, [tenantId]));
check("model labels aggregated in code (mock: neg, pos for TN rows)", tn2?.n === 1 && tn2?.p === 1, tn2);
if (hadKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = hadKey;
const csvSamples = await tx([tenantId], (q) => q.q<{ text: string }>(`select text from brand_mention_samples where tenant_id = $1 and source = 'csv'`, [tenantId]));
check("CSV samples stored", csvSamples.length >= 3, csvSamples.length);
// With real (csv) mentions present, demo is excluded and regional scope appears.
const repCsv = await tx([tenantId], async (q) => analyse(await loadInputs(q, tenantId)));
check("real source supersedes demo", !repCsv.demo && repCsv.sourcesUsed.join() === "csv", repCsv.sourcesUsed);
check("tiny CSV → no lag analysis (insufficient)", repCsv.maturity.mode === "none" && repCsv.headline === null, repCsv.maturity);
await tx([tenantId], (q) => q.q(`delete from brand_mentions_daily where tenant_id = $1 and source = 'csv'`, [tenantId]));

// ── 7. DataForSEO parsing + fetch with mocked HTTP ─────────
console.log("\n# DataForSEO (mocked)");
const pt = parsePhraseTrends([{ date: "2026-01-01", total_count: 10, connotation_types: { positive: 0.6, negative: 0.1, neutral: 0.3 } }, { items: [{ date: "2026-01-02", total_count: 20, connotation_types: { positive: 10, negative: 5, neutral: 5 } }] }]);
check("phrase_trends: probabilities scaled to counts", pt[0].pos === 6 && pt[0].neg === 1 && pt[0].neu === 3, pt[0]);
check("phrase_trends: nested items + counts", pt[1].pos === 10 && pt[1].neg === 5 && pt[1].neu === 5, pt[1]);
const ps = parseSearch([{ items: [{ url: "https://a.example/x", content_info: { snippet: "bad range", date_published: "2026-01-03 10:00:00 +00:00", connotation_types: { positive: 0.1, negative: 0.7, neutral: 0.2 } } }, { content_info: { snippet: "kitchen", date_published: "2026-01-03" } }] }], ["kitchen"]);
check("search: labels by max connotation + exclude terms", ps.length === 1 && ps[0].sentiment === "negative" && ps[0].date === "2026-01-03", ps);
check("apify item mapping", mapItem({ publishedAtDate: "2026-02-01T10:00:00Z", text: "Service was slow", stars: 2, city: "Pune", url: "https://maps.example/r/1" }).region === "Maharashtra");
process.env.DATAFORSEO_LOGIN ??= "test@example.com";
process.env.DATAFORSEO_PASSWORD ??= "test-password";
await tx([tenantId], (q) => saveConfig(q, tenantId, ConfigSchema.parse({ brandTerms: ["Voltra"], excludeTerms: ["kitchen"] })));
const cfg = (await tx([tenantId], (q) => getConfig(q, tenantId))).config;
const before = calls.length;
const fd = await fetchDataForSEO(tenantId, cfg);
console.log("  fetch:", JSON.stringify({ rows: fd.rows, samples: fd.samples, cost: fd.costUsd, status: fd.status, backfill: fd.backfill, from: fd.from, to: fd.to }));
check("DFS: one phrase_trends + one search call", calls.slice(before).filter((u) => u.includes("dataforseo")).length === 2);
check("DFS: 52-week backfill stored (~364 days)", fd.backfill && fd.rows >= 360, fd.rows);
check("DFS: cost recorded", Math.abs(fd.costUsd - 0.07) < 1e-9, fd.costUsd);
check("DFS: excluded snippet dropped, 2 samples", fd.samples === 2, fd.samples);
const dfsSample = await tx([tenantId], (q) => q.one<{ text: string; domain: string }>(`select text, domain from brand_mention_samples where tenant_id = $1 and source = 'dataforseo_content' and sentiment = 'negative'`, [tenantId]));
check("DFS: stored snippet is scrubbed of phone/e-mail", !!dfsSample && !/9876543210|a@b\.com/.test(dfsSample.text), dfsSample);
const run = await tx([tenantId], (q) => q.one<{ cost_usd: number; status: string }>(`select cost_usd, status from sentiment_runs where tenant_id = $1 and source = 'dataforseo_content' order by started_at desc limit 1`, [tenantId]));
check("DFS: run row ok with cost", run?.status === "ok" && Math.abs(run.cost_usd - 0.07) < 1e-9, run);
const repDfs = await tx([tenantId], async (q) => analyse(await loadInputs(q, tenantId)));
check("DFS supersedes demo in the engine", repDfs.sourcesUsed.join() === "dataforseo_content" && !repDfs.demo, repDfs.sourcesUsed);
const arDfs = await computeInternal(tenantId, "sentiment_demand", params);
check("DFS mention facts cite dataforseo:content_analysis/phrase_trends", arDfs.facts[0].source === "dataforseo:content_analysis/phrase_trends", arDfs.facts[0].source);
const v2 = verifyNarrative(rulesNarrative({ title: "x", result: arDfs }), arDfs.facts);
check("DFS assessment rules narrative: 0 unverified", v2.unverified === 0, v2.citations.filter((c) => c.type === "unverified"));

// Clean up to the demo state.
await tx([tenantId], async (q) => {
  await q.q(`delete from brand_mentions_daily where tenant_id = $1 and source <> 'demo'`, [tenantId]);
  await q.q(`delete from brand_mention_samples where tenant_id = $1 and source <> 'demo'`, [tenantId]);
  await q.q(`update tenants set settings = settings - 'sentiment' where id = $1`, [tenantId]);
});
globalThis.fetch = realFetch;

console.log(`\n${fails ? `${fails} FAILED` : "ALL PASSED"}`);
process.exit(fails ? 1 : 0);

type ImportOut = { scoredBy?: string; dayRows?: number; scoring?: { llm?: { batches?: number } | null } | null };
function ImportSchemaParse(x: { rows: Record<string, unknown>[]; preview?: boolean }) {
  return { rows: x.rows as never, preview: !!x.preview, mode: "replace" as const, source: "csv" as const };
}
function scoredLexicon(r: { scoredBy?: string }) {
  return r.scoredBy === "lexicon";
}
