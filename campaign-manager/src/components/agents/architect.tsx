"use client";
import Link from "next/link";
import { ArrowRight, GitBranch, Table2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PlanSummary, STAGE_COLOR, type Totals } from "@/components/plan-visuals";
import { money } from "@/lib/utils";

const arr = <X,>(v: unknown): X[] => (Array.isArray(v) ? (v as X[]) : []);
type Item = { platform: string; medium: string; campaign_name: string; funnel_stage: string; audience: string; budget: number; kpi: string; kpi_target: string; is_retargeting: boolean; in_selection: boolean };

export default function View({ output: o, campaignId }: { output: Record<string, unknown>; campaignId: string }) {
  const cur = (o.currency as string) || "INR";
  const items = arr<Item>(o.line_items);
  return (
    <div className="space-y-4">
      {typeof o.strategy === "string" && o.strategy && <Card><CardContent className="p-5"><p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Strategy</p><p className="mt-1.5 text-sm leading-relaxed">{o.strategy}</p></CardContent></Card>}
      <PlanSummary totals={(o.totals as Totals) ?? null} stages={arr(o.by_stage)} platforms={arr(o.by_platform)} currency={cur} />
      <Card><CardHeader className="flex-row items-center justify-between"><CardTitle className="flex items-center gap-2"><Table2 className="size-5 text-[var(--m-plan)]" /> {items.length} line items</CardTitle>
        <Button asChild variant="brand" size="sm"><Link href={`/plan?c=${campaignId}`}>Full media plan & download <ArrowRight /></Link></Button></CardHeader>
        <CardContent className="space-y-2">
          {items.map((i, n) => (
            <div key={n} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-3 py-2.5" style={{ borderLeft: `4px solid ${STAGE_COLOR[i.funnel_stage] ?? "var(--c1)"}` }}>
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{i.campaign_name}</p><p className="truncate text-xs text-muted-foreground">{i.platform} · {i.medium} — {i.audience}</p></div>
              <div className="flex items-center gap-2">{i.is_retargeting && <Badge variant="info">Retargeting</Badge>}{!i.in_selection && <Badge variant="warning">Added</Badge>}<Badge variant="outline">{i.funnel_stage}</Badge></div>
              <p className="w-24 text-right font-display font-bold tabular">{money(i.budget, cur, true)}</p>
            </div>
          ))}
        </CardContent></Card>
      {arr<string>(o.audience_flow).length > 0 && <Card><CardHeader><CardTitle className="flex items-center gap-2"><GitBranch className="size-5 text-[var(--c2)]" /> How the audience flows</CardTitle></CardHeader>
        <CardContent><ol className="space-y-2">{arr<string>(o.audience_flow).map((s, k) => <li key={k} className="flex gap-3 text-sm"><span className="grid size-6 shrink-0 place-items-center rounded-full brand-gradient text-[11px] font-bold text-white">{k + 1}</span>{s}</li>)}</ol></CardContent></Card>}
    </div>
  );
}
