import type { Q } from "@/server/db";
import type { Assessment, AssessmentParams, Confidence, UpliftDesign } from "../types";
import { Builder, dayLabel } from "../helpers";
import { DEMO } from "@/server/seed";
import { Z95, diffProp, median, pctv, quantile, ratio, rng, round } from "../stats";

/**
 * Brand Uplift Study (§5, §6). Code computes every estimate; the LLM only interprets.
 * Designs: (a) geo-holdout difference-in-differences, (b) exposed-region before/after,
 * (c) exposed-vs-unexposed visitor split. (a) is the only quasi-experimental one;
 * (b) and (c) are shown as supporting/contrasting reads and can never raise confidence.
 */

type Design = Required<Pick<UpliftDesign, "exposed" | "holdout" | "testFrom" | "testTo" | "preFrom" | "preTo">> & { campaign: string | null; origin: string };

const DAY = 864e5;
const iso = (ms: number) => new Date(ms).toISOString();

async function resolveDesign(q: Q, t: string, p: AssessmentParams): Promise<Design | null> {
  const d = p.design ?? {};
  const tenant = await q.one<{ is_demo: boolean; design: UpliftDesign | null }>(`select is_demo, settings->'uplift_design' design from tenants where id = $1`, [t]);
  const saved = tenant?.design ?? {};
  const now = Date.now();
  const demo = tenant?.is_demo
    ? { campaign: "range_anxiety_video", exposed: DEMO.upliftExposed, holdout: DEMO.upliftHoldout, testFrom: iso(now - 40 * DAY), testTo: iso(now - 25 * DAY), preFrom: iso(now - 55 * DAY), preTo: iso(now - 40 * DAY) }
    : {};
  const pickArr = (k: "exposed" | "holdout") => (d[k]?.length ? d[k] : saved[k]?.length ? saved[k] : (demo as UpliftDesign)[k]);
  const pickStr = (k: "campaign" | "testFrom" | "testTo" | "preFrom" | "preTo") => d[k] || saved[k] || (demo as UpliftDesign)[k];
  let campaign = pickStr("campaign") ?? null;
  let exposed = pickArr("exposed");
  let holdout = pickArr("holdout");
  let testFrom = pickStr("testFrom"), testTo = pickStr("testTo"), preFrom = pickStr("preFrom"), preTo = pickStr("preTo");
  const origin = p.design && Object.keys(p.design).length ? "as specified" : tenant?.design ? "from brand settings" : tenant?.is_demo ? "demo test plan" : "auto-detected";

  if (!exposed?.length || !campaign) {
    // Auto-detect: the campaign whose sessions are most regionally concentrated.
    const rows = await q.q<{ c: string; r: string; n: number }>(
      `select utm_campaign c, geo_region r, count(*)::int n from session_rollup where tenant_id = $1 and utm_campaign is not null and geo_region is not null group by 1, 2`,
      [t],
    );
    const regions = await q.q<{ r: string; n: number }>(`select geo_region r, count(*)::int n from session_rollup where tenant_id = $1 and geo_region is not null group by 1`, [t]);
    const tot = regions.reduce((s, r) => s + r.n, 0);
    let best: { c: string; exp: string[]; excess: number } | null = null;
    for (const c of [...new Set(rows.map((r) => r.c))].filter((c) => !campaign || c === campaign)) {
      const cr = rows.filter((r) => r.c === c);
      const ct = cr.reduce((s, r) => s + r.n, 0);
      if (ct < 50) continue;
      const exp = cr.filter((r) => r.n >= 20 && ratio(r.n / ct, (regions.find((x) => x.r === r.r)?.n ?? 0) / tot) >= 1.3).map((r) => r.r);
      const excess = cr.filter((r) => exp.includes(r.r)).reduce((s, r) => s + r.n - ct * ((regions.find((x) => x.r === r.r)?.n ?? 0) / tot), 0);
      if (exp.length && (!best || excess > best.excess)) best = { c, exp, excess };
    }
    if (!best) return null;
    campaign = best.c;
    exposed = best.exp;
    const cr = rows.filter((r) => r.c === best!.c);
    const ct = cr.reduce((s, r) => s + r.n, 0);
    holdout = regions
      .filter((r) => !best!.exp.includes(r.r) && r.n >= 100 && ratio((cr.find((x) => x.r === r.r)?.n ?? 0) / ct, r.n / tot) <= 1.1)
      .sort((a, b) => b.n - a.n)
      .slice(0, 4)
      .map((r) => r.r);
  }
  if (!testFrom || !testTo) {
    const daily = await q.q<{ d: string; n: number }>(
      `select date_trunc('day', started_at)::date::text d, count(*)::int n from session_rollup where tenant_id = $1 and utm_campaign = $2 and geo_region = any($3::text[]) group by 1 order by 1`,
      [t, campaign, exposed],
    );
    const med = median(daily.map((x) => x.n));
    const hot = daily.filter((x) => x.n >= Math.max(2, 2 * med));
    if (hot.length >= 3) {
      testFrom = new Date(hot[0].d).toISOString();
      testTo = iso(new Date(hot[hot.length - 1].d).getTime() + DAY);
    } else {
      testFrom = iso(now - 14 * DAY);
      testTo = iso(now);
    }
  }
  if (!preFrom || !preTo) {
    const len = new Date(testTo).getTime() - new Date(testFrom).getTime();
    preTo = testFrom;
    preFrom = iso(new Date(testFrom).getTime() - len);
  }
  if (!holdout?.length) return null;
  return { campaign, exposed, holdout, testFrom, testTo, preFrom, preTo, origin };
}

