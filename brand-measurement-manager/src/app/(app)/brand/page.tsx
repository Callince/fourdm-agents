"use client";
import * as React from "react";
import Link from "next/link";
import { HeartHandshake } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure, type MeasureState } from "@/lib/period";
import type { BrandHistory, BrandScore } from "@/components/measure/brand/types";
import { ACCENT, Gauge, HowToRead, PillarCards, PillarRadar, ScoreHistory, Waterfall } from "@/components/measure/brand/ui";

export default function BrandPage() {
  const m = useMeasure();
  const state = useApi<BrandScore>(m.withP("/api/measure/brand"));
  const header = (
    <PageHeader icon={HeartHandshake} accent={ACCENT} title="Brand connect"
      description="One score from 0 to 100 for how strongly the audience connects with the brand, built from six pillars of observed behaviour, with what it means and what would move it."
      actions={<MeasureBar m={m} />} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="Brand connect" /></>;
  return (
    <div>
      {header}
      <Async state={state} loading={<LoadingBlock rows={10} />}>{(b) => <Body b={b} m={m} />}</Async>
    </div>
  );
}

function Body({ b, m }: { b: BrandScore; m: MeasureState }) {
  const [grain, setGrain] = React.useState<"weekly" | "monthly">("weekly");
  const history = useApi<BrandHistory>(m.withP(`/api/measure/brand/history?grain=${grain}`));
  const gaps = [...new Set(b.gaps)];
  if (b.period.score == null) {
    return (
      <div className="space-y-5">
        <EmptyState icon={HeartHandshake} title="The score could not be computed for this period" body={gaps[0] ?? "None of the six pillars could be measured."}
          action={<Button asChild variant="outline"><Link href={m.href("/connect")}>Connect accounts</Link></Button>} />
        <HowToRead b={b} />
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{periodLabel(b.scope.period)}{b.scope.compare ? ` against ${periodLabel(b.scope.compare)}` : ""}</span>
        {b.campaign.is_demo && <Badge variant="warning">Demo brand · synthetic data</Badge>}
      </div>
      <Gauge b={b} />
      <div className="grid gap-5 xl:grid-cols-2"><PillarRadar b={b} /><Waterfall b={b} /></div>
      <PillarCards b={b} />
      <ScoreHistory h={history.data} grain={grain} onGrain={setGrain} />
      <HowToRead b={b} />
      {gaps.length > 0 && (
        <div className="rounded-2xl border bg-card p-4 text-sm">
          <p className="mb-1 font-semibold">What could not be measured</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">{gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        </div>
      )}
    </div>
  );
}
