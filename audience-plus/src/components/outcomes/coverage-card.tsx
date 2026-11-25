"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Brain, Handshake } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Sparkline } from "@/components/ui/charts";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { useApi } from "@/lib/api";
import { cn, fmt, pct } from "@/lib/utils";
import { HEALTH, type CoverageCardData } from "./types";

/**
 * Compact outcome-coverage card for Overview: coverage %, weekly trend, outcomes learned this month,
 * the model's AUC — and a link to Leads → Outcomes. Coverage is the health of the feedback loop.
 */
export function CoverageCard({ className }: { className?: string }) {
  const s = useApi<CoverageCardData>("/api/outcomes/coverage?view=card", { poll: 120000 });
  if (!s.data) {
    if (s.error) return <ErrorState className={className} error={s.error} onRetry={s.reload} compact />;
    return <Skeleton className={cn("h-[184px] rounded-2xl", className)} />;
  }
  const d = s.data;
  const h = HEALTH[d.totals.health];
  const mature = d.trend.filter((w) => w.mature && w.leads > 0);
  const spark = mature.map((w) => Math.round((w.coverage ?? 0) * 100));
  const delta = d.thisMonth.total - d.thisMonth.sameTimeLastMonth;
  return (
    <Card className={cn("relative overflow-hidden p-4", d.totals.health === "critical" && "border-rose-500/40", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Handshake className="size-4 text-m-leads" />
          <p className="text-[12.5px] font-semibold text-muted-foreground">Outcome coverage</p>
        </div>
        <Badge variant={h.variant}>{h.label}</Badge>
      </div>
      <div className="mt-1.5 flex items-end justify-between gap-3">
        <Tip content={`${d.totals.covered} of ${d.totals.eligible}. ${d.totals.definition}${d.totals.unassigned ? ` ${d.totals.unassigned} lead(s) never reached a dealer and are not counted.` : ""}${d.totals.benchmarkNote ? ` ${d.totals.benchmarkNote}` : ""}`}>
          <p className="font-display text-3xl font-bold tabular tracking-tight" style={{ color: d.totals.health === "ok" ? undefined : h.color }}>{pct(d.totals.coverage, 0)}</p>
        </Tip>
        <div className="w-28">{spark.length > 1 ? <Sparkline data={spark} color={h.color} height={30} /> : null}</div>
      </div>
      <p className="text-xs text-muted-foreground">
        {d.totals.overdue ? `${fmt(d.totals.overdue)} close-outs overdue` : "No close-outs overdue"} · target ≥ {pct(d.settings.warnBelow, 0)}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3 border-t pt-3">
        <div>
          <p className="text-[11.5px] text-muted-foreground">Learned this month</p>
          <p className="font-display text-lg font-bold tabular">{fmt(d.thisMonth.total)}</p>
          <p className={cn("text-[11px] tabular", delta >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
            {delta >= 0 ? "+" : ""}{delta} vs same point last month
          </p>
        </div>
        <div>
          <p className="flex items-center gap-1 text-[11.5px] text-muted-foreground"><Brain className="size-3" />Model AUC</p>
          <p className="font-display text-lg font-bold tabular">{d.moat.latestAuc == null ? "—" : fmt(d.moat.latestAuc, 2)}</p>
          <p className="text-[11px] text-muted-foreground">
            {d.moat.modelVersions ? `v${d.moat.modelVersions} · ${fmt(d.moat.totalOutcomes)} outcomes` : `trains at ${d.moat.minOutcomesToTrain} outcomes`}
          </p>
        </div>
      </div>
      <Link href="/leads?tab=outcomes" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-m-leads hover:underline">
        Chase close-outs <ArrowRight className="size-3.5" />
      </Link>
    </Card>
  );
}
