import type { Q } from "@/server/db";
import type { Assessment, AssessmentParams } from "../types";
import { Builder, confFromN, hasCompare, relDelta, titleCase } from "../helpers";
import { pctv, ratio, round } from "../stats";

const W = `tenant_id = $1 and started_at >= $2 and started_at < $3`;

type Eng = { n: number; visitors: number; pv: number; avg_dur: number; med_dur: number; engaged: number; bounce: number; scroll: number; conv: number };
async function engagement(q: Q, t: string, from: string, to: string) {
  return (await q.one<Eng>(
    `select count(*)::int n, count(distinct anon_id)::int visitors, coalesce(avg(page_views),0)::float pv, coalesce(avg(duration_s),0)::float avg_dur,
            coalesce(percentile_cont(0.5) within group (order by duration_s),0)::float med_dur,
            count(*) filter (where page_views >= 2 or duration_s >= 60)::int engaged,
            count(*) filter (where page_views <= 1 and duration_s < 30)::int bounce,
            coalesce(avg(max_scroll),0)::float scroll, count(*) filter (where converted)::int conv
       from session_rollup where ${W}`,
    [t, from, to],
  ))!;
}

export const engagementDepth: Assessment = {
  key: "engagement_depth",
  name: "Engagement Depth",
  question: "How deeply do visitors engage — pages, time, scroll — and is it improving?",
  category: "Engagement",
  method: "Session-level depth, duration, scroll and engaged-session rate from session_rollup, with period-over-period deltas.",
  task: "stat_narration",
  keywords: ["engage", "engagement", "depth", "time on site", "bounce", "scroll", "pages per session", "attention"],
  async compute(q, t, p: AssessmentParams) {
    const b = new Builder();
    const cur = await engagement(q, t, p.from, p.to);
    const prev = hasCompare(p) ? await engagement(q, t, p.compareFrom!, p.compareTo!) : null;
    const engRate = pctv(cur.engaged, cur.n);
    const f1 = b.f("Sessions in period", cur.n, undefined, "session_rollup");
    const f2 = b.f("Unique visitors", cur.visitors, undefined, "session_rollup");
    const f3 = b.f("Engaged-session rate (≥2 pages or ≥60s)", engRate, "%", "session_rollup");
    const f4 = b.f("Average pages per session", cur.pv, undefined, "session_rollup");
    const f5 = b.f("Median session duration", round(cur.med_dur, 0), "s", "session_rollup");
    const f6 = b.f("Bounce rate (1 page, <30s)", pctv(cur.bounce, cur.n), "%", "session_rollup");
    const f7 = b.f("Average max scroll depth", cur.scroll, "%", "session_rollup");
    b.kpi("Engaged sessions", f3, prev ? engRate - pctv(prev.engaged, prev.n) : null, "pts");
    b.kpi("Pages / session", f4, prev ? relDelta(cur.pv, prev.pv) : null, "%");
    b.kpi("Median duration", f5, prev ? relDelta(cur.med_dur, prev.med_dur) : null, "%");
    b.kpi("Bounce rate", f6, prev ? pctv(cur.bounce, cur.n) - pctv(prev.bounce, prev.n) : null, "pts");
    b.say(`Across ${b.c(f1)} sessions from ${b.c(f2)} visitors, ${b.c(f3)} were engaged, with ${b.c(f4)} pages per session on average and a median duration of ${b.c(f5)}.`);
    b.say(`${b.c(f6)} of sessions bounced; visitors scrolled ${b.c(f7)} of the way down pages on average.`);
    if (prev && prev.n) {
      const d = b.f("Change in engaged-session rate vs previous period", round(engRate - pctv(prev.engaged, prev.n), 1), "pts", "session_rollup");
      const pn = b.f("Sessions in comparison period", prev.n, undefined, "session_rollup");
      b.say(`Against the previous period (${b.c(pn)} sessions) the engaged-session rate moved ${b.c(d)}.`);
    }

    const buckets = await q.q<{ bucket: string; n: number; conv: number }>(
      `select case when page_views <= 1 then '1' when page_views = 2 then '2' when page_views <= 5 then '3–5' when page_views <= 10 then '6–10' else '11+' end bucket,
              count(*)::int n, count(*) filter (where converted)::int conv
         from session_rollup where ${W} group by 1`,
      [t, p.from, p.to],
    );
    const order = ["1", "2", "3–5", "6–10", "11+"];
    buckets.sort((a, b2) => order.indexOf(a.bucket) - order.indexOf(b2.bucket));
    b.chart({ type: "bar", title: "Sessions by pages viewed", subtitle: "Conversion rate rises with depth", x: "label", data: buckets.map((r) => ({ label: `${r.bucket} pages`, sessions: r.n })), series: [{ key: "sessions", label: "Sessions" }], unit: "count" });
    const deep = buckets.filter((r) => ["6–10", "11+"].includes(r.bucket));
    const shallow = buckets.filter((r) => ["1", "2"].includes(r.bucket));
    const deepConv = pctv(deep.reduce((s, r) => s + r.conv, 0), deep.reduce((s, r) => s + r.n, 0));
    const shallowConv = pctv(shallow.reduce((s, r) => s + r.conv, 0), shallow.reduce((s, r) => s + r.n, 0));
    const fd = b.f("Conversion rate of sessions with 6+ pages", deepConv, "%", "session_rollup");
    const fs = b.f("Conversion rate of sessions with 1–2 pages", shallowConv, "%", "session_rollup");
    b.say(`Depth tracks intent: sessions with 6+ pages convert at ${b.c(fd)} against ${b.c(fs)} for 1–2 page sessions.`);

    const dev = await q.q<{ device: string; n: number; engaged: number; conv: number; dur: number }>(
      `select coalesce(device,'unknown') device, count(*)::int n, count(*) filter (where page_views >= 2 or duration_s >= 60)::int engaged,
              count(*) filter (where converted)::int conv, coalesce(percentile_cont(0.5) within group (order by duration_s),0)::float dur
         from session_rollup where ${W} group by 1 order by 2 desc`,
      [t, p.from, p.to],
    );
    b.chart({ type: "bar", title: "Engaged-session rate by device", x: "label", unit: "%", data: dev.map((d) => ({ label: titleCase(d.device), engaged: pctv(d.engaged, d.n), converted: pctv(d.conv, d.n) })), series: [{ key: "engaged", label: "Engaged %" }, { key: "converted", label: "Converted %" }] });
    for (const d of dev.slice(0, 3)) b.f(`Engaged-session rate — ${d.device}`, pctv(d.engaged, d.n), "%", "session_rollup");

    const scroll = await q.q<{ depth: string; n: number }>(
      `select dim_value depth, sum(value)::int n from event_rollup where tenant_id = $1 and period = 'day' and metric = 'scroll_depth' and period_start >= date_trunc('day', $2::timestamptz) and period_start < $3 group by 1`,
      [t, p.from, p.to],
    );
    const sc = scroll.filter((s) => /^\d+$/.test(s.depth)).sort((a, b2) => Number(a.depth) - Number(b2.depth));
    if (sc.length) {
      b.chart({ type: "funnel", title: "Scroll-depth milestones reached", x: "label", data: sc.map((s) => ({ label: `${s.depth}%`, value: s.n })), series: [{ key: "value" }] });
      const top = sc.find((s) => s.depth === "25")?.n ?? sc[0].n;
      const full = sc.find((s) => s.depth === "100")?.n ?? 0;
      if (top) b.f("Scroll events reaching 100% as a share of 25%", pctv(full, top), "%", "event_rollup:scroll_depth");
    }
    if (cur.n < 300) b.caveats.push(`Only ${cur.n} sessions in this period — rates can swing by several points on small samples.`);
    b.caveats.push("Duration is measured between first and last event (plus reported time-on-page), so single-page sessions understate true reading time.");
    b.next.push("Compare against the previous period to separate trend from noise.", "Break engagement down by landing page to find which entry points under-deliver.");
    return b.build(confFromN(cur.n));
  },
};

