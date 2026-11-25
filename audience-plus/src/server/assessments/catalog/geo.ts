import type { Assessment } from "../types";
import { Builder, confFromN, minConf } from "../helpers";
import { median, pctv, ratio, round } from "../stats";
import { firstResponseMins, firstResponseUsable } from "@/server/leads/response-time";

const W = `tenant_id = $1 and started_at >= $2 and started_at < $3`;
const MIN_SESSIONS = 100;

/** A rate with an empty denominator is unknown, not 0% — `Builder.f` renders null as "n/a". */
const rate = (a: number, b: number) => (b > 0 ? pctv(a, b) : null);
/** Where a region row's numbers came from, so session-only and lead-only rows are never mixed silently. */
type RegionSource = "sessions" | "leads" | "sessions+leads";
const SOURCE_LABEL: Record<RegionSource, string> = { sessions: "website only", leads: "leads only", "sessions+leads": "website + leads" };

export const geoQuality: Assessment = {
  key: "geo_quality",
  name: "Geo-Quality",
  question: "Which regions and cities bring engaged, converting visitors — and leads that actually buy?",
  category: "Geography & time",
  method: "Region × engagement/conversion from session_rollup joined with lead volume and dealer outcomes; cities with a focus comparison when a place is named.",
  task: "stat_narration",
  keywords: ["region", "city", "state", "geo", "location", "where", "chennai", "bengaluru", "bangalore", "mumbai", "pune", "delhi", "hyderabad", "market"],
  async compute(q, t, p) {
    const b = new Builder();
    const regions = await q.q<{ region: string; n: number; engaged: number; conv: number; visitors: number }>(
      `select coalesce(geo_region,'(unknown)') region, count(*)::int n, count(*) filter (where page_views >= 2 or duration_s >= 60)::int engaged,
              count(*) filter (where converted)::int conv, count(distinct anon_id)::int visitors
         from session_rollup where ${W} group by 1 order by 2 desc`,
      [t, p.from, p.to],
    );
    const leads = await q.q<{ region: string; leads: number; outcomes: number; won: number }>(
      `select coalesce(l.region,'(unknown)') region, count(*)::int leads, count(o.lead_id)::int outcomes, count(*) filter (where o.converted)::int won
         from leads l left join deal_outcomes o on o.lead_id = l.id where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < $3 group by 1`,
      [t, p.from, p.to],
    );
    const n = regions.reduce((s, r) => s + r.n, 0);
    const conv = regions.reduce((s, r) => s + r.conv, 0);
    const totOut = leads.reduce((s, r) => s + r.outcomes, 0);
    const totWon = leads.reduce((s, r) => s + r.won, 0);
    const fAll = b.f("Overall session conversion rate", rate(conv, n), "%", "session_rollup");
    const fWon = b.f("Overall lead→sale rate (leads with a recorded outcome)", rate(totWon, totOut), "%", "deal_outcomes");
    const fOut = b.f("Leads with a recorded dealer outcome", totOut, undefined, "deal_outcomes");
    b.kpi("Session conversion", fAll);
    b.kpi("Lead→sale rate", fWon);
    // Region rows are the UNION of the two sources, not "sessions, with leads merged in". With no
    // tag there are no sessions at all, and building rows from session_rollup alone withheld every
    // region answer from a brand that had 200 dealer outcomes on file. Each row says where it came
    // from, so a lead-only region is never read as if it had website numbers.
    const keys = [...new Set([...regions.map((r) => r.region), ...leads.map((r) => r.region)])];
    const rows = keys.map((region) => {
      const s = regions.find((x) => x.region === region);
      const l = leads.find((x) => x.region === region);
      return {
        region, n: s?.n ?? 0, engaged: s?.engaged ?? 0, conv: s?.conv ?? 0, visitors: s?.visitors ?? 0,
        leads: l?.leads ?? 0, outcomes: l?.outcomes ?? 0, won: l?.won ?? 0,
        source: (s && l ? "sessions+leads" : s ? "sessions" : "leads") as RegionSource,
      };
    }).sort((a, c) => c.n - a.n || c.outcomes - a.outcomes || c.leads - a.leads);
    b.chart({
      type: "table",
      title: "Region quality",
      subtitle: "One row per region from website sessions, lead records, or both — the source column says which.",
      data: rows.slice(0, 16).map((r) => ({
        region: r.region + (r.n > 0 && r.n < MIN_SESSIONS ? " (small)" : ""),
        source: SOURCE_LABEL[r.source],
        sessions: r.n,
        engaged: r.n ? `${pctv(r.engaged, r.n)}%` : "—",
        conversion: r.n ? `${pctv(r.conv, r.n)}%` : "—",
        index: r.n && conv && n ? `${round(ratio(pctv(r.conv, r.n), pctv(conv, n)), 2)}×` : "—",
        leads: r.leads,
        lead_to_sale: r.outcomes >= 10 ? `${pctv(r.won, r.outcomes)}%` : "—",
      })),
    });
    const big = rows.filter((r) => r.n >= MIN_SESSIONS && r.region !== "(unknown)");
    b.chart({ type: "bar", title: "Conversion and engagement by region", unit: "%", x: "label", data: big.slice(0, 10).map((r) => ({ label: r.region, engaged: pctv(r.engaged, r.n), converted: pctv(r.conv, r.n) })), series: [{ key: "converted", label: "Converted %" }, { key: "engaged", label: "Engaged %" }] });
    const byConv = [...big].sort((a, c) => ratio(c.conv, c.n) - ratio(a.conv, a.n));
    if (byConv.length >= 2) {
      const hi = byConv[0], lo = byConv[byConv.length - 1];
      const fh = b.f(`Highest-converting region: ${hi.region}`, pctv(hi.conv, hi.n), "%", "session_rollup");
      const fhn = b.f(`${hi.region} — sessions`, hi.n, undefined, "session_rollup");
      const fl = b.f(`Lowest-converting region: ${lo.region}`, pctv(lo.conv, lo.n), "%", "session_rollup");
      const fln = b.f(`${lo.region} — sessions`, lo.n, undefined, "session_rollup");
      b.say(`Session conversion averages ${b.c(fAll)}; ${hi.region} leads at ${b.c(fh)} (${b.c(fhn)} sessions) and ${lo.region} trails at ${b.c(fl)} (${b.c(fln)} sessions).`);
    }
    const MIN_REGION_OUTCOMES = 20;
    const byWon = rows.filter((r) => r.outcomes >= MIN_REGION_OUTCOMES && r.region !== "(unknown)").sort((a, c) => ratio(c.won, c.outcomes) - ratio(a.won, a.outcomes));
    if (byWon.length >= 2) {
      const hi = byWon[0], lo = byWon[byWon.length - 1];
      const fh = b.f(`Best lead→sale region: ${hi.region} (${hi.outcomes} outcomes)`, pctv(hi.won, hi.outcomes), "%", "deal_outcomes");
      const fl = b.f(`Weakest lead→sale region: ${lo.region} (${lo.outcomes} outcomes)`, pctv(lo.won, lo.outcomes), "%", "deal_outcomes");
      b.say(`Downstream, ${b.c(fOut)} leads have dealer outcomes (${b.c(fWon)} sold). ${hi.region} closes best at ${b.c(fh)}; ${lo.region} closes least at ${b.c(fl)}.`);
      b.chart({
        type: "hbar", title: "Lead→sale rate by region", subtitle: `Regions with ${MIN_REGION_OUTCOMES}+ recorded dealer outcomes — from lead records, no website data needed.`, unit: "%", x: "label",
        data: byWon.map((r) => ({ label: `${r.region} (${r.outcomes})`, value: pctv(r.won, r.outcomes) })),
        series: [{ key: "value", label: "Lead→sale %" }],
      });
    } else if (totOut >= MIN_REGION_OUTCOMES) {
      b.caveats.push(`${totOut} dealer outcomes are on file, but fewer than two regions have the ${MIN_REGION_OUTCOMES}+ needed to be ranked against each other — ${rows.filter((r) => r.outcomes > 0).length} region(s) carry outcomes at all.`);
    } else b.caveats.push(`Too few recorded dealer outcomes per region (need ${MIN_REGION_OUTCOMES}+) to rank regions on lead→sale rate — ${totOut} outcome(s) on file.`);
    const leadOnly = rows.filter((r) => r.source === "leads").length;
    if (leadOnly && !n) b.caveats.push(`No website sessions in this period, so every region row comes from lead and outcome records only (${leadOnly} region(s)); engagement and session-conversion columns read "—" rather than 0%.`);
    else if (leadOnly) b.caveats.push(`${leadOnly} region(s) have leads but no website sessions in this period — their website columns read "—", not 0%.`);

    // Focus: a place named in the question.
    const focus = p.focus?.city ?? p.focus?.region;
    if (focus) {
      const col = p.focus?.city ? "geo_city" : "geo_region";
      const lcol = p.focus?.city ? "city" : "region";
      const s = (await q.one<{ fn: number; fc: number; fe: number; rn: number; rc: number; re: number }>(
        `select count(*) filter (where ${col} = $4)::int fn, count(*) filter (where ${col} = $4 and converted)::int fc, count(*) filter (where ${col} = $4 and (page_views >= 2 or duration_s >= 60))::int fe,
                count(*) filter (where ${col} is distinct from $4)::int rn, count(*) filter (where ${col} is distinct from $4 and converted)::int rc, count(*) filter (where ${col} is distinct from $4 and (page_views >= 2 or duration_s >= 60))::int re
           from session_rollup where ${W}`,
        [t, p.from, p.to, focus],
      ))!;
      const l = await q.q<{ inf: boolean; leads: number; outcomes: number; won: number; resp: number[] }>(
        // Only observed, plausible first contacts feed the response median — never a synthesised one.
        `select (l.${lcol} = $4) inf, count(*)::int leads, count(o.lead_id)::int outcomes, count(*) filter (where o.converted)::int won,
                coalesce(array_agg(${firstResponseMins("l")}) filter (where ${firstResponseUsable("l")}), '{}')::float8[] resp
           from leads l left join deal_outcomes o on o.lead_id = l.id where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < $3 group by 1`,
        [t, p.from, p.to, focus],
      );
      const fl = l.find((x) => x.inf), rl = l.find((x) => !x.inf);
      const a1 = b.f(`${focus} — sessions`, s.fn, undefined, "session_rollup");
      const a2 = b.f(`${focus} — session conversion rate`, rate(s.fc, s.fn), "%", "session_rollup");
      const a3 = b.f(`Everywhere else — session conversion rate`, rate(s.rc, s.rn), "%", "session_rollup");
      const a4 = b.f(`${focus} — engaged-session rate`, rate(s.fe, s.fn), "%", "session_rollup");
      const a5 = b.f(`Everywhere else — engaged-session rate`, rate(s.re, s.rn), "%", "session_rollup");
      b.say(`**${focus}**: ${b.c(a1)} sessions converting at ${b.c(a2)} vs ${b.c(a3)} elsewhere; engaged rate ${b.c(a4)} vs ${b.c(a5)}.`);
      if (fl) {
        const a6 = b.f(`${focus} — leads with outcomes`, fl.outcomes, undefined, "deal_outcomes");
        const a7 = b.f(`${focus} — lead→sale rate`, rate(fl.won, fl.outcomes), "%", "deal_outcomes");
        const a8 = b.f(`Everywhere else — lead→sale rate`, rate(rl?.won ?? 0, rl?.outcomes ?? 0), "%", "deal_outcomes");
        const m1 = b.f(`${focus} — median minutes to first dealer contact`, fl.resp.length ? round(median(fl.resp), 0) : null, "min", "leads");
        const m2 = b.f(`Everywhere else — median minutes to first dealer contact`, rl?.resp.length ? round(median(rl.resp), 0) : null, "min", "leads");
        b.say(`Of ${b.c(a6)} ${focus} leads with a recorded outcome, ${b.c(a7)} bought, against ${b.c(a8)} elsewhere; dealers first responded in a median ${b.c(m1)} vs ${b.c(m2)}.`);
        const reasons = await q.q<{ reason: string; n: number }>(
          `select coalesce(o.lost_reason,'(not given)') reason, count(*)::int n from leads l join deal_outcomes o on o.lead_id = l.id
            where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < $3 and l.${lcol} = $4 and not o.converted group by 1 order by 2 desc limit 6`,
          [t, p.from, p.to, focus],
        );
        if (reasons.length) {
          const lost = reasons.reduce((s2, r) => s2 + r.n, 0);
          b.chart({ type: "barlist", title: `${focus} — why leads were lost`, x: "label", unit: "count", data: reasons.map((r) => ({ label: r.reason, value: r.n })), series: [{ key: "value" }] });
          const r0 = b.f(`${focus} — top lost reason: ${reasons[0].reason} (share of lost)`, pctv(reasons[0].n, lost), "%", "deal_outcomes");
          b.say(`The most common loss reason there is “${reasons[0].reason}” (${b.c(r0)} of lost leads).`);
        }
        if (fl.outcomes < 30) b.caveats.push(`${focus} has only ${fl.outcomes} leads with outcomes — its lead→sale rate has a wide margin of error (roughly ±${Math.round(100 / Math.sqrt(Math.max(1, fl.outcomes)))} points).`);
      } else b.caveats.push(`No leads from ${focus} in this period.`);
    }
    if (n) b.caveats.push("Website geography comes from IP/session context at session start; VPNs and mobile carrier routing misplace a share of visitors.");
    if (rows.some((r) => r.source !== "sessions")) b.caveats.push("Lead geography is the city/state on the lead record itself (what the customer or the dealer entered), not an IP lookup.");
    b.next.push("Record dealer outcomes for more leads — region comparisons on real sales need 30+ outcomes per region.");
    // Confidence rests on whichever sample the answer actually used: sessions when there are any,
    // otherwise the lead records (which is the whole answer in no-tag mode).
    return b.build(n ? minConf(confFromN(n), totOut >= 100 ? "high" : "medium") : confFromN(totOut, 100, 500));
  },
};

