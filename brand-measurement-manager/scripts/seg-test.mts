// Slice C2 — segments & nurture, against a scratch database (no model, no provider, no network).
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/seg-test.mts
import { checkPack, done, ok, setUp } from "./_c2.mts";
import { tx } from "@/server/db";
import { fitJob, runFit, scopeFor, startFit } from "@/server/measure/segments/fit";
import { renameSegment, segmentBoard, storedFit, summary } from "@/server/measure/segments";
import { learningsOf, nurtureProgramme } from "@/server/measure/segments/nurture";
import { segmentFacts } from "@/server/measure/segments/facts";
import { seedSegmentsDemo } from "@/server/measure/segments/demo";

const T0 = Date.now();
const { tenantId, campaignId } = await setUp();
const s = await scopeFor(tenantId, campaignId);
ok(s.period.from === "2026-06-01" && s.period.to === "2026-11-30", "the brief window is the last six full months", `${s.period.from} → ${s.period.to}`);

// GA4's new/returning breakdown belongs to another slice's seeder: a few rows by hand to exercise the learning
await tx([tenantId], (q) => q.q(
  `insert into ga4_demo (tenant_id, source, month, dim, val, sessions, users, new_users, key_events)
   select $1, 'test', m::date, 'new_returning', v, s, s * 0.8, 0, k from (values
     ('2026-06-01','new',100000,1700),('2026-06-01','returning',50000,1800),('2026-09-01','new',110000,1900),('2026-09-01','returning',52000,1900)) x(m, v, s, k)`, [tenantId]));

// 1. before any fit: the board states the depth and the gap, and invents nothing
const b0 = await segmentBoard(s, true);
ok(!b0.fitted && b0.result === null && b0.depth.level === "cell" && b0.depth.users === 0, "no fit yet: the board says so", b0.depth.note.slice(0, 80));
ok(b0.gaps.some((g) => g.includes("not been fitted")), "the gap tells the user to fit the segments");

// 2. the fit, as the page starts it: a background job with a live log
let t0 = Date.now();
const job = await startFit(s);
ok(job.status === "running", "POST starts a job");
for (;;) {
  const j = await fitJob(s);
  if (j && j.status !== "running") break;
  if (Date.now() - t0 > 180_000) break;
  await new Promise((r) => setTimeout(r, 400));
}
const j1 = await fitJob(s);
const secs = (Date.now() - t0) / 1000;
ok(j1?.status === "done", "the fit job finishes", `${j1?.status}${j1?.error ? ` · ${j1.error}` : ""} · ${secs.toFixed(1)} s`);
ok(secs < 60, "the fit runs in under 60 s on the demo", `${secs.toFixed(1)} s`);
ok((j1?.log?.length ?? 0) >= 4 && j1!.log.every((l) => !/tensorflow|Warning/i.test(l)), "the job log is a readable work log", `${j1?.log?.length} lines · last: ${j1?.log?.[j1.log.length - 1]}`);
console.log(j1?.log.map((l) => `        | ${l}`).join("\n"));

const st = (await storedFit(s))!;
const r = st.result;
const total = (await tx([tenantId], (q) => q.one<{ n: number }>(`select sum(sessions)::float8 n from ga4_rows where tenant_id = $1 and date between $2 and $3`, [tenantId, s.period.from, s.period.to])))!.n;
ok(r.fitted && r.segments.length >= 3, "at least three segments", `${r.segments.length} · ${r.level} level`);
ok(r.segments.reduce((t, g) => t + g.size, 0) === total, "segment sizes sum to the period's sessions exactly", `${total}`);
ok(/K-means/.test(r.method) && /silhouette \d\.\d\d/.test(r.method) && /stability \d\.\d\d/.test(r.method), "the method names what ran, with silhouette and stability", r.method);
const c = r.compared!;
ok(c.baseline.silhouette != null && c.baseline.stability != null && (c.autoencoder != null || !!c.fallback), "baseline against autoencoder is reported, or the fallback reason is",
  c.autoencoder ? `baseline k=${c.baseline.k} sil ${c.baseline.silhouette?.toFixed(3)} stab ${c.baseline.stability?.toFixed(2)} · autoencoder k=${c.autoencoder.k} sil ${c.autoencoder.silhouette?.toFixed(3)} stab ${c.autoencoder.stability?.toFixed(2)} · held-out MSE ${c.autoencoder.heldout_mse?.toFixed(3)} vs PCA ${c.autoencoder.pca_heldout_mse?.toFixed(3)} → ${c.chosen}` : String(c.fallback));
ok(c.autoencoder == null || (c.autoencoder.params ?? 1e9) < 5000, "the autoencoder is small", `${c.autoencoder?.params} parameters, ${c.autoencoder?.epochs} epochs`);
ok(r.segments.every((g) => g.draft_name && g.name && ["high_intent", "warming", "cold", "at_risk"].includes(g.tier) && g.key_event_low! <= g.key_event_rate! && g.key_event_rate! <= g.key_event_high!), "every segment has a draft name, a tier and a rate inside its interval",
  r.segments.map((g) => `${g.name} [${g.tier}] ${(g.share! * 100).toFixed(1)}% · ${(g.key_event_rate! * 100).toFixed(2)}%`).join(" | "));
