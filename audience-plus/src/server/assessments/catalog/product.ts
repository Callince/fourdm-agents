import type { Assessment } from "../types";
import { Builder, confFromN, titleCase } from "../helpers";
import { pctv, ratio, round } from "../stats";

const W = `tenant_id = $1 and started_at >= $2 and started_at < $3`;
const ER = `tenant_id = $1 and period = 'day' and period_start >= date_trunc('day', $2::timestamptz) and period_start < $3`;

export const considerationSet: Assessment = {
  key: "consideration_set",
  name: "Consideration Set",
  question: "Which products do visitors consider together, and which pairings go on to convert?",
  category: "Journeys",
  method: "Product co-occurrence within sessions (session_rollup.products): pair support, lift = P(A∩B) / (P(A)·P(B)), and conversion rate of sessions holding the pair.",
  task: "stat_narration",
  keywords: ["compare", "comparison", "consideration", "together", "vs", "versus", "product pair", "cross", "alternative", "model"],
  async compute(q, t, p) {
    const b = new Builder();
    const base = (await q.one<{ n: number; multi: number; mconv: number; single: number; sconv: number; cmp: number }>(
      `select count(*)::int n, count(*) filter (where cardinality(products) >= 2)::int multi, count(*) filter (where cardinality(products) >= 2 and converted)::int mconv,
              count(*) filter (where cardinality(products) = 1)::int single, count(*) filter (where cardinality(products) = 1 and converted)::int sconv,
              count(*) filter (where comparisons > 0)::int cmp
         from session_rollup where ${W} and cardinality(products) > 0`,
      [t, p.from, p.to],
    ))!;
    const pairs = await q.q<{ a: string; b: string; n: number; conv: number; na: number; nb: number }>(
      `with s as (select products, converted from session_rollup where ${W} and cardinality(products) > 0),
            m as (select x, count(*)::int n from s, unnest(products) x group by 1),
            pr as (select a, b2 b, count(*)::int n, count(*) filter (where converted)::int conv from s, unnest(products) a, unnest(products) b2 where a < b2 group by 1, 2)
       select pr.a, pr.b, pr.n, pr.conv, ma.n na, mb.n nb from pr join m ma on ma.x = pr.a join m mb on mb.x = pr.b order by pr.n desc limit 20`,
      [t, p.from, p.to],
    );
    const f1 = b.f("Sessions with at least one product viewed", base.n, undefined, "session_rollup");
    const f2 = b.f("Share of product sessions considering 2+ products", pctv(base.multi, base.n), "%", "session_rollup");
    const f3 = b.f("Conversion rate — multi-product sessions", pctv(base.mconv, base.multi), "%", "session_rollup");
    const f4 = b.f("Conversion rate — single-product sessions", pctv(base.sconv, base.single), "%", "session_rollup");
    const f5 = b.f("Share of product sessions using the compare tool", pctv(base.cmp, base.n), "%", "session_rollup");
    b.kpi("Multi-product sessions", f2);
    b.kpi("Used compare tool", f5);
    b.say(`Of ${b.c(f1)} sessions that viewed a product, ${b.c(f2)} considered two or more; ${b.c(f5)} used the compare tool.`);
    b.say(`Multi-product sessions convert at ${b.c(f3)} vs ${b.c(f4)} for single-product sessions.`);
    if (!pairs.length) {
      b.caveats.push("No sessions viewed more than one product in this period.");
      return b.build("low");
    }
    const rows = pairs.map((x) => ({ ...x, lift: ratio(x.n * base.n, x.na * x.nb) }));
    b.chart({ type: "table", title: "Products considered together", data: rows.slice(0, 12).map((r) => ({ pair: `${r.a} + ${r.b}`, sessions: r.n, support: `${pctv(r.n, base.n)}%`, lift: `${round(r.lift, 2)}×`, conversion: `${pctv(r.conv, r.n)}%` })) });
    b.chart({ type: "hbar", title: "Most common product pairs", x: "label", unit: "count", data: rows.slice(0, 8).map((r) => ({ label: `${r.a} + ${r.b}`, sessions: r.n })), series: [{ key: "sessions", label: "Sessions" }] });
    const top = rows[0];
    const ft = b.f(`Most common pair: ${top.a} + ${top.b} (sessions)`, top.n, undefined, "session_rollup");
    const ftl = b.f(`Lift of ${top.a} + ${top.b}`, top.lift, "x", "session_rollup");
    b.say(`The most common pairing is ${top.a} with ${top.b} (${b.c(ft)} sessions, lift ${b.c(ftl)}).`);
    const strong = rows.filter((r) => r.n >= 30).sort((a, c) => c.lift - a.lift)[0];
    if (strong && strong !== top) {
      const fs = b.f(`Strongest affinity pair: ${strong.a} + ${strong.b} (lift)`, strong.lift, "x", "session_rollup");
      b.say(`${strong.a} and ${strong.b} are the most deliberately cross-shopped pair: ${b.c(fs)} as likely together as chance predicts.`);
    }
    const conv = rows.filter((r) => r.n >= 30).sort((a, c) => ratio(c.conv, c.n) - ratio(a.conv, a.n))[0];
    if (conv) {
      const fc = b.f(`Best-converting pair: ${conv.a} + ${conv.b}`, pctv(conv.conv, conv.n), "%", "session_rollup");
      b.say(`Sessions weighing ${conv.a} against ${conv.b} convert best, at ${b.c(fc)}.`);
    }
    b.caveats.push("Lift above 1 means two products are viewed together more than chance, but heavy researchers view everything — lift is diluted for high-traffic models.");
    b.next.push("Build a side-by-side comparison page for the top pair and measure its conversion against the current compare flow.");
    return b.build(confFromN(base.multi, 300, 2000));
  },
};

