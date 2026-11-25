"use client";
import * as React from "react";
import { BadgeAlert, Brain, Layers, ListChecks, Radio, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

type P = { platform: string; medium: string; how_it_works: string; optimises_for: string; signals: string[]; learning_phase: string; structure: string; audience: string; creative: string; bidding: string; budget_rules: string; measurement: string; pitfalls: string[]; directives: string[]; source?: string };
const arr = <X,>(v: unknown): X[] => (Array.isArray(v) ? (v as X[]) : []);

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const platforms = arr<P>(o.platforms);
  const [i, setI] = React.useState(0);
  const p = platforms[Math.min(i, platforms.length - 1)];
  if (!p) return <p className="text-sm text-muted-foreground">{String(o.note ?? "No platforms researched.")}</p>;
  const color = `var(--c${(i % 8) + 1})`;
  const facts: [string, string][] = [["Learning phase", p.learning_phase], ["Structure it rewards", p.structure], ["Audience", p.audience], ["Creative", p.creative], ["Bidding", p.bidding], ["Budget rules", p.budget_rules], ["Measurement", p.measurement]];
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{String(o.basis ?? "")}</p>
      <div className="flex gap-2 overflow-x-auto pb-1">{platforms.map((x, k) => (
        <button key={k} onClick={() => setI(k)} className={cn("shrink-0 rounded-xl border px-3.5 py-2 text-left text-sm font-semibold transition", k === i ? "text-white" : "bg-card hover:bg-muted")} style={k === i ? { background: `var(--c${(k % 8) + 1})`, borderColor: "transparent" } : undefined}>
          {x.platform}<span className={cn("block max-w-[220px] truncate text-[11px] font-normal", k === i ? "text-white/80" : "text-muted-foreground")}>{x.medium}</span>
        </button>
      ))}</div>
      <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}><CardContent className="space-y-3 p-5">
        <p className="flex items-center gap-2 font-display text-lg font-bold"><Brain className="size-5" style={{ color }} /> How {p.platform} decides who sees the ad {p.source === "house_note" && <Badge variant="warning">House note</Badge>}</p>
        <p className="text-sm leading-relaxed">{p.how_it_works}</p>
        <p className="rounded-xl bg-card/70 px-3 py-2 text-sm ring-1 ring-border"><b>Optimises for:</b> {p.optimises_for}</p>
      </CardContent></Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader><CardTitle className="flex items-center gap-2"><ListChecks className="size-5 text-[var(--c5)]" /> Directives for the other agents</CardTitle></CardHeader>
          <CardContent><ol className="space-y-2">{p.directives.map((d, k) => <li key={k} className="flex gap-3 text-sm"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-[11px] font-bold text-emerald-600 dark:text-emerald-300">{k + 1}</span>{d}</li>)}</ol></CardContent></Card>
        <div className="space-y-4">
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><Radio className="size-5 text-[var(--c3)]" /> Signals it needs</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">{p.signals.map((s, k) => <span key={k} className="rounded-lg bg-sky-500/10 px-2.5 py-1.5 text-[13px] text-sky-800 dark:text-sky-200">{s}</span>)}</CardContent></Card>
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><ShieldAlert className="size-5 text-[var(--c7)]" /> Pitfalls</CardTitle></CardHeader><CardContent><ul className="space-y-1.5">{p.pitfalls.map((s, k) => <li key={k} className="flex gap-2 text-sm"><BadgeAlert className="mt-0.5 size-4 shrink-0 text-rose-500" />{s}</li>)}</ul></CardContent></Card>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{facts.filter(([, v]) => v).map(([k, v]) => <Card key={k}><CardContent className="p-4"><p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{k}</p><p className="mt-1 text-[13px] leading-relaxed">{v}</p></CardContent></Card>)}</div>
      {arr<string>(o.cross_platform).length > 0 && <Card><CardHeader><CardTitle className="flex items-center gap-2"><Layers className="size-5 text-[var(--c1)]" /> How the platforms work together</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-1.5 pl-5 text-sm marker:text-primary">{arr<string>(o.cross_platform).map((s, k) => <li key={k}>{s}</li>)}</ul></CardContent></Card>}
    </div>
  );
}
