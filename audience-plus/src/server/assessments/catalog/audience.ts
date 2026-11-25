import type { Assessment } from "../types";
import { Builder, confFromN, titleCase } from "../helpers";
import { pctv, ratio, round } from "../stats";
import { compileRules, describeRules, type RuleGroup } from "@/server/segments/rules";
import { bad } from "@/server/http";

const W = `tenant_id = $1 and started_at >= $2 and started_at < $3`;
/** Visitors active in the period (feature vectors are lifetime; activity window selects who). */
const VF = `vf.tenant_id = $1 and vf.last_seen >= $2 and vf.first_seen < $3`;

export const rfm: Assessment = {
  key: "rfm",
  name: "RFM (Recency · Frequency · Engagement)",
  question: "How is the audience distributed across recency, frequency and engagement — and which groups convert?",
  category: "Audience",
  method: "Quintile R/F/E scores and RFM segments from visitor_features (computed by the Rollup Engine) for visitors active in the period.",
  task: "segment_naming",
  keywords: ["rfm", "recency", "frequency", "loyal", "champion", "at risk", "hibernating", "returning", "lapsed"],
  async compute(q, t, p) {
    const b = new Builder();
    const segs = await q.q<{ seg: string; n: number; rec: number; sess: number; eng: number; conv: number; leads: number; mkt: number }>(
      `select coalesce(rfm_segment,'Unscored') seg, count(*)::int n, avg(recency_days)::float rec, avg(sessions)::float sess, avg(engagement_score)::float eng,
              count(*) filter (where converted)::int conv, count(*) filter (where lead_id is not null)::int leads, count(*) filter (where has_marketing_consent)::int mkt
         from visitor_features vf where ${VF} group by 1 order by 2 desc`,
      [t, p.from, p.to],
    );
    const n = segs.reduce((s, x) => s + x.n, 0);
    const conv = segs.reduce((s, x) => s + x.conv, 0);
    const fn = b.f("Visitors active in period", n, undefined, "visitor_features");
    const fc = b.f("Visitor conversion rate (all active visitors)", pctv(conv, n), "%", "visitor_features");
    b.kpi("Active visitors", fn);
    b.kpi("Visitor conversion", fc);
    b.say(`${b.c(fn)} visitors were active in the period; ${b.c(fc)} of them have converted.`);
    b.chart({ type: "donut", title: "Visitors by RFM segment", x: "label", data: segs.map((s) => ({ label: s.seg, value: s.n })), series: [{ key: "value" }] });
    b.chart({
      type: "table",
      title: "Segment profiles",
      data: segs.map((s) => ({ segment: s.seg, visitors: s.n, share: `${pctv(s.n, n)}%`, avg_recency_days: round(s.rec, 1), avg_sessions: round(s.sess, 1), avg_engagement: round(s.eng, 1), conversion: `${pctv(s.conv, s.n)}%`, marketing_consent: `${pctv(s.mkt, s.n)}%` })),
    });
    const refs = segs.map((s) => ({
      s,
      share: b.f(`${s.seg} — share of active visitors`, pctv(s.n, n), "%", "visitor_features"),
      conv: b.f(`${s.seg} — conversion rate`, pctv(s.conv, s.n), "%", "visitor_features"),
      eng: b.f(`${s.seg} — average engagement score (0–100)`, s.eng, undefined, "visitor_features"),
    }));
    const big = refs[0];
    if (big) b.say(`The largest group is ${big.s.seg} at ${b.c(big.share)} of active visitors, converting at ${b.c(big.conv)}.`);
    const best = [...refs].filter((r) => r.s.n >= 30).sort((a, c) => ratio(c.s.conv, c.s.n) - ratio(a.s.conv, a.s.n))[0];
    if (best && best !== big) b.say(`${best.s.seg} convert best (${b.c(best.conv)}) with an average engagement score of ${b.c(best.eng)}.`);
    const risk = refs.find((r) => r.s.seg === "At risk");
    if (risk) b.say(`${b.c(risk.share)} of active visitors are At risk — frequent past visitors who have gone quiet, a natural re-engagement audience.`);
    const grid = await q.q<{ r: number; f: number; n: number }>(`select r_score r, f_score f, count(*)::int n from visitor_features vf where ${VF} group by 1, 2`, [t, p.from, p.to]);
    b.chart({ type: "heatmap", title: "Recency × frequency (visitor counts)", subtitle: "5 = most recent / most frequent", x: "row", value: "value", rows: ["R5", "R4", "R3", "R2", "R1"], cols: ["F1", "F2", "F3", "F4", "F5"], data: grid.map((g) => ({ row: `R${g.r}`, col: `F${g.f}`, value: g.n })) });
    b.caveats.push("R/F/E scores are quintiles across the brand's whole visitor base, recomputed on every rollup — a segment can shift without any visitor changing behaviour.");
    b.next.push("Activate At risk and Loyal researchers as Customer Match audiences (consented members only) and measure the lift with a holdout.");
    return b.build(confFromN(n, 500, 3000));
  },
};

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const timeDevice: Assessment = {
  key: "time_device",
  name: "Time & Device Pattern",
  question: "When do visitors come — by hour and weekday — and how does that differ across devices?",
  category: "Geography & time",
  method: "Hour × weekday heatmap in the brand's timezone from session_rollup, split by device, with conversion by daypart.",
  task: "stat_narration",
  keywords: ["time", "hour", "weekday", "weekend", "evening", "morning", "device", "mobile", "desktop", "when", "day of week", "schedule", "daypart"],
  async compute(q, t, p) {
    const b = new Builder();
    const tz = (await q.one<{ tz: string | null }>(`select settings->>'timezone' tz from tenants where id = $1`, [t]))?.tz || "Asia/Kolkata";
    const rows = await q.q<{ device: string; dow: number; hr: number; n: number; conv: number }>(
      `select coalesce(device,'unknown') device, extract(isodow from started_at at time zone $4)::int dow, extract(hour from started_at at time zone $4)::int hr,
              count(*)::int n, count(*) filter (where converted)::int conv
         from session_rollup where ${W} group by 1, 2, 3`,
      [t, p.from, p.to, tz],
    );
    const n = rows.reduce((s, r) => s + r.n, 0);
    const cell = new Map<string, number>();
    for (const r of rows) cell.set(`${DOW[r.dow - 1]}|${r.hr}`, (cell.get(`${DOW[r.dow - 1]}|${r.hr}`) ?? 0) + r.n);
    b.chart({ type: "heatmap", title: `Sessions by weekday × hour (${tz})`, x: "row", value: "value", rows: DOW, cols: Array.from({ length: 24 }, (_, i) => String(i)), data: [...cell.entries()].map(([k, v]) => ({ row: k.split("|")[0], col: k.split("|")[1], value: v })) });
    const fn = b.f("Sessions analysed", n, undefined, "session_rollup");
    const byHour = Array.from({ length: 24 }, (_, h) => rows.filter((r) => r.hr === h).reduce((s, r) => s + r.n, 0));
    const peakH = byHour.indexOf(Math.max(...byHour));
    const fph = b.f("Peak hour of day (all devices, local time)", `${peakH}:00–${peakH + 1}:00`, undefined, "session_rollup");
    const byDow = DOW.map((_, i) => rows.filter((r) => r.dow === i + 1).reduce((s, r) => s + r.n, 0));
    const peakD = DOW[byDow.indexOf(Math.max(...byDow))];
    const fpd = b.f("Busiest weekday", peakD, undefined, "session_rollup");
    const wkend = b.f("Weekend share of sessions", pctv(byDow[5] + byDow[6], n), "%", "session_rollup");
    b.kpi("Peak hour", fph);
    b.kpi("Busiest day", fpd);
    b.kpi("Weekend share", wkend);
    b.say(`Across ${b.c(fn)} sessions, traffic peaks at ${fph.txt} ${fph.ref} local time and on ${fpd.txt} ${fpd.ref}; weekends carry ${b.c(wkend)}.`);

    const devices = [...new Set(rows.map((r) => r.device))].sort((a, c) => rows.filter((r) => r.device === c).reduce((s, r) => s + r.n, 0) - rows.filter((r) => r.device === a).reduce((s, r) => s + r.n, 0));
    const parts: [string, (h: number) => boolean][] = [["Night 0–6", (h) => h < 6], ["Morning 6–12", (h) => h >= 6 && h < 12], ["Afternoon 12–18", (h) => h >= 12 && h < 18], ["Evening 18–24", (h) => h >= 18]];
    b.chart({
      type: "stacked",
      title: "Sessions by hour and device",
      x: "label",
      unit: "count",
      data: Array.from({ length: 24 }, (_, h) => ({ label: `${h}`, ...Object.fromEntries(devices.map((d) => [d, rows.filter((r) => r.hr === h && r.device === d).reduce((s, r) => s + r.n, 0)])) })),
      series: devices.map((d) => ({ key: d, label: titleCase(d) })),
    });
    const dpRows: Record<string, unknown>[] = [];
    for (const d of devices.slice(0, 3)) {
      const dr = rows.filter((r) => r.device === d);
      const dn = dr.reduce((s, r) => s + r.n, 0);
      const ev = dr.filter((r) => r.hr >= 18).reduce((s, r) => s + r.n, 0);
      const fe = b.f(`${d} — evening (18–24) share of sessions`, pctv(ev, dn), "%", "session_rollup");
      const fs = b.f(`${d} — share of all sessions`, pctv(dn, n), "%", "session_rollup");
      if (d === devices[0]) b.say(`${titleCase(d)} carries ${b.c(fs)} of sessions and skews to evenings (${b.c(fe)} after 6 pm).`);
      else b.say(`${titleCase(d)} (${b.c(fs)} of sessions) puts ${b.c(fe)} of its visits in the evening.`);
      const row: Record<string, unknown> = { device: titleCase(d) };
      for (const [name, fnc] of parts) {
        const sub = dr.filter((r) => fnc(r.hr));
        row[name] = `${pctv(sub.reduce((s, r) => s + r.conv, 0), sub.reduce((s, r) => s + r.n, 0))}%`;
      }
      dpRows.push(row);
    }
    b.chart({ type: "table", title: "Conversion rate by daypart and device", data: dpRows });
    const evConv = rows.filter((r) => r.hr >= 18);
    const dayConv = rows.filter((r) => r.hr >= 9 && r.hr < 18);
    const f1 = b.f("Conversion rate of evening sessions (18–24)", pctv(evConv.reduce((s, r) => s + r.conv, 0), evConv.reduce((s, r) => s + r.n, 0)), "%", "session_rollup");
    const f2 = b.f("Conversion rate of working-hours sessions (9–18)", pctv(dayConv.reduce((s, r) => s + r.conv, 0), dayConv.reduce((s, r) => s + r.n, 0)), "%", "session_rollup");
    b.say(`Evening sessions convert at ${b.c(f1)} vs ${b.c(f2)} during working hours — relevant for dealer call-back staffing and ad dayparting.`);
    b.caveats.push(`Hours are shown in the brand timezone (${tz}); visitors in other timezones are not re-based.`);
    b.next.push("Use the evening peak to set dealer SLA staffing and ad-schedule bid adjustments, then compare lead response times before/after.");
    return b.build(confFromN(n, 1000, 5000));
  },
};