type VisitorCell = { g: "E" | "H"; w: "pre" | "test"; n: number; conv: number; hi: number };

function cellRates(cells: VisitorCell[]) {
  const agg = (g: string, w: string) => {
    const c = cells.filter((x) => x.g === g && x.w === w);
    return { n: c.reduce((s, x) => s + x.n, 0), conv: c.reduce((s, x) => s + x.conv, 0), hi: c.reduce((s, x) => s + x.hi, 0), visitors: c.length };
  };
  return { Epre: agg("E", "pre"), Etest: agg("E", "test"), Hpre: agg("H", "pre"), Htest: agg("H", "test") };
}

/** Difference-in-differences of a session-level rate with a normal CI and a visitor-cluster bootstrap CI. */
function did(cells: VisitorCell[], key: "conv" | "hi", B = 800) {
  const r = cellRates(cells);
  const rate = (c: { n: number; conv: number; hi: number }) => ratio(c[key], c.n);
  const est = rate(r.Etest) - rate(r.Epre) - (rate(r.Htest) - rate(r.Hpre));
  const v = (c: { n: number; conv: number; hi: number }) => (c.n ? (rate(c) * (1 - rate(c))) / c.n : 0);
  const se = Math.sqrt(v(r.Etest) + v(r.Epre) + v(r.Htest) + v(r.Hpre));
  // Cluster bootstrap: resample visitors within each of the four cells (sessions of one visitor are correlated).
  const groups = (["Epre", "Etest", "Hpre", "Htest"] as const).map((k) => cells.filter((x) => x.g === k[0] && x.w === k.slice(1)));
  const rand = rng(20260919 + (key === "hi" ? 7 : 0));
  const boots: number[] = [];
  if (groups.every((g) => g.length >= 20)) {
    for (let i = 0; i < B; i++) {
      const rs = groups.map((g) => {
        let n = 0, x = 0;
        for (let j = 0; j < g.length; j++) {
          const c = g[Math.floor(rand() * g.length)];
          n += c.n;
          x += c[key];
        }
        return ratio(x, n);
      });
      boots.push(rs[1] - rs[0] - (rs[3] - rs[2]));
    }
    boots.sort((a, b) => a - b);
  }
  return {
    est,
    se,
    lo: est - Z95 * se,
    hi: est + Z95 * se,
    bLo: boots.length ? quantile(boots, 0.025) : null,
    bHi: boots.length ? quantile(boots, 0.975) : null,
    counterfactual: rate(r.Epre) + (rate(r.Htest) - rate(r.Hpre)),
    r,
  };
}

