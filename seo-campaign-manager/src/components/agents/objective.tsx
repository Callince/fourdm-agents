"use client";
import * as React from "react";
import { AlertTriangle, CalendarRange, CheckCircle2, CircleHelp, Flag, ListChecks, Ruler, ShieldCheck, Sparkles, Target, TrendingUp, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn, fmt, fmtInt, pct, signedPct } from "@/lib/utils";
import { BasisBadge, Gaps, Kpi, Num, NumH, PointList, Scroll, Section, arr, monthLabel, n, rec, s, strs, type Rec } from "./past";

const VERDICT: Record<string, { label: string; color: string; icon: typeof CheckCircle2; variant: "success" | "warning" | "danger" | "muted" }> = {
  achievable: { label: "Achievable", color: "var(--c5)", icon: CheckCircle2, variant: "success" },
  stretching: { label: "Stretching", color: "var(--c4)", icon: AlertTriangle, variant: "warning" },
  "not realistic": { label: "Not realistic", color: "var(--c7)", icon: XCircle, variant: "danger" },
};
const val = (k: Rec, v: unknown) => (n(v) == null ? "—" : k.key === "sov_pct" ? `${fmt(n(v), 1)}%` : fmtInt(n(v)));

/** Objective tree, monthly milestones and the feasibility verdict. */
export default function View({ output }: { output: Rec; campaignId: string }) {
  const o = rec(output);
  const kpis = arr(o.kpis), feas = rec(o.feasibility), prim = rec(o.primary), ramp = arr(o.ramp), months = strs(o.months);
  const tested = feas.tested === true;
  const v = tested ? VERDICT[s(feas.verdict)] ?? VERDICT.stretching : { label: "Not tested", color: "var(--muted-foreground)", icon: CircleHelp, variant: "muted" as const };
  const VIcon = v.icon;
  const [sel, setSel] = React.useState(0);
  const withMonths = kpis.filter((k) => arr(k.monthly).some((m) => n(m.target) != null));
  const cur = withMonths[Math.min(sel, Math.max(0, withMonths.length - 1))];
  const pk = kpis.find((k) => k.key === prim.key) ?? {};

  return (
    <div className="space-y-5">
      <div className="glow-card rounded-2xl border p-5" style={{ "--glow": v.color } as React.CSSProperties}>
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-white shadow" style={{ background: v.color }}><VIcon className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Objective as written in the brief</p>
            <p className="mt-1 font-display text-lg font-semibold leading-snug">“{s(o.objective) || "No objective was written"}”</p>
            <div className="mt-3 flex flex-wrap items-center gap-2"><Badge variant={v.variant}>{v.label} in the period</Badge><Badge variant="outline">{months.length ? `${months.length} campaign months · ${monthLabel(months[0])} → ${monthLabel(months[months.length - 1])}` : "No campaign dates"}</Badge><Badge variant={o.narrative_mode === "llm" ? "brand" : "muted"}>{o.narrative_mode === "llm" ? "Model reading" : "Computed reading"}</Badge></div>
            {s(feas.verdict_reading) && <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{s(feas.verdict_reading)}</p>}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Target} label="Primary KPI" value={<span className="text-lg">{s(prim.kpi) || "not set"}</span>} sub={s(prim.unit)} color="var(--c1)" />
        <Kpi icon={Ruler} label="Baseline" value={val(prim, prim.baseline)} sub={n(prim.baseline) != null ? "Observed · last complete months" : "Not available"} color="var(--c3)" />
        <Kpi icon={Flag} label="Target" value={val(prim, prim.target)} sub={s(prim.target_reading) || "No target set"} color="var(--c5)" />
        <Kpi icon={TrendingUp} label="Growth needed" value={n(pk.required_growth) != null ? signedPct(n(pk.required_growth), 0) : "—"} sub={n(pk.best_past_change_same_span) != null ? `Best past change over the same span: ${signedPct(n(pk.best_past_change_same_span), 0)}` : "Final month vs business as usual"} color={v.color} />
      </div>

      {s(o.context) && <Section title="What the objective asks for" icon={Sparkles} color="var(--m-builder)"><p className="text-sm leading-relaxed">{s(o.context)}</p></Section>}

      <Section title="Objective tree" icon={ListChecks} color="var(--c1)" description="Objective → KPI → baseline → target → how it is measured.">
        <Scroll>
          <Table>
            <THead><TR><TH>KPI</TH><NumH>Baseline</NumH><NumH>Target</NumH><TH>Unit · target read as</TH><TH>How it is measured</TH><TH>Verdict</TH></TR></THead>
            <TBody>{kpis.map((k, i) => {
              const kv = VERDICT[s(k.verdict)];
              return (
                <TR key={i}>
                  <TD className="min-w-[10rem]"><p className="font-medium">{s(k.kpi)}{k.key === prim.key ? <Badge variant="brand" className="ml-2">Primary</Badge> : null}</p><div className="mt-1"><BasisBadge basis={k.basis} /></div></TD>
                  <Num>{val(k, k.baseline)}</Num><Num>{val(k, k.target)}</Num>
                  <TD className="min-w-[11rem] text-xs text-muted-foreground"><p>{s(k.unit)}</p><p>{s(k.target_reading)}</p></TD>
                  <TD className="min-w-[14rem] text-xs leading-snug text-muted-foreground">{s(k.measure)}</TD>
                  <TD>{kv ? <Badge variant={kv.variant}>{kv.label}</Badge> : <Badge variant="muted">Not tested</Badge>}</TD>
                </TR>
              );
            })}</TBody>
          </Table>
        </Scroll>
      </Section>

      <Section title="Monthly milestones" icon={CalendarRange} color="var(--c2)" description="Technical fixes land first, content next, authority last — the ramp is a planning assumption." right={<BasisBadge basis="assumed" />}>
        {withMonths.length && cur ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5">{withMonths.map((k, i) => <button key={i} type="button" onClick={() => setSel(i)} className={cn("cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition-colors", i === Math.min(sel, withMonths.length - 1) ? "border-transparent text-white" : "text-muted-foreground hover:bg-muted")} style={i === Math.min(sel, withMonths.length - 1) ? { background: "var(--c2)" } : undefined}>{s(k.kpi)}</button>)}</div>
            <Chart spec={{ type: "area", data: arr(cur.monthly).map((m) => ({ month: monthLabel(m.month), target: n(m.target), bau: n(m.bau) })), x: "month", series: [{ key: "target", label: "Milestone", color: "var(--c2)" }, { key: "bau", label: "Business as usual", color: "var(--c8)" }], unit: cur.key === "sov_pct" ? "%" : "", height: 240 }} />
            <Scroll>
              <Table>
                <THead><TR><TH>Month</TH><NumH>Uplift in place</NumH><NumH>Technical</NumH><NumH>Content</NumH><NumH>Authority</NumH>{withMonths.map((k, i) => <NumH key={i}>{s(k.kpi)}</NumH>)}</TR></THead>
                <TBody>{months.map((m, i) => <TR key={m}><TD className="whitespace-nowrap font-medium">{monthLabel(m)}</TD><Num>{pct(n(ramp[i]?.share), 0)}</Num><Num>{pct(n(ramp[i]?.technical), 0)}</Num><Num>{pct(n(ramp[i]?.content), 0)}</Num><Num>{pct(n(ramp[i]?.authority), 0)}</Num>{withMonths.map((k, j) => <Num key={j}>{val(k, arr(k.monthly)[i]?.target)}</Num>)}</TR>)}</TBody>
              </Table>
            </Scroll>
          </div>
        ) : <p className="text-sm text-muted-foreground">No milestones: the brief has no campaign dates, no numeric target, or there is no baseline to build them from.</p>}
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Why this verdict" icon={VIcon} color={v.color} description={tested ? "Tested in code against the past baseline, the brand's own history and the category universe." : "Not tested — there is no baseline."}><PointList items={strs(feas.reasons)} color={v.color} empty="No reasons were computed." /></Section>
        <Section title="What would have to be true" icon={ListChecks} color="var(--c1)"><PointList items={strs(feas.would_need)} color="var(--c1)" empty="Nothing further." /></Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Section title="Secondary objectives" icon={Flag} color="var(--c6)"><PointList items={strs(o.secondary)} color="var(--c6)" empty="None." /></Section>
        <Section title="Guardrails" icon={ShieldCheck} color="var(--c5)"><PointList items={strs(o.guardrails)} color="var(--c5)" empty="None." /></Section>
        <Section title="Risks and assumptions" icon={AlertTriangle} color="var(--c4)"><PointList items={[...strs(o.risks), ...strs(o.assumptions)]} color="var(--c4)" empty="None recorded." /></Section>
      </div>
      <Gaps output={o} />
    </div>
  );
}
