/**
 * Festival Timing test. Run against a COPY of the template DB (never the template itself):
 *   cp -R $TEMPLATE $SCRATCH/festival-db
 *   AUDIENCE_DATA_DIR=$SCRATCH/festival-db node --conditions=react-server --import tsx scripts/festival-test.mts
 * Covers: reference seeding, CRUD, CSV import, Calendarific import (mocked fetch), event studies on the demo
 * brand (Onam/Kerala, Ganesh/Maharashtra), natural-control DiD, planted-effect recovery and false-positive
 * control on synthetic series, covariates, playbook + CSV, and the festival_timing assessment with the
 * rule-based narrative through the number verifier (0 unverified).
 */
import crypto from "node:crypto";
import { sys, tx } from "@/server/db";
import { REFERENCE_EVENTS } from "@/lib/calendar-reference";
import { putCredential } from "@/server/vault";
import { ApiError } from "@/server/http";
import { bulkEnable, createEvent, deleteEvent, importCsv, listEvents, resetReference, updateEvent } from "@/server/calendar/store";
import { importCalendarific } from "@/server/calendar/calendarific";
import { analyze, analyzeQ, getAnalysis, covariatesFrom, festivalCovariates, findStudy, studyPseudo, type SeriesData } from "@/server/calendar/engine";
import { buildPlaybook, overviewFrom, playbookCsv } from "@/server/calendar/playbook";
import { addDays, diso, dnum, dow } from "@/server/calendar/dates";
import { METRICS, familyOf, type CalendarEvent, type Metric } from "@/server/calendar/types";
import { computeInternal, BY_KEY } from "@/server/assessments/registry";
import { rulesNarrative } from "@/server/research/narrate";
import { verifyNarrative } from "@/server/research/verify";
import { FactSchema } from "@/server/research/schemas";
import { keywordRoute } from "@/server/research/route-question";
import { rng } from "@/server/assessments/stats";

process.env.HOME = "/nonexistent-home-for-tests"; // no model keys → rules path
for (const k of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]) delete process.env[k];

let failures = 0;
let checks = 0;
const ok = (cond: unknown, msg: string) => {
  checks++;
  if (!cond) { failures++; console.log(`   ✗ ${msg}`); }
};
const section = (s: string) => console.log(`\n▸ ${s}`);

const t = (await sys<{ id: string }>("select id from tenants order by created_at limit 1"))[0].id;
const AS_OF = "2026-09-19";

// ── 1. Reference seeding ───────────────────────────────────────────────
section("Reference seeding");
await tx([t], (q) => q.q(`delete from calendar_events where tenant_id = $1`, [t]));
await tx([t], (q) => q.q(`delete from calendar_state where tenant_id = $1`, [t]));
let evs = await tx([t], (q) => listEvents(q, t));
ok(evs.length === REFERENCE_EVENTS.length, `seeded ${evs.length} = ${REFERENCE_EVENTS.length} reference events`);
ok(evs.every((e) => e.source === "reference" && !e.verified && e.enabled), "reference rows are source=reference, unverified, enabled");
ok(evs.find((e) => e.key === "onam-2026")?.regions.join() === "Kerala", "Onam 2026 → Kerala");
evs = await tx([t], (q) => listEvents(q, t));
ok(evs.length === REFERENCE_EVENTS.length, "second read does not duplicate");
const otherTenant = crypto.randomUUID();
const leak = await tx([otherTenant], (q) => q.q<{ n: number }>(`select count(*)::int n from calendar_events`));
ok(leak[0].n === 0, "RLS: another tenant sees 0 calendar rows");
console.log(`   ${evs.length} events seeded`);