export const funnelPath: Assessment = {
  key: "funnel_path",
  name: "Funnel & Path",
  question: "Where do sessions drop off, and which page sequences precede conversion versus exit?",
  category: "Journeys",
  method: "Furthest-stage-reached funnel from session_rollup, plus the last three (de-duplicated) pages of converting vs exiting sessions with over-representation lift.",
  task: "stat_narration",
  keywords: ["funnel", "drop", "path", "journey", "sequence", "exit", "abandon", "leak", "step"],
  async compute(q, t, p) {
    const b = new Builder();
    const st = (await q.one<Record<string, number>>(
      `with s as (
         select case when converted then 5 when form_starts > 0 then 4 when calc_uses + dealer_locator + whatsapp > 0 then 3
                     when cardinality(products) > 0 or comparisons > 0 then 2 when page_views >= 2 or duration_s >= 60 then 1 else 0 end stage
           from session_rollup where ${W})
       select count(*)::int s0, count(*) filter (where stage>=1)::int s1, count(*) filter (where stage>=2)::int s2,
              count(*) filter (where stage>=3)::int s3, count(*) filter (where stage>=4)::int s4, count(*) filter (where stage>=5)::int s5 from s`,
      [t, p.from, p.to],
    ))!;
    const labels = ["Sessions", "Engaged", "Viewed a product", "High-intent action", "Started a form", "Converted"];
    const vals = [st.s0, st.s1, st.s2, st.s3, st.s4, st.s5];
    b.chart({ type: "funnel", title: "Furthest stage reached per session", x: "label", data: labels.map((l, i) => ({ label: l, value: vals[i] })), series: [{ key: "value" }] });
    const refs = labels.map((l, i) => b.f(`Sessions reaching: ${l}`, vals[i], undefined, "session_rollup"));
    const steps = labels.slice(1).map((l, i) => ({ l, from: labels[i], rate: pctv(vals[i + 1], vals[i]), drop: 100 - pctv(vals[i + 1], vals[i]) }));
    const stepRefs = steps.map((s) => b.f(`Step conversion ${s.from} → ${s.l}`, s.rate, "%", "session_rollup"));
    const worstI = steps.map((s, i) => ({ i, d: s.drop })).slice(1).sort((a, c) => c.d - a.d)[0]?.i ?? 0;
    const overall = b.f("Session conversion rate", pctv(st.s5, st.s0), "%", "session_rollup");
    b.kpi("Sessions", refs[0]);
    b.kpi("Conversion rate", overall);
    b.kpi("Reached high intent", b.f("Share of sessions reaching a high-intent action", pctv(st.s3, st.s0), "%", "session_rollup"));
    b.say(`Of ${b.c(refs[0])} sessions, ${b.c(refs[5])} converted — a session conversion rate of ${b.c(overall)}.`);
    b.say(`The steepest leak after engagement is ${steps[worstI].from} → ${steps[worstI].l}, where only ${b.c(stepRefs[worstI])} continue.`);

    const rows = await q.q<{ path: string[]; converted: boolean }>(
      `select path, converted from session_rollup where ${W} and cardinality(path) >= 2 order by started_at desc limit 50000`,
      [t, p.from, p.to],
    );
    const seqOf = (path: string[]) => {
      const c: string[] = [];
      for (const x of path) if (c[c.length - 1] !== x) c.push(x);
      return c.slice(-3).join(" → ");
    };
    const conv = new Map<string, number>();
    const exit = new Map<string, number>();
    let nc = 0, ne = 0;
    for (const r of rows) {
      const s = seqOf(r.path);
      if (!s.includes("→")) continue;
      if (r.converted) { conv.set(s, (conv.get(s) ?? 0) + 1); nc++; } else { exit.set(s, (exit.get(s) ?? 0) + 1); ne++; }
    }
    const topC = [...conv.entries()].sort((a, c) => c[1] - a[1]).slice(0, 6);
    const topE = [...exit.entries()].sort((a, c) => c[1] - a[1]).slice(0, 6);
    b.chart({ type: "table", title: "Top pre-conversion sequences (last 3 pages)", data: topC.map(([seq, n]) => ({ sequence: seq, sessions: n, share: `${pctv(n, nc)}%`, share_of_exits: `${pctv(exit.get(seq) ?? 0, ne)}%` })) });
    b.chart({ type: "table", title: "Top pre-exit sequences (non-converting)", data: topE.map(([seq, n]) => ({ sequence: seq, sessions: n, share: `${pctv(n, ne)}%` })) });
    if (topC[0]) {
      const fc = b.f(`Most common pre-conversion sequence: ${topC[0][0]} (share of converting sessions)`, pctv(topC[0][1], nc), "%", "session_rollup");
      b.say(`The most common route into conversion is ${topC[0][0]}, ending ${b.c(fc)} of converting journeys.`);
    }
    if (topE[0]) {
      const fe = b.f(`Most common pre-exit sequence: ${topE[0][0]} (share of exiting sessions)`, pctv(topE[0][1], ne), "%", "session_rollup");
      b.say(`Non-converting multi-page sessions most often end on ${topE[0][0]} (${b.c(fe)}).`);
    }
    // Sequences over-represented before conversion (min 15 converting sessions).
    const lifts = [...conv.entries()].filter(([, n]) => n >= 15).map(([s, n]) => ({ s, n, lift: ratio(n / nc, ((exit.get(s) ?? 0) + 0.5) / ne) })).sort((a, c) => c.lift - a.lift);
    if (lifts[0]) {
      const fl = b.f(`Over-representation of "${lifts[0].s}" before conversion vs before exit`, lifts[0].lift, "x", "session_rollup");
      b.say(`${lifts[0].s} is ${b.c(fl)} more common before conversion than before exit — a strong candidate path to promote.`);
    }
    const exits = await q.q<{ page: string; n: number }>(
      `select exit_page page, count(*)::int n from session_rollup where ${W} and not converted and exit_page is not null group by 1 order by 2 desc limit 8`,
      [t, p.from, p.to],
    );
    b.chart({ type: "barlist", title: "Top exit pages (non-converting sessions)", x: "label", data: exits.map((e) => ({ label: e.page, value: e.n })), series: [{ key: "value" }], unit: "count" });
    b.caveats.push("Paths are page views only (up to 40 per session); in-page actions such as calculator use are counted as funnel stages, not path steps.");
    b.caveats.push("Sequence shares describe association with conversion, not cause — a page on the converting path may simply be where ready buyers go.");
    if (nc < 100) b.caveats.push(`Only ${nc} converting multi-page sessions — sequence rankings beyond the top few are unstable.`);
    b.next.push("A/B test the leakiest step (e.g., surfacing the next action earlier) to establish causality.");
    return b.build(confFromN(st.s0, 500, 3000));
  },
};

