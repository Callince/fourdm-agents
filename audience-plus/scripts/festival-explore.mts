// Inspection helper: MODE=summary prints every study; otherwise the festival_timing narrative for REGION.
import { sys, tx } from "@/server/db";
import { analyzeQ, studyPseudo } from "@/server/calendar/engine";
import { diso, dnum } from "@/server/calendar/dates";
import { rng } from "@/server/assessments/stats";
import { buildPlaybook } from "@/server/calendar/playbook";
import { computeInternal } from "@/server/assessments/registry";
import { rulesNarrative } from "@/server/research/narrate";
import { verifyNarrative } from "@/server/research/verify";
process.env.HOME = "/nonexistent-home-for-tests";
const t = (await sys<{ id: string }>("select id from tenants order by created_at limit 1"))[0].id;
if (process.env.MODE === "pseudo") {
  const { analysis, events, data } = await tx([t], (q) => analyzeQ(q, t, "2026-09-19"));
  const rr = rng(7);
  const regs = ["Tamil Nadu", "Telangana", "Delhi", "Gujarat", "Madhya Pradesh", "Kerala", "West Bengal", "Uttar Pradesh", "Rajasthan"];
  const clear = (start: string, region: string) => events.every((e) => !e.enabled || !(e.regions.includes("ALL") || e.regions.includes(region)) || dnum(e.end) + 7 < dnum(start) - 42 || dnum(e.start) - 21 > dnum(start) + 14);
  for (let i = 0, draws = 0; i < 40 && draws < 2000; draws++) {
    const start = diso(dnum(analysis.dataFrom!) + 14 + Math.floor(rr() * (analysis.days - 14)));
    const region = regs[Math.floor(rr() * regs.length)];
    if (!clear(start, region)) continue;
    i++;
    const s = studyPseudo(data, events, { key: `pseudo-${i}-2026`, start, regions: [region] }, region);
    const r = s?.metrics[s.researchMetric].phases.ramp;
    const ss = s?.metrics.sessions.phases.ramp;
    console.log(`${start} ${region.padEnd(15)} ${s?.method} ${s?.maturity} base=${s?.instances[0].baselineDays} ctl=${s?.controls.join("/")} res ${r ? `${r.lift} [${r.lo},${r.hi}]${r.significant ? " *" : ""}` : "-"} sess ${ss ? `${ss.lift} [${ss.lo},${ss.hi}]${ss.significant ? " *" : ""}` : "-"}`);
  }
} else if (process.env.MODE === "summary") {
  const t0 = Date.now();
  const { analysis, events } = await tx([t], (q) => analyzeQ(q, t, process.env.AS_OF ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)));
  console.log(`${analysis.days} days ${analysis.dataFrom}→${analysis.dataTo}, ${JSON.stringify(analysis.counts)}, ${Date.now() - t0} ms`);
  for (const s of analysis.studies.filter((x) => x.maturity !== "insufficient")) {
    const r = s.metrics[s.researchMetric].phases.ramp;
    console.log(`${s.name.slice(0, 26).padEnd(27)}${s.region.padEnd(15)}${s.method.padEnd(9)}${s.maturity.padEnd(7)} n=${s.instances.length} ${s.researchMetric} ramp ${r ? `${r.lift} [${r.lo},${r.hi}]` : "-"} lead=${s.researchLeadDays ?? "-"} peak=${s.researchPeakDaysBefore ?? "-"} leadsPk=${s.leadPeakK ?? "-"} dealsPk=${s.dealPeakK ?? "-"}`);
  }
  for (const w of analysis.wedding) console.log(`wedding ${w.region}: S${w.seasonDays}/O${w.offDays} leads ${JSON.stringify(w.metrics.leads)} research ${w.metrics.research?.didRatio ?? w.metrics.research?.ratio}`);
  const pb = buildPlaybook(analysis, events, 120);
  for (const r of pb.rows.filter((x) => x.purchase).slice(0, 25)) console.log(`PB ${r.name.slice(0, 22).padEnd(23)}${r.region.padEnd(15)} ${r.eventStart} start ${r.recommendedStart} (${r.leadDays}d ${r.basis}) lift ${r.expectedLift ? `${r.expectedLift.point} [${r.expectedLift.lo},${r.expectedLift.hi}]` : "-"}`);
} else {
  const region = process.env.REGION;
  const res = await computeInternal(t, "festival_timing", { from: new Date(Date.now() - 30 * 864e5).toISOString(), to: new Date().toISOString(), ...(region ? { focus: { region } } : {}) });
  const narr = rulesNarrative({ title: "Festival & Season Timing", result: res });
  console.log(narr);
  const v = verifyNarrative(narr, res.facts, ["period", ...res.caveats, ...res.next]);
  console.log(`verify: ${v.checked} checked, ${v.unverified} unverified`, v.citations.filter((c) => c.type === "unverified"));
}
process.exit(0);