// ── 2. CRUD ────────────────────────────────────────────────────────────
section("CRUD");
const created = await tx([t], (q) => createEvent(q, t, { name: "Festive exchange offer", start: "2026-10-01", end: "2026-10-31", regions: ["tamil nadu", "Maharashtra"], kind: "sale", purchase: true, verified: true, enabled: true, note: "test" }));
ok(created && created.key === "festive-exchange-offer-2026", `key generated (${created?.key})`);
ok(created?.regions.includes("Tamil Nadu"), "region spelling normalised");
const dup = await tx([t], (q) => createEvent(q, t, { name: "Festive exchange offer", start: "2026-10-05", end: "2026-10-06", regions: ["ALL"], kind: "sale", purchase: true, verified: true, enabled: true }));
ok(dup && dup.key === "festive-exchange-offer-2026-2", `duplicate name gets a unique key (${dup?.key})`);
const onam = evs.find((e) => e.key === "onam-2026")!;
const upd = await tx([t], (q) => updateEvent(q, t, onam.id, { start: "2026-08-17", end: "2026-08-26" }));
ok(upd?.verified === true, "editing a reference event's dates marks it verified");
let threw = false;
try { await tx([t], (q) => updateEvent(q, t, onam.id, { end: "2026-08-01" })); } catch (e) { threw = e instanceof RangeError; }
ok(threw, "end before start rejected");
const n = await tx([t], (q) => bulkEnable(q, t, [created!.id, dup!.id], false));
ok(n === 2, "bulk disable 2");
const del = await tx([t], (q) => deleteEvent(q, t, dup!.id));
ok(del?.key === dup!.key, "delete returns key");
const r1 = await tx([t], (q) => resetReference(q, t, "missing"));
ok(r1.restored === 0, "reset 'missing' re-adds nothing when nothing is missing");
await tx([t], (q) => q.q(`delete from calendar_events where tenant_id = $1 and key = 'holi-2026'`, [t]));
const r2 = await tx([t], (q) => resetReference(q, t, "missing"));
ok(r2.restored === 1, "reset 'missing' re-adds a deleted reference event");
const r3 = await tx([t], (q) => resetReference(q, t, "restore"));
ok(r3.restored === REFERENCE_EVENTS.length, "reset 'restore' rewrites every reference event");
evs = await tx([t], (q) => listEvents(q, t));
ok(evs.find((e) => e.key === "onam-2026")?.verified === false, "restore puts reference rows back to unverified");
await tx([t], (q) => deleteEvent(q, t, created!.id));

// ── 3. CSV import ──────────────────────────────────────────────────────
section("CSV import");
const csv = `name,start,end,regions,kind,purchase,note
Diwali mega sale,2026-10-25,2026-11-10,ALL,sale,yes,"Exchange bonus, finance offers"
State EV subsidy revision,01/12/2026,,Maharashtra;Gujarat,subsidy,yes,
Bonalu,2026-07-12,2026-08-02,Telangana,festival,no,
Bad kind,2026-01-01,2026-01-02,Kerala,party,no,
Bad date,2026-02-30,,Kerala,festival,no,
`;
const ci = await tx([t], (q) => importCsv(q, t, csv));
ok(ci.imported === 3, `3 rows imported (${ci.imported})`);
ok(ci.errors.length === 2 && ci.errors.some((e) => e.line === 5) && ci.errors.some((e) => e.line === 6), `2 row errors with line numbers (${JSON.stringify(ci.errors)})`);
const ci2 = await tx([t], (q) => importCsv(q, t, csv));
ok(ci2.updated === 3 && ci2.imported === 0, "re-import upserts by key");
const ciBad = await tx([t], (q) => importCsv(q, t, "foo,bar\n1,2"));
ok(ciBad.errors[0]?.message.includes("Missing column"), "missing header reported");
evs = await tx([t], (q) => listEvents(q, t));
const sub = evs.find((e) => e.name === "State EV subsidy revision");
ok(sub?.start === "2026-12-01" && sub.end === "2026-12-01" && sub.regions.join() === "Maharashtra,Gujarat" && sub.source === "csv", "DD/MM/YYYY, blank end, ; regions");
// keep the CSV events out of the analysis below
await tx([t], (q) => q.q(`delete from calendar_events where tenant_id = $1 and source = 'csv'`, [t]));