export const contentAffinity: Assessment = {
  key: "content_affinity",
  name: "Content Affinity",
  question: "Which topics, products, videos and downloads draw attention — and which ones travel with conversion?",
  category: "Content & search",
  method: "Sessions and visitors per topic/product from session_rollup with conversion lift vs baseline; video completes and downloads from event_rollup.",
  task: "stat_narration",
  keywords: ["content", "topic", "affinity", "video", "download", "brochure", "article", "blog", "interest", "product interest"],
  async compute(q, t, p) {
    const b = new Builder();
    const base = (await q.one<{ n: number; conv: number }>(`select count(*)::int n, count(*) filter (where converted)::int conv from session_rollup where ${W}`, [t, p.from, p.to]))!;
    const baseRate = pctv(base.conv, base.n);
    const fb = b.f("Baseline session conversion rate", baseRate, "%", "session_rollup");
    const unnest = (col: "topics" | "products") =>
      q.q<{ k: string; n: number; v: number; conv: number }>(
        `select x k, count(*)::int n, count(distinct anon_id)::int v, count(*) filter (where converted)::int conv
           from session_rollup, unnest(${col}) x where ${W} group by 1 order by 2 desc limit 15`,
        [t, p.from, p.to],
      );
    const topics = await unnest("topics");
    const products = await unnest("products");
    b.chart({ type: "hbar", title: "Sessions touching each topic", x: "label", unit: "count", data: topics.map((r) => ({ label: titleCase(r.k), sessions: r.n })), series: [{ key: "sessions", label: "Sessions" }] });
    b.chart({
      type: "table",
      title: "Topic and product conversion lift",
      data: [...topics.map((r) => ({ ...r, kind: "Topic" })), ...products.map((r) => ({ ...r, kind: "Product" }))].map((r) => ({ item: r.kind === "Topic" ? titleCase(r.k) : r.k, kind: r.kind, sessions: r.n, visitors: r.v, conversion: `${pctv(r.conv, r.n)}%`, lift: `${round(ratio(pctv(r.conv, r.n), baseRate), 2)}×` })),
    });
    if (topics[0]) {
      const ft = b.f(`Most-engaged topic: ${topics[0].k} (sessions)`, topics[0].n, undefined, "session_rollup");
      b.kpi(`Top topic · ${titleCase(topics[0].k)}`, ft);
      b.say(`${titleCase(topics[0].k)} is the most-read topic, appearing in ${b.c(ft)} sessions.`);
    }
    const lifted = topics.filter((r) => r.n >= 50).map((r) => ({ ...r, lift: ratio(pctv(r.conv, r.n), baseRate) })).sort((a, c) => c.lift - a.lift);
    if (lifted[0]) {
      const fr = b.f(`Conversion rate of sessions touching "${lifted[0].k}"`, pctv(lifted[0].conv, lifted[0].n), "%", "session_rollup");
      const fl = b.f(`Conversion lift of "${lifted[0].k}" vs baseline`, lifted[0].lift, "x", "session_rollup");
      b.say(`Sessions touching ${titleCase(lifted[0].k)} convert at ${b.c(fr)} vs a ${b.c(fb)} baseline (${b.c(fl)}).`);
      const low = lifted[lifted.length - 1];
      if (low && low.k !== lifted[0].k) {
        const fw = b.f(`Conversion lift of "${low.k}" vs baseline`, low.lift, "x", "session_rollup");
        b.say(`${titleCase(low.k)} draws readers but the weakest conversion association (${b.c(fw)}).`);
      }
    }
    if (products[0]) {
      const fp = b.f(`Most-viewed product: ${products[0].k} (sessions)`, products[0].n, undefined, "session_rollup");
      b.kpi(`Top product · ${products[0].k}`, fp);
      b.say(`${products[0].k} leads product interest with ${b.c(fp)} sessions.`);
    }
    const rng = [t, p.from, p.to];
    const ev = (metric: string) =>
      q.q<{ k: string; n: number }>(
        `select dim_value k, sum(value)::int n from event_rollup where tenant_id = $1 and period = 'day' and metric = '${metric}' and period_start >= date_trunc('day', $2::timestamptz) and period_start < $3 group by 1 order by 2 desc limit 10`,
        rng,
      );
    const starts = await ev("video_starts");
    const completes = await ev("video_completes");
    if (starts.length) {
      b.chart({ type: "bar", title: "Video starts vs completes", x: "label", unit: "count", data: starts.map((s) => ({ label: titleCase(s.k), starts: s.n, completes: completes.find((c) => c.k === s.k)?.n ?? 0 })), series: [{ key: "starts", label: "Starts" }, { key: "completes", label: "Completes" }] });
      const best = starts.map((s) => ({ k: s.k, r: pctv(completes.find((c) => c.k === s.k)?.n ?? 0, s.n) })).sort((a, c) => c.r - a.r)[0];
      const fv = b.f(`Best video completion rate: ${best.k}`, best.r, "%", "event_rollup:video_completes");
      b.say(`${titleCase(best.k)} holds viewers best, with ${b.c(fv)} of starts watched to the end.`);
    }
    const dls = await ev("downloads");
    if (dls.length) {
      b.chart({ type: "donut", title: "Downloads by type", x: "label", data: dls.map((d) => ({ label: titleCase(d.k), value: d.n })), series: [{ key: "value" }] });
      const fdl = b.f(`Most-downloaded asset type: ${dls[0].k}`, dls[0].n, undefined, "event_rollup:downloads");
      b.say(`${titleCase(dls[0].k)} is the most-downloaded asset (${b.c(fdl)} downloads).`);
    }
    b.caveats.push("Topic lift compares sessions that touched a topic with all sessions; heavy researchers touch many topics, so lifts overlap and are not additive.");
    b.next.push("Cross-reference with lead outcomes (Post-Conversion Correlation) to see which content precedes real sales, not just form fills.");
    return b.build(confFromN(base.n));
  },
};
