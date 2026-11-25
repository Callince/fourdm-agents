"use client";
import * as React from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Donut } from "@/components/ui/charts";
import { cn, compact, money } from "@/lib/utils";

export const STAGE_COLOR: Record<string, string> = { Awareness: "var(--c6)", Consideration: "var(--c2)", Conversion: "var(--c5)", Retention: "var(--c4)" };
export type Totals = { budget: number; lines: number; est_impressions: number | null; est_clicks: number | null; est_leads: number | null; blended_cpl_all_spend: number | null; blended_cpl_on_lead_lines: number | null; target: number | null; target_name: string | null; vs_target: number | null; lines_without_estimate: number; plan_cpl?: number | null; plan_cpa?: number | null; est_sales?: number | null; sales_conversion_pct?: number | null };
type Stage = { stage: string; budget: number; lines: number };
type Plat = { platform: string; budget: number; lines: number; est_leads: number | null };

/** Tapered funnel of budget by stage — the shape of the plan. */
export function StageFunnel({ stages, currency }: { stages: Stage[]; currency: string }) {
  const total = stages.reduce((s, x) => s + x.budget, 0) || 1;
  return (
    <div className="flex flex-col items-center gap-1.5">
      {stages.map((s, i) => {
        const w = 100 - i * (48 / Math.max(1, stages.length - 1 || 1));
        return (
          <div key={s.stage} className="flex w-full justify-center">
            <div className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-white shadow-sm" style={{ width: `${Math.max(46, w)}%`, background: `linear-gradient(90deg, ${STAGE_COLOR[s.stage] ?? "var(--c1)"}, color-mix(in oklab, ${STAGE_COLOR[s.stage] ?? "var(--c1)"} 70%, black))` }}>
              <span className="min-w-0"><span className="block truncate text-sm font-bold">{s.stage}</span><span className="block text-[11px] text-white/80">{s.lines} line{s.lines === 1 ? "" : "s"}</span></span>
              <span className="text-right"><span className="block font-display text-base font-bold tabular">{money(s.budget, currency, true)}</span><span className="block text-[11px] text-white/80 tabular">{((s.budget / total) * 100).toFixed(1)}%</span></span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function PlanSummary({ totals, stages, platforms, currency, className }: { totals: Totals | null; stages: Stage[]; platforms: Plat[]; currency: string; className?: string }) {
  const t = totals;
  const pctOf = t?.vs_target != null ? Math.round(t.vs_target * 100) : null;
  const tiles = [
    { label: "Planned budget", value: money(t?.budget, currency, true), sub: `${t?.lines ?? 0} line items`, color: "var(--c1)" },
    { label: "Projected impressions", value: t?.est_impressions ? compact(t.est_impressions) : "—", sub: "budget ÷ CPM benchmark", color: "var(--c6)" },
    { label: "Projected clicks", value: t?.est_clicks ? compact(t.est_clicks) : "—", sub: "budget ÷ CPC benchmark", color: "var(--c3)" },
    { label: `Projected ${t?.target_name ?? "leads"}`, value: t?.est_leads ? Math.round(t.est_leads).toLocaleString("en-IN") : "—", sub: t?.blended_cpl_all_spend ? `${money(t.blended_cpl_all_spend, currency)} blended, all spend` : "no cost benchmark yet", color: "var(--c5)" },
    { label: "Overall plan CPL", value: t?.plan_cpl ? money(t.plan_cpl, currency) : "—", sub: "whole plan budget ÷ projected leads", color: "var(--c2)" },
    { label: "Overall plan CPA", value: t?.plan_cpa ? money(t.plan_cpa, currency) : "—", sub: t?.plan_cpa && t.est_sales ? `${Math.round(t.est_sales).toLocaleString("en-IN")} sales at ${t.sales_conversion_pct}% of leads` : "enter the sales conversion % of leads", color: "var(--c4)" },
  ];
  return (
    <div className={cn("space-y-4", className)}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {tiles.map((k) => (
          <Card key={k.label} style={{ borderLeft: `4px solid ${k.color}` }}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-2xl font-bold tabular">{k.value}</p><p className="text-[11px] text-muted-foreground">{k.sub}</p></CardContent></Card>
        ))}
      </div>
      {pctOf != null && t && (
        <Card className="glow-card" style={{ "--glow": pctOf >= 100 ? "var(--c5)" : pctOf >= 80 ? "var(--c4)" : "var(--c7)" } as React.CSSProperties}><CardContent className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-display font-semibold">Projection against the objective</p>
            <p className="text-sm tabular"><b className="font-display text-xl">{Math.round(t.est_leads!).toLocaleString("en-IN")}</b> projected of <b>{t.target!.toLocaleString("en-IN")}</b> {t.target_name}</p>
          </div>
          <div className="relative mt-3 h-4 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(100, (pctOf / Math.max(100, pctOf)) * 100)}%`, background: pctOf >= 100 ? "linear-gradient(90deg,var(--c5),var(--c3))" : "linear-gradient(90deg,var(--c7),var(--c4))" }} />
            <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${Math.min(100, (100 / Math.max(100, pctOf)) * 100)}%` }} title="Target" />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{pctOf >= 100 ? `${pctOf - 100}% above target` : `${100 - pctOf}% short of target`} at the benchmark costs. A projection, not a forecast of record: each line's budget divided by the cost benchmark for its medium.{t.lines_without_estimate ? ` ${t.lines_without_estimate} line(s) have no benchmark and are not in the projection.` : ""}</p>
        </CardContent></Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Budget through the funnel</CardTitle><CardDescription>Where the money sits by funnel stage</CardDescription></CardHeader><CardContent>{stages.length ? <StageFunnel stages={stages} currency={currency} /> : <p className="text-sm text-muted-foreground">No plan yet.</p>}</CardContent></Card>
        <Card><CardHeader><CardTitle>Budget by platform</CardTitle><CardDescription>Share of the planned budget</CardDescription></CardHeader><CardContent>{platforms.length ? <Donut data={platforms.map((p) => ({ label: p.platform, value: p.budget }))} unit="₹" height={200} /> : <p className="text-sm text-muted-foreground">No plan yet.</p>}</CardContent></Card>
      </div>
    </div>
  );
}