const DEFAULT_COHORT: RuleGroup = { combinator: "and", rules: [{ field: "high_intent_actions", op: ">=", value: 1 }] };

export const customCohort: Assessment = {
  key: "custom_cohort",
  name: "Custom Cohort Explorer",
  question: "Define any cohort — how does its behaviour differ from everyone else?",
  category: "Audience",
  method: "Cohort rules compiled to a parameterised SQL condition over visitor_features; cohort vs rest compared on engagement, funnel, conversion, consent, affinity, device, geography and first source.",
  task: "segment_naming",
  keywords: ["cohort", "segment", "group", "people who", "visitors who", "users who", "compare group"],
  async compute(q, t, p) {
    const b = new Builder();
    let where: string;
    let params: unknown[];
    let label: string;
    if (p.cohort?.segmentId) {
      const seg = await q.one<{ name: string }>(`select name from segments where id = $1`, [p.cohort.segmentId]);
      if (!seg) throw bad("That segment no longer exists", "Pick another segment or define rules.");
      where = `vf.anon_id in (select anon_id from segment_members where segment_id = $4)`;
      params = [p.cohort.segmentId];
      label = p.cohort.label || `Segment “${seg.name}”`;
    } else {
      const def = (p.cohort?.rules as RuleGroup | undefined) ?? DEFAULT_COHORT;
      if (!p.cohort?.rules) b.caveats.push("No cohort rules were given, so this shows the example cohort “visitors with at least one high-intent action”. Define your own rules to explore any group.");
      try {
        const c = compileRules(def, 3);
        where = c.where;
        params = c.params;
      } catch (e) {
        throw bad(`Cohort rules are invalid: ${(e as Error).message}`);
      }
      label = p.cohort?.label || describeRules(def);
    }
    const base = [t, p.from, p.to, ...params];
    const grp = await q.q<{ inc: boolean; n: number; sess: number; pv: number; time: number; eng: number; conv: number; leads: number; intent: number; mkt: number; cmp: number; dl: number; vid: number }>(
      `select coalesce((${where}), false) inc, count(*)::int n, avg(sessions)::float sess, avg(page_views)::float pv, avg(total_time_s)::float time, avg(engagement_score)::float eng,
              count(*) filter (where converted)::int conv, count(*) filter (where lead_id is not null)::int leads,
              count(*) filter (where funnel_stage in ('intent','converted'))::int intent, count(*) filter (where has_marketing_consent)::int mkt,
              count(*) filter (where comparisons > 0)::int cmp, count(*) filter (where downloads > 0)::int dl, count(*) filter (where video_completes > 0)::int vid
         from visitor_features vf where ${VF} group by 1`,
      base,
    );
    const c = grp.find((g) => g.inc);
    const r = grp.find((g) => !g.inc);
    const total = grp.reduce((s, g) => s + g.n, 0);
    const fl = b.f("Cohort definition", label, undefined, "visitor_features");
    const fn = b.f("Cohort size (visitors active in period)", c?.n ?? 0, undefined, "visitor_features");
    const fs = b.f("Cohort share of active visitors", pctv(c?.n ?? 0, total), "%", "visitor_features");
    b.kpi("Cohort size", fn);
    b.kpi("Share of visitors", fs);
    if (!c || !c.n) {
      b.say(`No active visitors match ${fl.txt} ${fl.ref} in this period.`);
      b.caveats.push("The cohort is empty for this date range — widen the range or loosen the rules.");
      return b.build("low");
    }
    b.say(`The cohort (${fl.txt}) ${fl.ref} holds ${b.c(fn)} visitors, ${b.c(fs)} of everyone active.`);
    const metrics: [string, number, number, string | undefined][] = [
      ["Conversion rate", pctv(c.conv, c.n), pctv(r?.conv ?? 0, r?.n ?? 0), "%"],
      ["Reached intent stage", pctv(c.intent, c.n), pctv(r?.intent ?? 0, r?.n ?? 0), "%"],
      ["Became a lead", pctv(c.leads, c.n), pctv(r?.leads ?? 0, r?.n ?? 0), "%"],
      ["Average engagement score", c.eng, r?.eng ?? 0, undefined],
      ["Average sessions", c.sess, r?.sess ?? 0, undefined],
      ["Average page views", c.pv, r?.pv ?? 0, undefined],
      ["Compared products", pctv(c.cmp, c.n), pctv(r?.cmp ?? 0, r?.n ?? 0), "%"],
      ["Downloaded something", pctv(c.dl, c.n), pctv(r?.dl ?? 0, r?.n ?? 0), "%"],
      ["Completed a video", pctv(c.vid, c.n), pctv(r?.vid ?? 0, r?.n ?? 0), "%"],
      ["Marketing consent", pctv(c.mkt, c.n), pctv(r?.mkt ?? 0, r?.n ?? 0), "%"],
    ];
    const table: Record<string, unknown>[] = [];
    const refs: Record<string, { c: ReturnType<Builder["f"]>; r: ReturnType<Builder["f"]>; idx: ReturnType<Builder["f"]> }> = {};
    for (const [name, cv, rv, unit] of metrics) {
      const a = b.f(`Cohort — ${name}`, cv, unit, "visitor_features");
      const z = b.f(`Everyone else — ${name}`, rv, unit, "visitor_features");
      const idx = b.f(`Index cohort vs rest — ${name}`, round(ratio(cv, rv), 2), "x", "visitor_features");
      refs[name] = { c: a, r: z, idx };
      table.push({ metric: name, cohort: a.txt, everyone_else: z.txt, index: idx.txt });
    }
    b.chart({ type: "table", title: "Cohort vs everyone else", data: table });
    b.chart({ type: "bar", title: "Cohort vs rest — funnel and actions", unit: "%", x: "label", data: metrics.filter((m) => m[3] === "%").map(([name, cv, rv]) => ({ label: name, cohort: cv, rest: rv })), series: [{ key: "cohort", label: "Cohort" }, { key: "rest", label: "Everyone else" }] });
    const cr = refs["Conversion rate"];
    b.kpi("Cohort conversion", cr.c);
    b.say(`They convert at ${b.c(cr.c)} vs ${b.c(cr.r)} for everyone else (${b.c(cr.idx)}), and ${b.c(refs["Marketing consent"].c)} have marketing consent — the activatable share.`);
    b.say(`Average engagement score is ${b.c(refs["Average engagement score"].c)} against ${b.c(refs["Average engagement score"].r)}.`);

    const mix = async (col: string) =>
      q.q<{ k: string; n: number }>(`select coalesce(${col}::text,'(unknown)') k, count(*)::int n from visitor_features vf where ${VF} and coalesce((${where}), false) group by 1 order by 2 desc limit 6`, base);
    const [aff, dev, geo, src] = await Promise.all([mix("vf.top_affinity"), mix("vf.primary_device"), mix("vf.geo_region"), mix("vf.first_source")]);
    b.chart({ type: "barlist", title: "Cohort top content affinity", x: "label", unit: "count", data: aff.map((a) => ({ label: titleCase(a.k), value: a.n })), series: [{ key: "value" }] });
    b.chart({ type: "barlist", title: "Cohort regions", x: "label", unit: "count", data: geo.map((a) => ({ label: a.k, value: a.n })), series: [{ key: "value" }] });
    if (aff[0]) b.f(`Cohort top affinity: ${aff[0].k} (share)`, pctv(aff[0].n, c.n), "%", "visitor_features");
    if (dev[0]) { const d = b.f(`Cohort primary device: ${dev[0].k} (share)`, pctv(dev[0].n, c.n), "%", "visitor_features"); b.say(`${titleCase(dev[0].k)} is their main device (${b.c(d)}).`); }
    if (src[0]) { const s2 = b.f(`Cohort top first-touch source: ${src[0].k} (share)`, pctv(src[0].n, c.n), "%", "visitor_features"); b.say(`Most first arrived via ${src[0].k} (${b.c(s2)}).`); }
    if (c.n < 100) b.caveats.push(`The cohort has only ${c.n} visitors — differences under ~10 points may be noise.`);
    b.caveats.push("Cohort vs rest is a descriptive comparison: the cohort was selected on behaviour, so its higher (or lower) conversion is not an effect of being in it.");
    b.next.push("Save the cohort as a segment to track it nightly and sync consented members to ad platforms.");
    return b.build(confFromN(Math.min(c.n, r?.n ?? 0), 100, 1000));
  },
};
