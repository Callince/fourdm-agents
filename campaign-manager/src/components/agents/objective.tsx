"use client";
import { AlertTriangle, CalendarRange, CheckCircle2, Gauge, HelpCircle, Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { money } from "@/lib/utils";

type T = { metric: string; value: number | null; unit: string; by: string; basis: string };
const arr = <X,>(v: unknown): X[] => (Array.isArray(v) ? (v as X[]) : []);
const VERDICT: Record<string, { label: string; color: string; icon: typeof CheckCircle2 }> = {
  achievable: { label: "Achievable", color: "var(--c5)", icon: CheckCircle2 }, stretch: { label: "A stretch", color: "var(--c4)", icon: Gauge },
  at_risk: { label: "At risk", color: "var(--c7)", icon: AlertTriangle }, not_enough_information: { label: "Not enough information", color: "var(--muted-foreground)", icon: HelpCircle },
};

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const cur = (o.currency as string) || "INR";
  const targets = arr<T>(o.targets);
  const feas = (o.feasibility ?? {}) as { verdict?: string; reasoning?: string };
  const v = VERDICT[feas.verdict ?? ""] ?? VERDICT.not_enough_information;
  const phases = arr<{ name: string; from: string; to: string; focus: string }>((o.period_reading as { phases?: unknown })?.phases);
  const funnel = arr<{ stage: string; role: string; needs: string }>(o.funnel_requirements);
  const fmt = (t: T) => (t.value == null ? "to be set" : t.unit === "currency" ? money(t.value, cur) : t.unit === "%" ? `${t.value}%` : t.unit === "x" ? `${t.value}×` : t.value.toLocaleString("en-IN"));
  const stageColor: Record<string, string> = { Awareness: "var(--c6)", Consideration: "var(--c2)", Conversion: "var(--c5)", Retention: "var(--c4)" };
  return (
    <div className="space-y-4">
      <Card className="overflow-hidden"><div className="hero-gradient p-6 text-white">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/75"><Target className="size-4" /> The objective, precisely</p>
        <p className="mt-2 font-display text-xl font-semibold leading-snug sm:text-2xl">{String(o.restated ?? "")}</p>
        <div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{String(o.type ?? "").replace(/_/g, " ")}</span><span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">Primary KPI: {String(o.primary_kpi ?? "—")}</span></div>
      </div></Card>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {targets.slice(0, 8).map((t, i) => (
          <Card key={i}><CardContent className="p-4">
            <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span className="truncate capitalize">{t.metric}</span><Badge variant={t.basis === "stated" ? "success" : t.basis === "derived" ? "info" : "warning"}>{t.basis}</Badge></p>
            <p className="mt-1 font-display text-2xl font-bold tabular">{fmt(t)}</p><p className="text-[11px] text-muted-foreground">{t.by}</p>
          </CardContent></Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="glow-card" style={{ "--glow": v.color } as React.CSSProperties}><CardHeader><CardTitle className="flex items-center gap-2"><v.icon className="size-5" style={{ color: v.color }} /> Feasibility: {v.label}</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm"><p className="text-muted-foreground">{feas.reasoning}</p>
            <ul className="space-y-1.5">{arr<string>(o.checks).map((c, i) => <li key={i} className="flex gap-2 rounded-lg bg-muted/60 px-3 py-2 text-[13px]"><span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: v.color }} />{c}</li>)}</ul>
          </CardContent></Card>
        <Card><CardHeader><CardTitle className="flex items-center gap-2"><CalendarRange className="size-5 text-[var(--c3)]" /> Reading the period</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {phases.length ? phases.map((p, i) => (
              <div key={i} className="flex gap-3"><span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: `var(--c${(i % 8) + 1})` }}>{i + 1}</span>
                <div><p className="font-semibold">{p.name} <span className="font-normal text-muted-foreground">· {p.from} → {p.to}</span></p><p className="text-[13px] text-muted-foreground">{p.focus}</p></div></div>
            )) : <p className="text-muted-foreground">No phasing was written for this period.</p>}
          </CardContent></Card>
      </div>
      {funnel.length > 0 && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{funnel.map((f) => (
        <Card key={f.stage} style={{ borderTop: `3px solid ${stageColor[f.stage] ?? "var(--c1)"}` }}><CardContent className="p-4"><p className="font-display font-semibold" style={{ color: stageColor[f.stage] }}>{f.stage}</p><p className="mt-1 text-[13px]">{f.role}</p><p className="mt-1.5 text-xs text-muted-foreground">Needs: {f.needs}</p></CardContent></Card>
      ))}</div>}
    </div>
  );
}