export const formFriction: Assessment = {
  key: "form_friction",
  name: "Form Friction",
  question: "Where do people stall, err or abandon inside forms — field by field?",
  category: "Journeys",
  method: "Field-level focus → complete → error → abandon counts from event_rollup (field_focus, field_complete, field_error, form_abandon), with form view→submit rates.",
  task: "stat_narration",
  keywords: ["form", "field", "friction", "abandon", "error", "test ride", "booking", "lead form", "submit", "phone"],
  async compute(q, t, p) {
    const b = new Builder();
    const m = await q.q<{ metric: string; k: string; n: number }>(
      `select metric, dim_value k, sum(value)::int n from event_rollup where ${ER}
          and metric in ('form_views','form_submits','field_focus','field_complete','field_error','form_abandon') group by 1, 2`,
      [t, p.from, p.to],
    );
    const forms = [...new Set(m.filter((x) => x.metric === "form_views").map((x) => x.k))]
      .map((f) => ({ f, views: m.find((x) => x.metric === "form_views" && x.k === f)?.n ?? 0, submits: m.find((x) => x.metric === "form_submits" && x.k === f)?.n ?? 0 }))
      .sort((a, c) => c.views - a.views);
    if (!forms.length) {
      b.caveats.push("No form views recorded in this period — enable the Forms event category in Settings → Events.");
      return b.build("low");
    }
    const totalViews = forms.reduce((s, x) => s + x.views, 0);
    const totalSub = forms.reduce((s, x) => s + x.submits, 0);
    const fv = b.f("Form views", totalViews, undefined, "event_rollup:form_views");
    const fr = b.f("Form view → submit rate", pctv(totalSub, totalViews), "%", "event_rollup:form_submits");
    b.kpi("Form views", fv);
    b.kpi("View → submit", fr);
    b.say(`Forms were opened ${b.c(fv)} times and submitted at a ${b.c(fr)} rate.`);
    const form = forms[0].f;
    const get = (metric: string, field: string) => m.find((x) => x.metric === metric && x.k === `${form}|${field}`)?.n ?? 0;
    const fields = [...new Set(m.filter((x) => x.metric === "field_focus" && x.k.startsWith(`${form}|`)).map((x) => x.k.split("|")[1]))].sort((a, c) => get("field_focus", c) - get("field_focus", a));
    const abandons = fields.reduce((s, f) => s + get("form_abandon", f), 0);
    const fa = b.f(`${titleCase(form)} — abandons`, abandons, undefined, "event_rollup:form_abandon");
    b.kpi("Abandons", fa);
    const rows = fields.map((f) => ({ field: f, focus: get("field_focus", f), complete: get("field_complete", f), error: get("field_error", f), abandon: get("form_abandon", f) }));
    b.chart({ type: "funnel", title: `${titleCase(form)} — visitors reaching each field`, x: "label", data: [{ label: "Form viewed", value: forms[0].views }, ...rows.map((r) => ({ label: titleCase(r.field), value: r.focus })), { label: "Submitted", value: forms[0].submits }], series: [{ key: "value" }] });
    b.chart({ type: "table", title: `${titleCase(form)} — field diagnostics`, data: rows.map((r) => ({ field: titleCase(r.field), focused: r.focus, completion: `${pctv(r.complete, r.focus)}%`, error_rate: `${pctv(r.error, r.focus)}%`, abandons: r.abandon, share_of_abandons: `${pctv(r.abandon, abandons)}%` })) });
    const worst = [...rows].sort((a, c) => c.abandon - a.abandon)[0];
    if (worst && abandons) {
      const fw = b.f(`Field with most abandons: ${worst.field} (share of all abandons)`, pctv(worst.abandon, abandons), "%", "event_rollup:form_abandon");
      const fc = b.f(`${worst.field} — completion rate once focused`, pctv(worst.complete, worst.focus), "%", "event_rollup:field_complete");
      const fe = b.f(`${worst.field} — error rate once focused`, pctv(worst.error, worst.focus), "%", "event_rollup:field_error");
      b.say(`The ${titleCase(worst.field)} field is the main friction point: it accounts for ${b.c(fw)} of the ${b.c(fa)} abandons, only ${b.c(fc)} of people who focus it complete it, and ${b.c(fe)} hit a validation error.`);
    }
    const errWorst = [...rows].filter((r) => r.focus >= 30).sort((a, c) => ratio(c.error, c.focus) - ratio(a.error, a.focus))[0];
    if (errWorst && errWorst !== worst && errWorst.error) {
      const fe2 = b.f(`Highest field error rate: ${errWorst.field}`, pctv(errWorst.error, errWorst.focus), "%", "event_rollup:field_error");
      b.say(`${titleCase(errWorst.field)} has the highest validation error rate (${b.c(fe2)}).`);
    }
    for (const f of forms.slice(1, 4)) b.f(`${titleCase(f.f)} — view → submit rate`, pctv(f.submits, f.views), "%", "event_rollup:form_submits");
    b.caveats.push("A field's abandons are attributed to the last field touched before leaving — the real cause may be the field the visitor was about to reach.");
    b.next.push(`Test a lighter ${worst ? titleCase(worst.field) : "problem"} field (input mask, inline hint, or an OTP-free flow) with a 50/50 split to confirm the fix.`);
    return b.build(confFromN(totalViews, 200, 1500));
  },
};