export const brandUplift: Assessment = {
  key: "brand_uplift",
  name: "Brand Uplift Study",
  question: "Did the brand campaign move on-site conversion and high-intent behaviour — and how sure can we be?",
  category: "Causal",
  method: "Geo-holdout difference-in-differences (exposed vs holdout regions, pre vs test window) on conversion and high-intent rates with normal and visitor-cluster bootstrap 95% CIs, a pre-period placebo test, an exposed-region before/after read, an exposed-vs-unexposed visitor split, and dealer-outcome ground truth when enough outcomes exist.",
  task: "brand_uplift",
  keywords: ["uplift", "lift", "incremental", "brand", "campaign effect", "did the campaign", "impact", "causal", "holdout", "test", "video", "worked", "effect"],
  async compute(q, t, p) {
    const b = new Builder();
    const design = await resolveDesign(q, t, p);
    if (!design) {
      b.f("Study design", "No usable design found", undefined, "session_rollup");
      b.caveats.push("No campaign with a regional footprint and no saved test plan were found, so there is no exposed/holdout comparison to run. Specify the campaign, exposed regions, holdout regions and test window in the study design.");
      b.say("No exposed/holdout design could be set up from the data, so no uplift estimate is reported.");
      b.next.push("Plan a geo holdout before the next flight: pick matched regions, keep media out of the holdout, and fix the test window in advance.");
      return b.build("low");
    }
    const { exposed, holdout, testFrom, testTo, preFrom, preTo, campaign } = design;
    const fd1 = b.f("Design", `Geo holdout (${design.origin})`, undefined, "session_rollup");
    const fd2 = b.f("Campaign under test", campaign ?? "(unspecified)", undefined, "session_rollup");
    const fd3 = b.f("Exposed regions", exposed.join(", "), undefined, "session_rollup");
    const fd4 = b.f("Holdout regions", holdout.join(", "), undefined, "session_rollup");
    const fd5 = b.f("Pre window", `${dayLabel(preFrom)} – ${dayLabel(preTo)}`, undefined, "session_rollup");
    const fd6 = b.f("Test window", `${dayLabel(testFrom)} – ${dayLabel(testTo)}`, undefined, "session_rollup");
    b.say(`Design: ${fd1.txt} ${fd1.ref} for ${fd2.txt} ${fd2.ref}, comparing ${fd3.txt} ${fd3.ref} with ${fd4.txt} ${fd4.ref} across a pre window (${fd5.txt}) ${fd5.ref} and a test window (${fd6.txt}) ${fd6.ref}.`);

    const cells = await q.q<VisitorCell>(
      `select case when geo_region = any($2::text[]) then 'E' else 'H' end g, case when started_at < $5 then 'pre' else 'test' end w,
              count(*)::int n, count(*) filter (where converted)::int conv,
              count(*) filter (where calc_uses + dealer_locator + whatsapp + form_starts > 0)::int hi
         from session_rollup
        where tenant_id = $1 and (geo_region = any($2::text[]) or geo_region = any($3::text[])) and started_at >= $4 and started_at < $6
          and (started_at < $7 or started_at >= $5)
        group by anon_id, 1, 2`,
      [t, exposed, holdout, preFrom, testFrom, testTo, preTo],
    );
    const conv = did(cells, "conv");
    const hiD = did(cells, "hi");
    const r = conv.r;
    const minCell = Math.min(r.Epre.n, r.Etest.n, r.Hpre.n, r.Htest.n);
    const cellFacts = ([["Epre", "Exposed · pre"], ["Etest", "Exposed · test"], ["Hpre", "Holdout · pre"], ["Htest", "Holdout · test"]] as const).map(([k, label]) => ({
      k, label,
      n: b.f(`${label} — sessions (${r[k].visitors} visitors)`, r[k].n, undefined, "session_rollup"),
      c: b.f(`${label} — conversion rate`, pctv(r[k].conv, r[k].n, 2), "%", "session_rollup"),
      h: b.f(`${label} — high-intent action rate`, pctv(r[k].hi, r[k].n, 2), "%", "session_rollup"),
    }));
    b.chart({ type: "bar", title: "Conversion rate by cell", subtitle: "Exposed vs holdout regions, pre vs test window", unit: "%", x: "label", data: [{ label: "Pre window", exposed: pctv(r.Epre.conv, r.Epre.n, 2), holdout: pctv(r.Hpre.conv, r.Hpre.n, 2) }, { label: "Test window", exposed: pctv(r.Etest.conv, r.Etest.n, 2), holdout: pctv(r.Htest.conv, r.Htest.n, 2) }], series: [{ key: "exposed", label: "Exposed regions" }, { key: "holdout", label: "Holdout regions" }] });

    const pts = (x: number) => round(100 * x, 2);
    const fDid = b.f("DiD estimate — conversion rate (percentage points)", pts(conv.est), "pts", "session_rollup");
    const useBoot = conv.bLo != null;
    const lo = useBoot ? conv.bLo! : conv.lo, hi = useBoot ? conv.bHi! : conv.hi;
    const fLo = b.f(`DiD conversion — 95% CI lower bound (${useBoot ? "visitor-cluster bootstrap" : "normal approximation"})`, pts(lo), "pts", "session_rollup");
    const fHi = b.f(`DiD conversion — 95% CI upper bound (${useBoot ? "visitor-cluster bootstrap" : "normal approximation"})`, pts(hi), "pts", "session_rollup");
    const fNLo = b.f("DiD conversion — normal-approximation 95% CI", `${pts(conv.lo)} to ${pts(conv.hi)} pts`, undefined, "session_rollup");
    const rel = conv.counterfactual > 0 ? (100 * conv.est) / conv.counterfactual : null;
    const fRel = b.f("DiD conversion — relative to the counterfactual rate", rel == null ? "n/a" : round(rel, 1), rel == null ? undefined : "%", "session_rollup");
    const excludes0 = lo > 0 || hi < 0;
    const fX = b.f("Conversion DiD 95% CI excludes zero", excludes0 ? "yes" : "no", undefined, "session_rollup");
    b.kpi("DiD · conversion", fDid);
    b.kpi("95% CI low", fLo);
    b.kpi("95% CI high", fHi);
    b.say(`Exposed regions converted at ${b.c(cellFacts[0].c)} before and ${b.c(cellFacts[1].c)} during the test; holdout regions went from ${b.c(cellFacts[2].c)} to ${b.c(cellFacts[3].c)}.`);
    b.say(`The difference-in-differences estimate is ${b.c(fDid)} (95% CI ${fLo.txt} ${fLo.ref} to ${fHi.txt} ${fHi.ref}; normal approximation ${fNLo.txt} ${fNLo.ref}), about ${fRel.txt} ${fRel.ref} of the counterfactual rate. The interval ${excludes0 ? "excludes" : "includes"} zero [${fX.id}].`);

    const fHd = b.f("DiD estimate — high-intent action rate (percentage points)", pts(hiD.est), "pts", "session_rollup");
    const hLo = hiD.bLo ?? hiD.lo, hHi = hiD.bHi ?? hiD.hi;
    const fHci = b.f("DiD high-intent — 95% CI", `${pts(hLo)} to ${pts(hHi)} pts`, undefined, "session_rollup");
    b.kpi("DiD · high intent", fHd);
    b.say(`On high-intent actions (calculator, dealer locator, WhatsApp, form starts) the DiD is ${b.c(fHd)} (95% CI ${fHci.txt}) ${fHci.ref}.`);

    // Placebo: split the pre window in two and run the same DiD; a clear "effect" there means trends weren't parallel.
    const mid = iso((new Date(preFrom).getTime() + new Date(preTo).getTime()) / 2);
    const pl = (await q.q<{ g: string; w: string; n: number; conv: number }>(
      `select case when geo_region = any($2::text[]) then 'E' else 'H' end g, case when started_at < $5 then 'a' else 'b' end w, count(*)::int n, count(*) filter (where converted)::int conv
         from session_rollup where tenant_id = $1 and (geo_region = any($2::text[]) or geo_region = any($3::text[])) and started_at >= $4 and started_at < $6 group by 1, 2`,
      [t, exposed, holdout, preFrom, mid, preTo],
    ));
    const cell = (g: string, w: string) => pl.find((x) => x.g === g && x.w === w) ?? { n: 0, conv: 0 };
    const dE = diffProp(cell("E", "b").conv, cell("E", "b").n, cell("E", "a").conv, cell("E", "a").n);
    const dH = diffProp(cell("H", "b").conv, cell("H", "b").n, cell("H", "a").conv, cell("H", "a").n);
    const plEst = dE.diff - dH.diff;
    const plSe = Math.sqrt(dE.se ** 2 + dH.se ** 2);
    const plPass = Math.abs(plEst) < Z95 * plSe;
    const fPl = b.f("Placebo DiD within the pre window (should be ≈0)", pts(plEst), "pts", "session_rollup");
    const fPlc = b.f("Placebo 95% CI", `${pts(plEst - Z95 * plSe)} to ${pts(plEst + Z95 * plSe)} pts`, undefined, "session_rollup");
    const fPlp = b.f("Placebo test passed (CI includes zero)", plPass ? "yes" : "no", undefined, "session_rollup");
    b.say(`A placebo DiD inside the pre window came out at ${b.c(fPl)} (95% CI ${fPlc.txt}) ${fPlc.ref} — ${plPass ? "no sign of diverging pre-trends" : "a warning that the regions were already diverging before the campaign"} [${fPlp.id}].`);

    // (b) Exposed-region before/after (no control).
    const ba = diffProp(r.Etest.conv, r.Etest.n, r.Epre.conv, r.Epre.n);
    const fBa = b.f("Before/after in exposed regions only — change in conversion rate", pts(ba.diff), "pts", "session_rollup");
    const fBac = b.f("Before/after 95% CI", `${pts(ba.lo)} to ${pts(ba.hi)} pts`, undefined, "session_rollup");
    b.say(`A simple before/after in exposed regions shows ${b.c(fBa)} (95% CI ${fBac.txt}) ${fBac.ref}, but without a control it also absorbs seasonality and anything else that changed.`);

    // (c) Exposed vs unexposed visitors within the test window.
    let splitNote = "";
    if (campaign) {
      const sp = (await q.one<{ en: number; ec: number; un: number; uc: number; ev: number }>(
        `with ex as (select distinct anon_id from session_rollup where tenant_id = $1 and utm_campaign = $2 and started_at >= $3 and started_at < $4)
         select count(*) filter (where s.anon_id in (select anon_id from ex))::int en, count(*) filter (where s.anon_id in (select anon_id from ex) and s.converted)::int ec,
                count(*) filter (where s.anon_id not in (select anon_id from ex))::int un, count(*) filter (where s.anon_id not in (select anon_id from ex) and s.converted)::int uc,
                (select count(*) from ex)::int ev
           from session_rollup s where s.tenant_id = $1 and s.started_at >= $3 and s.started_at < $4`,
        [t, campaign, testFrom, testTo],
      ))!;
      const d = diffProp(sp.ec, sp.en, sp.uc, sp.un);
      const f1 = b.f(`Exposed visitors (had a ${campaign} session in the test window)`, sp.ev, undefined, "session_rollup");
      const f2 = b.f("Session conversion — exposed visitors", pctv(sp.ec, sp.en, 2), "%", "session_rollup");
      const f3 = b.f("Session conversion — unexposed visitors", pctv(sp.uc, sp.un, 2), "%", "session_rollup");
      const f4 = b.f("Exposed-vs-unexposed difference, 95% CI", `${pts(d.diff)} pts (${pts(d.lo)} to ${pts(d.hi)})`, undefined, "session_rollup");
      b.say(`Visitors who clicked through the campaign (${b.c(f1)}) converted at ${b.c(f2)} vs ${b.c(f3)} for everyone else [${f4.id}] — a comparison dominated by self-selection, shown for contrast only.`);
      splitNote = f4.id;
    }

    // DealOutcome ground truth.
    const out = await q.q<{ g: string; w: string; n: number; won: number }>(
      `select case when l.region = any($2::text[]) then 'E' else 'H' end g, case when l.created_at < $5 then 'pre' else 'test' end w, count(*)::int n, count(*) filter (where o.converted)::int won
         from leads l join deal_outcomes o on o.lead_id = l.id
        where l.tenant_id = $1 and (l.region = any($2::text[]) or l.region = any($3::text[])) and l.created_at >= $4 and l.created_at < $6 and (l.created_at < $7 or l.created_at >= $5)
        group by 1, 2`,
      [t, exposed, holdout, preFrom, testFrom, testTo, preTo],
    );
    const oc = (g: string, w: string) => out.find((x) => x.g === g && x.w === w) ?? { n: 0, won: 0 };
    const minOut = Math.min(oc("E", "pre").n, oc("E", "test").n, oc("H", "pre").n, oc("H", "test").n);
    const fOut = b.f("Leads with dealer outcomes across the four cells (smallest cell)", minOut, undefined, "deal_outcomes");
    const fOutE = b.f("Exposed · test — lead→sale rate", pctv(oc("E", "test").won, oc("E", "test").n), "%", "deal_outcomes");
    const fOutH = b.f("Holdout · test — lead→sale rate", pctv(oc("H", "test").won, oc("H", "test").n), "%", "deal_outcomes");
    if (minOut >= 30) {
      const eD = diffProp(oc("E", "test").won, oc("E", "test").n, oc("E", "pre").won, oc("E", "pre").n);
      const hD = diffProp(oc("H", "test").won, oc("H", "test").n, oc("H", "pre").won, oc("H", "pre").n);
      const est = eD.diff - hD.diff, se = Math.sqrt(eD.se ** 2 + hD.se ** 2);
      const f = b.f("DiD on lead→sale rate (dealer outcomes), 95% CI", `${pts(est)} pts (${pts(est - Z95 * se)} to ${pts(est + Z95 * se)})`, undefined, "deal_outcomes");
      b.say(`Ground truth from dealer outcomes: during the test, exposed-region leads sold at ${b.c(fOutE)} vs ${b.c(fOutH)} in holdout; the DiD on sale rate is ${f.txt} ${f.ref}.`);
    } else {
      const fMin = b.f("Minimum dealer outcomes per cell for a sales-level read (method threshold)", 30, undefined, "deal_outcomes");
      b.say(`Dealer outcomes are too thin for a sales-level read (smallest cell has ${b.c(fOut)} outcomes; at least ${b.c(fMin)} needed). During the test, exposed-region leads sold at ${b.c(fOutE)} vs ${b.c(fOutH)} in holdout — descriptive only.`);
    }

    // Weekly series for the chart.
    const weekly = await q.q<{ wk: string; g: string; n: number; conv: number }>(
      `select date_trunc('week', started_at)::date::text wk, case when geo_region = any($2::text[]) then 'E' else 'H' end g, count(*)::int n, count(*) filter (where converted)::int conv
         from session_rollup where tenant_id = $1 and (geo_region = any($2::text[]) or geo_region = any($3::text[])) group by 1, 2 order by 1`,
      [t, exposed, holdout],
    );
    const wks = [...new Set(weekly.map((w) => w.wk))];
    b.chart({
      type: "line",
      title: "Weekly conversion rate — exposed vs holdout regions",
      subtitle: `Test window ${dayLabel(testFrom)} – ${dayLabel(testTo)}`,
      unit: "%",
      x: "label",
      data: wks.map((wk) => {
        const e = weekly.find((w) => w.wk === wk && w.g === "E"), h = weekly.find((w) => w.wk === wk && w.g === "H");
        const inTest = new Date(wk).getTime() + 7 * DAY > new Date(testFrom).getTime() && new Date(wk).getTime() < new Date(testTo).getTime();
        return { label: `${dayLabel(wk)}${inTest ? " ◆" : ""}`, exposed: pctv(e?.conv ?? 0, e?.n ?? 0, 2), holdout: pctv(h?.conv ?? 0, h?.n ?? 0, 2) };
      }),
      series: [{ key: "exposed", label: "Exposed" }, { key: "holdout", label: "Holdout" }],
    });
    b.chart({
      type: "table",
      title: "Estimates by design",
      data: [
        { design: "Geo holdout DiD · conversion", estimate: `${pts(conv.est)} pts`, ci_95: `${pts(lo)} to ${pts(hi)}`, supports_causal_read: "Partly — if trends were parallel" },
        { design: "Geo holdout DiD · high intent", estimate: `${pts(hiD.est)} pts`, ci_95: `${pts(hLo)} to ${pts(hHi)}`, supports_causal_read: "Partly — if trends were parallel" },
        { design: "Placebo (pre window)", estimate: `${pts(plEst)} pts`, ci_95: `${pts(plEst - Z95 * plSe)} to ${pts(plEst + Z95 * plSe)}`, supports_causal_read: plPass ? "Check passed" : "Check failed" },
        { design: "Before/after · exposed only", estimate: `${pts(ba.diff)} pts`, ci_95: `${pts(ba.lo)} to ${pts(ba.hi)}`, supports_causal_read: "No — no control group" },
        ...(splitNote ? [{ design: "Exposed vs unexposed visitors", estimate: "see facts", ci_95: `[${splitNote}]`, supports_causal_read: "No — self-selected" }] : []),
      ],
    });

    // Confidence from CI width, sample size and the placebo check. Observational ⇒ "high" needs every check to pass.
    const halfWidth = (hi - lo) / 2;
    let confidence: Confidence = "low";
    if (minCell >= 100 && excludes0) confidence = "medium";
    if (minCell >= 400 && excludes0 && plPass && halfWidth <= Math.abs(conv.est) * 0.75) confidence = "high";
    if (!plPass && confidence === "high") confidence = "medium";
    const fC = b.f("Smallest cell size (sessions)", minCell, undefined, "session_rollup");
    const fW = b.f("Half-width of the conversion DiD 95% CI", pts(halfWidth), "pts", "session_rollup");
    b.say(`Evidence strength: ${confidence}. The smallest cell holds ${b.c(fC)} sessions and the CI half-width is ${b.c(fW)}${plPass ? "" : "; the failed placebo check caps confidence"}.`);

    b.caveats.push(
      "Regions were not randomly assigned: exposed and holdout markets differ in size, income and dealer density, so the design rests on the parallel-trends assumption.",
      "Spillover: national media, social sharing and search can reach holdout regions, which would bias the estimate toward zero.",
      "Anything else that changed only in the exposed regions during the test (dealer promotions, local news, stock, weather) is indistinguishable from the campaign.",
      "Conversion here is an on-site form submission, not a sale; sales-level effects need dealer outcomes.",
      "Sessions of the same visitor are correlated — the bootstrap resamples visitors to account for this; the normal-approximation CI treats sessions as independent and is narrower.",
    );
    b.next.push(
      "Pre-register the next test: randomise matched region pairs, fix the window and the primary metric in advance.",
      "Record dealer outcomes for every lead in both arms so the study can be read on sales, not just forms.",
      "Extend the pre window to 8+ weeks to test parallel trends more convincingly.",
    );
    return b.build(confidence);
  },
};
