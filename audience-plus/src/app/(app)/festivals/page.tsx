"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CalendarHeart, Download, Grid3x3, Settings2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Heatmap } from "@/components/ui/charts";
import { Async, EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { useApi, type ApiState } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import type { Analysis, Playbook, StudySummary } from "@/server/calendar/types";
import { PlaybookView } from "./_c/playbook-view";
import { StudyView } from "./_c/study-view";
import { WeddingView } from "./_c/wedding-view";
import { dayMonthYear } from "./_c/format";

type Timing = Omit<Analysis, "studies"> & {
  studies: StudySummary[];
  heatmap: { rows: string[]; cols: string[]; data: { row: string; col: string; value: number; lo: number | null; hi: number | null; significant: boolean; family: string }[] };
};

const HORIZON = 120;

export default function FestivalsPage() {
  const timing = useApi<Timing>("/api/calendar/timing");
  const playbook = useApi<Playbook>(`/api/calendar/playbook?days=${HORIZON}`);
  const [pick, setPick] = React.useState<{ family: string; region: string } | null>(null);
  const defaultPick = React.useMemo(() => {
    const s = timing.data?.studies;
    if (!s?.length) return null;
    const best = [...s].sort((a, z) => rank(z) - rank(a))[0];
    return { family: best.family, region: best.region };
  }, [timing.data]);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Festival timing"
        description="When research and leads start moving before each festival and wedding season, region by region — and when to start campaigns."
        icon={CalendarHeart}
        accent="var(--m-campaigns)"
        actions={
          <>
            <Button asChild variant="outline" size="sm"><a href={`/api/calendar/playbook?days=${HORIZON}&format=csv`} download><Download /> Playbook CSV</a></Button>
            <Button asChild variant="ghost" size="sm"><Link href="/settings"><Settings2 /> Edit calendar</Link></Button>
          </>
        }
      />

      <Maturity timing={timing} unverified={playbook.data?.unverified ?? 0} />

      <PlaybookView state={playbook} horizon={HORIZON} />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Grid3x3 className="size-4" /> Pre-event lift by region</CardTitle>
            <CardDescription>Research lift in the 21 days before each festival, vs non-celebrating regions (regional festivals) or the region's own baseline (national ones). Measured studies only.</CardDescription>
          </CardHeader>
          <CardContent>
            <Async
              state={timing}
              loading={<Skeleton className="h-56" />}
              isEmpty={(d) => !d.heatmap.data.length}
              empty={<EmptyState icon={Grid3x3} title="No festival has enough data yet" body="Each festival needs its −42…+14 day window covered by tracked traffic plus clean baseline days around it. Studies below the minimum are withheld rather than guessed." />}
            >
              {(d) => (
                <div className="flex flex-col gap-2">
                  <Heatmap data={d.heatmap.data} rows={d.heatmap.rows} cols={d.heatmap.cols} rowKey="row" colKey="col" valueKey="value" unit="%" />
                  <p className="text-[11px] text-muted-foreground">Negative lifts show without shading. Hover a cell for the value; pick a festival on the right for its interval.</p>
                </div>
              )}
            </Async>
          </CardContent>
        </Card>
        {timing.error && !timing.data ? (
          <ErrorState error={timing.error} onRetry={timing.reload} />
        ) : timing.loading && !timing.data ? (
          <Skeleton className="h-96 rounded-2xl" />
        ) : (
          <StudyView studies={timing.data?.studies ?? []} pick={pick ?? defaultPick} onPick={setPick} />
        )}
      </div>

      <Async state={timing} loading={<Skeleton className="h-40 rounded-2xl" />}>
        {(d) => <WeddingView rows={d.wedding} />}
      </Async>
    </div>
  );
}

const rank = (s: StudySummary) => ({ solid: 4, usable: 3, thin: 2, insufficient: 0 })[s.maturity] + (s.researchLeadDays != null ? 2 : 0);

function Maturity({ timing, unverified }: { timing: ApiState<Timing>; unverified: number }) {
  return (
    <div className="flex flex-col gap-3">
      {unverified > 0 && (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/8 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p>
            <span className="font-semibold">Reference dates — verify.</span>{" "}
            <span className="text-muted-foreground">{unverified} upcoming event{unverified === 1 ? " uses" : "s use"} reference festival dates. Lunar dates shift by year, region and almanac; confirm them in </span>
            <Link href="/settings" className="font-medium underline underline-offset-4">Settings → Data inputs</Link>
            <span className="text-muted-foreground"> or import this year's holidays from Calendarific.</span>
          </p>
        </div>
      )}
      <Async state={timing} loading={<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}</div>}>
        {(d) => (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="History analysed" value={`${fmtInt(d.days)} days`} sub={d.dataFrom && d.dataTo ? `${dayMonthYear(d.dataFrom)} – ${dayMonthYear(d.dataTo)}` : "No tracked traffic yet"} />
            <Stat label="Festival × region studies" value={fmtInt(d.counts.studies)} sub={`${fmtInt(d.regions.length)} regions with traffic`} />
            <Stat label="Measured" value={fmtInt(d.counts.measured)} sub="Enough data to report" tone="good" />
            <Stat label="Withheld" value={fmtInt(d.counts.withheld)} sub="Below the minimum-data rules" />
          </div>
        )}
      </Async>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular" style={tone === "good" ? { color: "var(--m-campaigns)" } : undefined}>{value}</p>
      {sub && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</p>}
    </Card>
  );
}