ok(new Set(r.segments.map((g) => g.tier)).size >= 2 && r.segments.some((g) => g.tier === "high_intent"), "the tiers differ and one segment is high intent");
ok(!!r.trend && r.segments.every((g) => g.trend && g.trend.share_before != null), "movement against the comparison period is attached to every segment");
ok((r.map?.points.length ?? 0) > 50 && r.map!.centroids.length === r.segments.length, "the 2-d map has points and one centroid per segment", `${r.map?.points.length} points · ${r.map?.method}`);
const pr = r.propensity!;
ok(pr && (pr.shown ? (pr.auc[pr.chosen!] ?? 0) >= 0.7 : /AUC|Too little/.test(pr.reason)), "propensity is shown only above the AUC gate, else the honest reason", `${pr.shown ? "shown" : "hidden"} · ${pr.method} · ${pr.reason}`);
const ml = await tx([tenantId], (q) => q.one<{ n: number; path: string | null }>(`select count(*)::int n, max(path) path from ml_models where campaign_id = $1 and kind = 'segments'`, [campaignId]));
ok(ml!.n === 1 && !!ml!.path && (await import("node:fs")).existsSync(ml!.path!), "the model is persisted (joblib) and registered in ml_models", ml!.path ?? "");

// 3. deterministic: the same seed gives the same assignments
t0 = Date.now();
await runFit(s);
const r2 = (await storedFit(s))!.result;
ok(r2.assignments!.hash === r.assignments!.hash && r2.method === r.method, "a second run gives the same assignments", `${r.assignments!.hash} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// 4. learnings, nurture, rename
const L = await learningsOf(s);
ok(L.learnings.length >= 4 && L.learnings.every((l) => l.evidence.length && l.sample && l.confidence), "learnings pass their gates and carry evidence, sample and confidence", L.learnings.map((l) => l.title).join(" | "));
ok(L.learnings.some((l) => l.id === "nur.returning"), "the new/returning learning is drawn from ga4_demo when its rows exist");
ok(!!L.gates && L.skipped.length > 0, "comparisons that fail the gate are held back, with the reason", `${L.skipped.length} held back`);
const N = (await nurtureProgramme(s)).nurture!;
ok(N.cards.length === r.segments.length && N.cards.every((k) => k.next_best_action && k.channel_label && k.message_angle && k.cadence && k.goal && k.leading_indicator && k.audience_definition.length > 40), "one nurture card per segment, complete");
ok(N.calendar.length === 7 && N.triggers.length >= 4 && N.stages.length >= 2, "always-on calendar, re-evaluation triggers and funnel stages", N.stages.map((x) => `${x.label}: ${x.segments.length}`).join(" · "));
const seg = (await storedFit(s))!.result.segments[0];
const renamed = await renameSegment(tenantId, seg.id!, "Organic brand loyalists");
const after = (await storedFit(s))!.result;
ok(renamed?.name === "Organic brand loyalists" && after.segments[0].name === "Organic brand loyalists" && after.segments[0].draft_name === seg.draft_name, "a segment can be renamed; the draft name is kept");
ok(after.nurture!.cards[0].name === "Organic brand loyalists" && !JSON.stringify(after.nurture).includes(seg.draft_name), "the new name is used across the nurture programme");
await runFit(s);
ok((await storedFit(s))!.result.segments.find((g) => g.key === seg.key)?.name === "Organic brand loyalists", "the name survives a refit");

// 5. facts for the insight council, and the overview summary
const pack = await segmentFacts(s);
checkPack(pack, "segmentFacts");
ok(pack.facts.some((f) => f.id.startsWith("seg.")) && pack.facts.some((f) => f.id.startsWith("nur.")), "ids are seg.* and nur.*");
const sum = await summary(s);
ok(sum.items.length >= 4 && sum.items.length <= 6 && sum.items[0].delta.now === after.segments.length, "summary(s) returns 4–6 headline deltas", sum.items.map((i) => `${i.label}: ${i.delta.now?.toFixed?.(3)}`).join(" · "));

// 6. BMM_NO_TF=1 forces the baseline path
process.env.BMM_NO_TF = "1";
const s90 = await scopeFor(tenantId, campaignId, { from: "2026-09-01", to: "2026-11-30" });
await runFit(s90, () => {}, { fast: true });
delete process.env.BMM_NO_TF;
const r90 = (await storedFit(s90))!.result;
ok(r90.fitted && r90.compared!.chosen === "baseline" && r90.compared!.autoencoder === null && /switched off/.test(r90.compared!.fallback ?? ""), "BMM_NO_TF=1 → the k-means baseline, and it says why", r90.compared!.fallback ?? "");

// 7. a period with no data: a gap, not an error and not zeros
const sEmpty = await scopeFor(tenantId, campaignId, { from: "2024-01-01", to: "2024-01-31" });
const fe = await runFit(sEmpty);
const be = await segmentBoard(sEmpty);
ok(!fe.fitted && be.result?.segments.length === 0 && be.gaps.some((g) => g.includes("no GA4 data")), "an empty period returns the gap naming the dates available", be.gaps[0]);
const pe = await segmentFacts(sEmpty);
ok(pe.facts.length === 0 && pe.gaps.length > 0, "no facts are invented for an empty period");

// 8. the demo seeder
t0 = Date.now();
await seedSegmentsDemo(tenantId, campaignId);
ok((await segmentBoard(s)).fitted, "seedSegmentsDemo leaves a fitted board for the brief window", `${((Date.now() - t0) / 1000).toFixed(1)} s (fast mode)`);

done(T0);