const ACTIONS: [string, string[]][] = [
  ["Dealer locator", ["dealer_locator_used", "dealer_selected", "get_directions_click"]],
  ["Price calculator", ["price_calculator_use"]],
  ["WhatsApp", ["whatsapp_click_to_chat"]],
  ["Form starts", ["form_view"]],
  ["Call / callback", ["tel_link_click", "callback_request"]],
];

export const geoActionDensity: Assessment = {
  key: "geo_action",
  name: "Geo Action Density",
  question: "Where are high-intent actions — dealer locator, calculator, downloads, WhatsApp, form starts — most concentrated per visit?",
  category: "Geography & time",
  method: "event_rollup geo_action (region × action) and session_rollup downloads, normalised per 1,000 sessions per region, with an index vs the all-region rate.",
  task: "stat_narration",
  keywords: ["dealer locator", "density", "high intent", "whatsapp", "calculator", "per region", "hotspot", "demand map", "where", "downloads"],
  async compute(q, t, p) {
    const b = new Builder();
    const sessions = await q.q<{ region: string; n: number; dl: number }>(
      `select coalesce(geo_region,'(unknown)') region, count(*)::int n, sum(downloads)::int dl from session_rollup where ${W} group by 1 order by 2 desc`,
      [t, p.from, p.to],
    );
    const acts = await q.q<{ k: string; n: number }>(
      `select dim_value k, sum(value)::int n from event_rollup where tenant_id = $1 and period = 'day' and metric = 'geo_action' and period_start >= date_trunc('day', $2::timestamptz) and period_start < $3 group by 1`,
      [t, p.from, p.to],
    );
    const count = (region: string | null, types: string[]) =>
      acts.filter((a) => { const [r, e] = a.k.split("|"); return (region === null || r === region) && types.includes(e); }).reduce((s, a) => s + a.n, 0);
    const total = sessions.reduce((s, r) => s + r.n, 0);
    const cols = [...ACTIONS.map((a) => a[0]), "Downloads"];
    const rate = (region: string | null, col: string) => {
      const n = region === null ? total : sessions.find((s) => s.region === region)?.n ?? 0;
      const v = col === "Downloads" ? (region === null ? sessions.reduce((s, r) => s + r.dl, 0) : sessions.find((s) => s.region === region)?.dl ?? 0) : count(region, ACTIONS.find((a) => a[0] === col)![1]);
      return round(1000 * ratio(v, n), 1);
    };
    const ft = b.f("Sessions analysed", total, undefined, "session_rollup");
    const overall: Record<string, ReturnType<Builder["f"]>> = {};
    for (const c of cols) overall[c] = b.f(`All regions — ${c} per 1,000 sessions`, rate(null, c), undefined, c === "Downloads" ? "session_rollup" : "event_rollup:geo_action");
    b.kpi("Dealer locator / 1k", overall["Dealer locator"]);
    b.kpi("Calculator / 1k", overall["Price calculator"]);
    b.kpi("WhatsApp / 1k", overall["WhatsApp"]);
    b.say(`Across ${b.c(ft)} sessions, every 1,000 visits produce ${b.c(overall["Dealer locator"])} dealer-locator actions, ${b.c(overall["Price calculator"])} calculator uses, ${b.c(overall["WhatsApp"])} WhatsApp clicks and ${b.c(overall["Form starts"])} form starts.`);
    const regs = sessions.filter((s) => s.n >= MIN_SESSIONS && s.region !== "(unknown)").slice(0, 12);
    b.chart({ type: "heatmap", title: "High-intent actions per 1,000 sessions", subtitle: `Regions with ${MIN_SESSIONS}+ sessions`, x: "row", value: "value", rows: regs.map((r) => r.region), cols, data: regs.flatMap((r) => cols.map((c) => ({ row: r.region, col: c, value: rate(r.region, c) }))) });
    for (const c of ["Dealer locator", "Price calculator", "WhatsApp", "Form starts"]) {
      const sorted = regs.map((r) => ({ r: r.region, v: rate(r.region, c) })).sort((a, z) => z.v - a.v);
      if (!sorted.length || !overall[c].value) continue;
      const top = sorted[0];
      const fr = b.f(`Highest ${c} density: ${top.r} (per 1,000 sessions)`, top.v, undefined, "event_rollup:geo_action");
      const fi = b.f(`${top.r} ${c} index vs all regions`, round(ratio(top.v, Number(overall[c].value)), 2), "x", "event_rollup:geo_action");
      b.say(`${c} demand is densest in ${top.r}: ${b.c(fr)} per 1,000 sessions, ${b.c(fi)} the all-region rate.`);
    }
    b.chart({ type: "hbar", title: "Dealer-locator actions per 1,000 sessions", x: "label", data: regs.map((r) => ({ label: r.region, value: rate(r.region, "Dealer locator") })).sort((a, z) => z.value - a.value), series: [{ key: "value", label: "Per 1k sessions" }] });
    b.caveats.push("Densities count actions, not people — one visitor using the dealer locator three times counts three times.");
    b.caveats.push(`Regions with fewer than ${MIN_SESSIONS} sessions are left out of the ranking to avoid small-sample extremes.`);
    b.next.push("Compare densities with dealer coverage per region: high-density regions with few dealers are expansion or capacity candidates.");
    return b.build(confFromN(total));
  },
};
