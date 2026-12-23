"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, MousePointerClick, Sparkles, Target, Users2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DepthBanner, FunnelChart, Kpi, PathSankey, SegmentExplorer, TierBars, cnt, pctD, type FunnelData, type PathsData, type Segment, type Tiers } from "@/app/(app)/audience/parts";
import type { AgentViewProps } from "./index";

/** S7 — the visual summary above the stage document. Renders on any partial output. */
export default function View({ output, campaignId }: AgentViewProps) {
  const o = (output ?? {}) as { stub?: boolean; depth?: string; depth_note?: string; tiers?: Tiers; funnel?: FunnelData; paths?: PathsData; segments?: Segment[]; overlap?: { rule: string | null }[]; totals?: { sessions?: number } };
  if (o.stub || (!o.tiers && !o.funnel)) return null;
  const t = o.tiers ?? {}, all = t.overall, f = o.funnel;
  const interest = all && all.bounced != null ? (all.evaluating ?? 0) + (all.high_intent ?? 0) : null;
  const worst = f?.stages?.find((s) => s.stage === f.worst_stage);
  const derived = o.depth === "aggregate" ? <Badge variant="warning">derived</Badge> : undefined;
  const rules = (o.overlap ?? []).filter((x) => x.rule).length;
  return (
    <div className="space-y-4">
      <DepthBanner depth={o.depth} note={o.depth_note} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi icon={MousePointerClick} color="var(--c1)" label="Paid sessions in GA4" value={cnt(all?.sessions)} sub={`${(t.by_campaign ?? []).length} campaigns with a tier mix`} />
        <Kpi icon={AlertTriangle} color="var(--c7)" label="Bounced" value={pctD(all?.bounced)} badge={derived} sub="not an engaged session" />
        <Kpi icon={Sparkles} color="var(--c5)" label="Evaluating or high intent" value={pctD(interest)} badge={derived} sub="the retargeting pool" />
        <Kpi icon={Target} color="var(--c6)" label="Funnel leak index" value={f?.leak_index != null ? pctD(f.leak_index / 100) : "—"} sub={worst ? `worst stage: ${worst.label.toLowerCase()}` : f?.worst_basis ?? "no history to compare with"} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card><CardContent className="space-y-3 p-4"><p className="font-display font-bold">Tier mix by campaign</p><TierBars rows={t.by_campaign ?? []} overall={all} unit={t.unit} limit={8} compactRows /></CardContent></Card>
        <Card><CardContent className="space-y-3 p-4"><p className="font-display font-bold">The funnel</p><FunnelChart funnel={f} dense /></CardContent></Card>
      </div>
      {(o.paths?.links?.length ?? 0) > 0 && <Card><CardContent className="space-y-3 p-4"><p className="font-display font-bold">Paths</p><PathSankey paths={o.paths} height={300} /></CardContent></Card>}
      {(o.segments?.length ?? 0) > 0 && (
        <Card><CardContent className="space-y-3 p-4">
          <p className="flex flex-wrap items-center gap-2 font-display font-bold"><Users2 className="size-4" /> Segments to build next {rules > 0 && <Badge variant="warning">{rules} exclusion rule{rules === 1 ? "" : "s"}</Badge>}</p>
          <SegmentExplorer segments={o.segments ?? []} depth={o.depth} namesOnly />
        </CardContent></Card>
      )}
      <div className="flex justify-end"><Button asChild variant="outline" size="sm"><Link href={`/audience?c=${campaignId}`}>Open Audience &amp; funnel <ArrowRight /></Link></Button></div>
    </div>
  );
}