// ── 4. Calendarific import (mocked fetch) ──────────────────────────────
section("Calendarific import (mocked)");
const calls: string[] = [];
const mockBody = {
  meta: { code: 200 },
  response: {
    holidays: [
      { name: "Diwali/Deepavali", date: { iso: "2026-11-08" }, type: ["Gazetted Holiday"], states: "All" },
      { name: "Dussehra", date: { iso: "2026-10-21" }, type: ["Gazetted Holiday"], states: "All" },
      { name: "Bonalu", date: { iso: "2026-07-20" }, type: ["Local holiday"], states: [{ abbrev: "TG", name: "Telangana", iso: "IN-TG" }] },
      { name: "Makar Sankranti", date: { iso: "2027-01-14T00:00:00+05:30" }, type: ["Restricted Holiday"], states: [{ iso: "IN-KA", name: "Karnataka" }, { iso: "IN-AP", name: "Andhra Pradesh" }] },
      { name: "Some Observance", date: { iso: "2026-06-05" }, type: ["Observance"], states: "All" },
    ],
  },
};
const mockFetch = (async (url: string | URL) => {
  calls.push(String(url));
  return new Response(JSON.stringify(mockBody), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
let missing = false;
await tx([t], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = 'calendarific'`, [t]));
try { await importCalendarific(t, 2026, mockFetch); } catch (e) { missing = e instanceof ApiError && e.status === 400 && /Credentials/.test(e.hint ?? ""); }
ok(missing, "missing credential → 400 with a Settings → Credentials hint");
try {
  await tx([t], (q) => putCredential(q, t, "calendarific", { api_key: "test-key-123" }));
} catch {
  // The template's vault key isn't in this copy: reset this copy's vault so a new key can be issued.
  await tx([t], async (q) => { await q.q(`delete from credentials where tenant_id = $1`, [t]); await q.q(`delete from vault_keys where tenant_id = $1`, [t]); });
  await tx([t], (q) => putCredential(q, t, "calendarific", { api_key: "test-key-123" }));
}
const imp = await importCalendarific(t, 2026, mockFetch);
ok(calls[calls.length - 1].includes("country=IN") && calls[calls.length - 1].includes("year=2026") && calls[calls.length - 1].includes("api_key=test-key-123"), "request carries key, country=IN and year");
ok(imp.fetched === 5, "5 holidays fetched");
ok(imp.confirmed === 2, `Diwali and Makar Sankranti matched reference dates → confirmed (${imp.confirmed})`);
ok(imp.conflicts?.length === 1 && imp.conflicts[0].theirs === "2026-10-21", `Dussehra date disagreement listed (${JSON.stringify(imp.conflicts)})`);
ok(imp.imported === 1, `Bonalu imported, observance skipped, matches not duplicated (${imp.imported})`);
evs = await tx([t], (q) => listEvents(q, t));
const bon = evs.find((e) => e.key === "bonalu-2026-07-20");
ok(bon && bon.regions.join() === "Telangana" && !bon.enabled && bon.source === "calendarific", "state holiday keeps its state; non-purchase imported disabled");
ok(evs.find((e) => e.key === "pongal-2027")?.verified === true, "Pongal / Makar Sankranti 2027 confirmed (ISO date with a time part trimmed)");
ok(!evs.some((e) => e.name === "Makar Sankranti"), "a confirmed holiday is not imported twice");
ok(evs.find((e) => e.key === "diwali-2026")?.verified === true, "reference Diwali now verified");
const failFetch = (async () => new Response(JSON.stringify({ meta: { code: 401, error_detail: "Unauthorized" } }), { status: 401 })) as unknown as typeof fetch;
let upstream = false;
try { await importCalendarific(t, 2026, failFetch); } catch (e) { upstream = e instanceof ApiError && e.status === 502 && /invalid/i.test(e.hint ?? ""); }
ok(upstream, "401 from Calendarific → 502 with a key hint");
await tx([t], (q) => q.q(`delete from calendar_events where tenant_id = $1 and source = 'calendarific'`, [t]));
await tx([t], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = 'calendarific'`, [t]));

// ── 5. Event studies on the demo brand ─────────────────────────────────
section("Event studies on the demo brand");
const t0 = Date.now();
const { analysis, events, data } = await tx([t], (q) => analyzeQ(q, t, AS_OF));
console.log(`   ${analysis.days} days (${analysis.dataFrom} → ${analysis.dataTo}), ${analysis.counts.studies} studies (${analysis.counts.measured} measured, ${analysis.counts.withheld} withheld) in ${Date.now() - t0} ms`);
ok(analysis.days >= 50, "≥50 days of data");
const onamK = findStudy(analysis, "onam", "Kerala");
const ganM = findStudy(analysis, "ganesh-2026", "Maharashtra");
ok(onamK && ganM, "Onam/Kerala and Ganesh/Maharashtra studies exist");
for (const s of [onamK, ganM]) {
  if (!s) continue;
  ok(s.instances.length >= 1 && s.instances[0].coverage > 0, `${s.name}/${s.region}: instance with coverage`);
  ok(METRICS.every((m) => s.metrics[m].metric === m && (s.metrics[m].status === "ok" ? s.metrics[m].curve.length === 57 : !!s.metrics[m].reason)), `${s.name}/${s.region}: each metric has a 57-day curve or a withheld reason`);
  ok(["insufficient", "thin", "usable", "solid"].includes(s.maturity) && s.maturityWhy.length > 5, `${s.name}/${s.region}: maturity ${s.maturity}`);
  for (const m of METRICS) for (const l of Object.values(s.metrics[m].phases)) ok(l && l.lo <= l.lift + 1e-9 && l.lift <= l.hi + 1e-9 && isFinite(l.lift), `${s.name}/${s.region}/${m}: lo ≤ lift ≤ hi`);
  console.log(`   ${s.name} / ${s.region}: ${s.method}${s.controls.length ? ` vs ${s.controls.join(", ")}` : ""} · ${s.maturity} — ${s.maturityWhy}`);
  const r = s.metrics[s.researchMetric];
  if (r.phases.ramp) console.log(`     ${s.researchMetric} 21–1 d before: ${r.phases.ramp.lift}% [${r.phases.ramp.lo}, ${r.phases.ramp.hi}] · lead time ${s.researchLeadDays ?? "not detected"}`);
  else console.log(`     ${s.researchMetric}: ${r.reason}`);
}
ok(onamK?.method === "did" && onamK.controls.length > 0 && !onamK.controls.includes("Kerala"), `Onam/Kerala uses natural-control DiD (${onamK?.controls.join(", ")})`);
ok(ganM && ganM.controls.every((c) => !["Karnataka", "Telangana", "Gujarat", "Goa", "Maharashtra"].includes(c)), "Ganesh controls exclude celebrating regions");
ok(ganM && ganM.controls.length > 0, `Ganesh/Maharashtra has natural controls (${ganM?.controls.join(", ")})`);
const dus = analysis.studies.find((s) => s.family === "dussehra");
ok(!dus || (dus.method === "baseline" && dus.controls.length === 0), "national event → baseline method, no controls");
ok(analysis.studies.filter((s) => s.maturity === "insufficient").every((s) => s.researchLeadDays == null), "withheld studies never report a lead time");
for (const w of analysis.wedding) console.log(`   wedding ${w.region}: ${w.seasonDays} season / ${w.offDays} off days · leads ${w.metrics.leads?.status === "ok" ? `${w.metrics.leads.ratio}× (DiD ${w.metrics.leads.didRatio}×)` : w.metrics.leads?.reason}`);

const g1 = await getAnalysis(t, { asOf: AS_OF });
const g2 = await getAnalysis(t, { asOf: AS_OF });
ok(g1 === g2 && g1.analysis.counts.studies === analysis.counts.studies, "getAnalysis caches until the calendar or data change");
await tx([t], (q) => bulkEnable(q, t, [evs.find((e) => e.key === "holi-2026")!.id], false));
const g3 = await getAnalysis(t, { asOf: AS_OF });
ok(g3 !== g1, "a calendar edit invalidates the cache");
await tx([t], (q) => bulkEnable(q, t, [evs.find((e) => e.key === "holi-2026")!.id], true));

// Pseudo events on the demo brand (random dates, regions without the uplift test): how often "significant"?
let sig = 0, lead = 0, tried = 0;
const rr = rng(7);
const regs = ["Tamil Nadu", "Telangana", "Delhi", "Gujarat", "Madhya Pradesh", "Kerala", "West Bengal", "Uttar Pradesh", "Rajasthan"];
// Only dates whose −42…+14 window is clear of every enabled event touching the region (incl. wedding seasons):
// a pseudo-event inside a real festival season would rightly show that season's lift.
const clear = (start: string, region: string) => events.every((e) => !e.enabled || !(e.regions.includes("ALL") || e.regions.includes(region)) || dnum(e.end) + 7 < dnum(start) - 42 || dnum(e.start) - 21 > dnum(start) + 14);
for (let i = 0, draws = 0; i < 40 && draws < 2000; draws++) {
  const start = diso(dnum(analysis.dataFrom!) + 14 + Math.floor(rr() * (analysis.days - 14)));
  const region = regs[Math.floor(rr() * regs.length)];
  if (!clear(start, region)) continue;
  i++;
  const s = studyPseudo(data, events, { key: `pseudo-${i}-2026`, start, regions: [region] }, region);
  if (!s || s.maturity === "insufficient") continue;
  tried++;
  const ramp = s.metrics[s.researchMetric].phases.ramp;
  if (ramp?.significant) sig++;
  if (s.researchLeadDays != null) lead++;
}
console.log(`   demo pseudo-events on festival-free dates: ${tried} measurable, ${sig} with a 'significant' ramp, ${lead} with a lead time`);
ok(tried === 0 || lead / tried <= 0.25, `demo pseudo-events rarely yield a lead time (${lead}/${tried})`);

// ── 6. Planted-effect recovery + false-positive control (synthetic) ────
section("Synthetic: planted effect recovery and false-positive control");
function poisson(lam: number, u: () => number) {
  if (lam > 60) { // normal approximation
    const z = Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
    return Math.max(0, Math.round(lam + Math.sqrt(lam) * z));
  }
  const L = Math.exp(-lam);
  let k = 0, p = 1;
  do { k++; p *= u(); } while (p > L);
  return k - 1;
}
function synth(opts: { days: number; from: string; effect?: { region: string; starts: string[]; leadDays: number; lift: number }; seed: number }): SeriesData {
  const u = rng(opts.seed);
  const from = dnum(opts.from);
  const regions = ["Alpha", "Beta", "Gamma", "Delta"];
  const base: Record<Metric, number> = { sessions: 90, engaged: 50, research: 30, intent: 20, leads: 4, deals: 1.2 };
  const wk = [0.85, 1.05, 1.05, 1.0, 1.0, 1.0, 0.95];
  const y = new Map<string, Record<Metric, Float64Array>>();
  for (const [ri, r] of regions.entries()) {
    const rec = Object.fromEntries(METRICS.map((m) => [m, new Float64Array(opts.days)])) as Record<Metric, Float64Array>;
    const scale = [1.4, 1, 0.9, 0.8][ri];
    for (let i = 0; i < opts.days; i++) {
      const d = from + i;
      const trend = 1 + 0.35 * (i / opts.days) + 0.08 * Math.sin((2 * Math.PI * i) / 91); // growth + a slow wave shared by all regions
      let eff = 1;
      if (opts.effect && opts.effect.region === r) {
        for (const s of opts.effect.starts) {
          const k = d - dnum(s);
          if (k >= -opts.effect.leadDays && k <= 2) eff = Math.max(eff, 1 + opts.effect.lift * Math.min(1, (k + opts.effect.leadDays) / (opts.effect.leadDays * 0.6)));
        }
      }
      for (const m of METRICS) {
        const e = m === "sessions" || m === "engaged" ? 1 + (eff - 1) * 0.5 : eff;
        rec[m][i] = poisson(base[m] * scale * trend * wk[dow(d)] * e * (0.9 + 0.2 * u()), u);
      }
    }
    y.set(r, rec);
  }
  const w = Object.fromEntries(METRICS.map((m) => [m, Float64Array.from({ length: opts.days }, (_, i) => wk[dow(from + i)] / (wk.reduce((a, b) => a + b, 0) / 7))])) as Record<Metric, Float64Array>;
  return { from, n: opts.days, regions: regions.map((r) => ({ region: r, sessions: Math.round(y.get(r)!.sessions.reduce((a, b) => a + b, 0)) })), y, w };
}
const ev = (key: string, start: string, end: string, regions: string[], kind: CalendarEvent["kind"] = "festival"): CalendarEvent =>
  ({ id: key, key, name: familyOf(key), start, end, regions, kind, purchase: true, source: "custom", verified: true, enabled: true, note: null, updatedAt: "" });
const fest = [ev("testfest-2025", "2025-10-20", "2025-10-22", ["Alpha"]), ev("testfest-2026", "2026-11-08", "2026-11-10", ["Alpha"])];
const planted = synth({ days: 560, from: "2025-06-01", seed: 11, effect: { region: "Alpha", starts: ["2025-10-20", "2026-11-08"], leadDays: 18, lift: 0.6 } });
const A = analyze(planted, fest, "2026-12-15");
const sA = findStudy(A, "testfest", "Alpha");
console.log(`   planted 18-day ramp → measured lead ${sA?.researchLeadDays} d, peak ${sA?.researchPeakDaysBefore} d before, ramp ${sA?.metrics.research.phases.ramp?.lift}% [${sA?.metrics.research.phases.ramp?.lo}, ${sA?.metrics.research.phases.ramp?.hi}], ${sA?.method} vs ${sA?.controls.join(", ")}, ${sA?.maturity}`);
ok(sA?.method === "did" && sA.controls.length === 3, "planted: DiD against the three non-celebrating regions");
ok(sA?.instances.length === 2 && sA.maturity === "solid", "planted: two years pooled → solid");
ok(sA?.metrics.research.phases.ramp?.significant && sA.metrics.research.phases.ramp.lo > 0, "planted: ramp lift significant");
ok(sA?.researchLeadDays != null && Math.abs(sA.researchLeadDays - 18) <= 5, `planted: lead time ≈ 18 days (got ${sA?.researchLeadDays})`);
ok(sA?.metrics.research.phases.early && Math.abs(sA.metrics.research.phases.early.lift) < 15, "planted: no lift 42–22 days before");

// False positives: the same machinery on 60 random pseudo-events in data with no planted effect.
const nullData = synth({ days: 560, from: "2025-06-01", seed: 99 });
const ur = rng(3);
let fpSig = 0, fpLead = 0, fpN = 0;
for (let i = 0; i < 60; i++) {
  const start = diso(nullData.from + 60 + Math.floor(ur() * (nullData.n - 120)));
  const region = ["Alpha", "Beta", "Gamma", "Delta"][i % 4];
  const s = studyPseudo(nullData, [], { key: `null-${i}-2026`, start, regions: [region] }, region);
  if (!s || s.maturity === "insufficient") continue;
  fpN++;
  if (s.metrics.research.phases.ramp?.significant) fpSig++;
  if (s.researchLeadDays != null) fpLead++;
}
console.log(`   null data: ${fpN} pseudo-events, ${fpSig} significant ramps (${Math.round((100 * fpSig) / Math.max(1, fpN))}%), ${fpLead} lead times`);
ok(fpN >= 50, "most pseudo-events measurable");
ok(fpSig / fpN <= 0.12, `false-positive rate of 'significant' ramps ≤ 12% (got ${Math.round((100 * fpSig) / fpN)}%)`);
ok(fpLead / fpN <= 0.08, `false lead times ≤ 8% (got ${fpLead}/${fpN})`);
// National pseudo event on null data: baseline method, two-sided baseline absorbs the growth trend.
const nat = studyPseudo(nullData, [], { key: "natl-2026", start: "2026-03-10", regions: ["ALL"] }, "Beta");
ok(nat?.method === "baseline" && nat.metrics.sessions.phases.ramp && Math.abs(nat.metrics.sessions.phases.ramp.lift) < 12, `national pseudo event on trending null data: |lift| small (${nat?.metrics.sessions.phases.ramp?.lift}%)`);

// ── 7. Covariates ──────────────────────────────────────────────────────
section("Covariates");
const cov = await festivalCovariates(t, ["Kerala", "Maharashtra"], "2026-08-01", "2026-09-30");
const kOnam = cov.daily.find((d) => d.region === "Kerala" && d.date === "2026-08-20");
ok(kOnam?.inEvent && kOnam.activeKeys.includes("onam-2026"), "Kerala 20 Aug: inside Onam");
const mBefore = cov.daily.find((d) => d.region === "Maharashtra" && d.date === "2026-09-01");
ok(mBefore?.inPreWindow && mBefore.daysToNextPurchaseEvent === 13 && mBefore.nextPurchaseEvent === "ganesh-2026", `Maharashtra 1 Sep: pre-window, 13 days to Ganesh (${mBefore?.daysToNextPurchaseEvent})`);
ok(cov.daily.length === 2 * 61 && cov.weekly.length > 0 && cov.weekly.every((w) => w.week <= "2026-09-30"), "daily rows per region × day, weekly rows");
const covPure = covariatesFrom(events, ["Tamil Nadu"], "2026-08-20", "2026-08-20");
ok(covPure.daily[0].inWeddingSeason, "Tamil Nadu 20 Aug: wedding season (Aavani)");

// ── 8. Playbook ────────────────────────────────────────────────────────
section("Playbook");
const pb = buildPlaybook(analysis, events, 120);
ok(pb.rows.length > 0, `${pb.rows.length} playbook rows`);
ok(pb.rows.every((r) => r.recommendedStart === addDays(r.eventStart, -r.leadDays)), "recommended start = event start − lead days");
ok(pb.rows.every((r) => r.basis !== "default" || r.leadDays > 0), "defaults are positive");
ok(pb.rows.some((r) => r.eventKey === "diwali-2026" && r.region === "Maharashtra"), "Diwali × Maharashtra present");
ok(pb.rows.every((r) => dnum(r.eventStart) <= dnum(AS_OF) + 120 && dnum(r.eventEnd) >= dnum(AS_OF)), "rows within the horizon");
const dm = pb.rows.find((r) => r.eventKey === "diwali-2026" && r.region === "Maharashtra")!;
console.log(`   Diwali × Maharashtra: start ${dm.recommendedStart} (${dm.leadDays} d, ${dm.basis}) — ${dm.basisNote}`);
const csvOut = playbookCsv(pb);
ok(csvOut.startsWith("event,event_key,kind") && csvOut.split("\r\n").length === pb.rows.length + 2, "CSV has header + one line per row");
const ov = overviewFrom(pb, analysis);
ok(ov.items.length > 0 && ov.items.every((i) => i.recommendedStart && i.region), `overview: ${ov.items.map((i) => `${i.region} → ${i.event} ${i.recommendedStart}`).join("; ")}`);
// Measured basis flows through when a study has a lead time (synthetic).
const pbS = buildPlaybook(A, [...fest, ev("testfest-2027", "2027-01-20", "2027-01-21", ["Alpha", "Beta"])], 60);
const rowA = pbS.rows.find((r) => r.region === "Alpha"), rowB = pbS.rows.find((r) => r.region === "Beta");
ok(rowA?.basis === "measured" && rowA.leadDays === sA?.researchLeadDays && rowA.expectedLift && rowA.expectedLift.lo > 0, "synthetic playbook: measured basis + expected lift for Alpha");
ok(rowB?.basis === "measured_other_regions" && rowB.leadDays === sA?.researchLeadDays, "synthetic playbook: Beta falls back to the lead time measured in other regions");

// ── 9. Assessment + rules narrative + verifier ─────────────────────────
section("festival_timing assessment");
ok(BY_KEY.has("festival_timing"), "registered in the assessment registry");
const routed = keywordRoute("When should we start Diwali campaigns in Maharashtra?", { region: "Maharashtra" });
ok(routed.includes("festival_timing"), `keyword routing picks festival_timing (${routed.join(", ")})`);
const period = { from: new Date(Date.now() - 30 * 864e5).toISOString(), to: new Date().toISOString() };
for (const focus of [{ region: "Maharashtra" }, undefined, { city: "Kochi" }]) {
  const res = await computeInternal(t, "festival_timing", { ...period, ...(focus ? { focus } : {}) });
  const label = focus ? JSON.stringify(focus) : "no focus";
  ok(res.facts.length >= 3, `${label}: ${res.facts.length} facts`);
  for (const f of res.facts) {
    const p = FactSchema.safeParse(f);
    ok(p.success, `${label}: fact ${f.id} valid (${p.success ? "" : p.error.issues[0]?.message} ${f.source})`);
  }
  ok(res.charts.every((c) => c.title && Array.isArray(c.data)), `${label}: charts well-formed`);
  const narr = rulesNarrative({ title: "Festival & Season Timing", result: res });
  const v = verifyNarrative(narr, res.facts, ["period", ...res.caveats, ...res.next]);
  ok(v.unverified === 0, `${label}: rules narrative 0 unverified (${v.unverified}: ${v.citations.filter((c) => c.type === "unverified").map((c) => (c as { snippet: string }).snippet).join(" | ")})`);
  ok(v.unknownRefs.length === 0, `${label}: no unknown citations`);
  console.log(`   ${label}: ${res.facts.length} facts, ${res.charts.length} charts, confidence ${res.confidence}, ${v.checked} numbers checked, ${v.cited} cited, ${v.unverified} unverified`);
  if (focus?.region) console.log(narr.split("\n\n").slice(0, 4).map((l) => `     ${l}`).join("\n"));
}

console.log(`\n${failures ? `✗ ${failures} of ${checks} checks failed` : `✓ all ${checks} checks passed`}`);
process.exit(failures ? 1 : 0);
