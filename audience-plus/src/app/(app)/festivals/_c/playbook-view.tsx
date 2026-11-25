"use client";
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, Download } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, Switch } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import type { ApiState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { KIND_LABEL, METRIC_META, type Playbook, type PlaybookRow } from "@/server/calendar/types";
import { BASIS, KIND_BADGE, MATURITY, dateRange, dayMonth, daysBetween, signed, weekday } from "./format";

const STATUS: Record<PlaybookRow["status"], { label: (r: PlaybookRow) => string; variant: "warning" | "info" | "muted" }> = {
  start_now: { label: () => "Start now", variant: "warning" },
  in_progress: { label: () => "Running", variant: "info" },
  planned: { label: (r) => `Start in ${r.daysUntil - r.leadDays} d`, variant: "muted" },
};

/** Upcoming-events timeline with the recommended campaign start for each region. */
export function PlaybookView({ state, horizon }: { state: ApiState<Playbook>; horizon: number }) {
  const [region, setRegion] = React.useState("");
  const [purchaseOnly, setPurchaseOnly] = React.useState(true);
  const regions = React.useMemo(() => [...new Set((state.data?.rows ?? []).map((r) => r.region))].sort(), [state.data]);
  const groups = React.useMemo(() => {
    const rows = (state.data?.rows ?? []).filter((r) => (!region || r.region === region) && (!purchaseOnly || r.purchase || r.kind === "wedding_season"));
    const m = new Map<string, PlaybookRow[]>();
    for (const r of rows) m.set(r.eventKey, [...(m.get(r.eventKey) ?? []), r]);
    return [...m.values()].sort((a, z) => a[0].eventStart.localeCompare(z[0].eventStart));
  }, [state.data, region, purchaseOnly]);

  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2"><CalendarClock className="size-4" /> Regional festival playbook</CardTitle>
          <CardDescription>Every enabled occasion in the next {horizon} days. Campaign start = event start − the research lead time measured for that festival in that region (or a labelled default).</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region" className="h-9 min-w-40">
            <option value="">All regions</option>
            {regions.map((r) => <option key={r} value={r}>{r === "ALL" ? "All India" : r}</option>)}
          </Select>
          <label className="flex items-center gap-2 text-sm"><Switch checked={purchaseOnly} onCheckedChange={setPurchaseOnly} aria-label="Purchase occasions only" /> Purchase only</label>
          <Button asChild size="sm" variant="outline">
            <a href={`/api/calendar/playbook?days=${horizon}&format=csv`} download><Download /> CSV</a>
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <Async
          state={state}
          isEmpty={() => groups.length === 0}
          empty={
            <EmptyState icon={CalendarClock} title={state.data?.rows.length ? "Nothing matches these filters" : `No enabled events in the next ${horizon} days`}
              body={state.data?.rows.length ? "Pick another region or include non-purchase festivals." : "Add your sales, launches or festivals — or enable events — in the calendar."}
              action={<Button asChild size="sm" variant="outline"><Link href="/settings">Open calendar settings</Link></Button>} />
          }
        >
          {(pb) => (
            <ol className="relative flex flex-col gap-3">
              {groups.map((rows) => {
                const e = rows[0];
                return (
                  <li key={e.eventKey} className="rounded-2xl border p-3 sm:p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="font-display font-semibold">{e.name}</h3>
                          <Badge variant={KIND_BADGE[e.kind]}>{KIND_LABEL[e.kind]}</Badge>
                          {!e.verified && <Tip content="Reference date — lunar festivals shift by region and almanac. Verify it in Settings → Data inputs."><span><Badge variant="warning"><AlertTriangle /> Verify date</Badge></span></Tip>}
                        </div>
                        <p className="mt-0.5 text-sm text-muted-foreground">
                          {dateRange(e.eventStart, e.eventEnd)} · {e.daysUntil > 0 ? `in ${e.daysUntil} days` : e.daysUntil === 0 ? "starts today" : "under way"}
                        </p>
                      </div>
                    </div>
                    <ul className="mt-3 divide-y">
                      {rows.map((r) => <RegionRow key={r.region} r={r} asOf={pb.asOf} horizon={horizon} />)}
                    </ul>
                  </li>
                );
              })}
            </ol>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}

function RegionRow({ r, asOf, horizon }: { r: PlaybookRow; asOf: string; horizon: number }) {
  const st = STATUS[r.status];
  const pos = (iso: string) => Math.min(100, Math.max(0, (daysBetween(asOf, iso) / horizon) * 100));
  const campA = pos(r.recommendedStart), evA = pos(r.eventStart), evB = pos(r.eventEnd);
  const b = BASIS[r.basis];
  const mat = MATURITY[r.maturity];
  return (
    <li className="grid gap-2 py-2.5 sm:grid-cols-[9rem_1fr_minmax(0,14rem)] sm:items-center sm:gap-4">
      <div className="flex items-center justify-between gap-2 sm:block">
        <p className="font-medium">{r.region === "ALL" ? "All India" : r.region}</p>
        <Badge variant={st.variant} className="sm:mt-1">{st.label(r)}</Badge>
      </div>
      <div className="min-w-0">
        <p className="text-sm">
          Start <span className="font-semibold tabular">{weekday(r.recommendedStart)} {dayMonth(r.recommendedStart)}</span>
          <span className="text-muted-foreground"> · {r.leadDays} days ahead</span>
        </p>
        {/* Campaign window (light) → event days (solid), on a today…+horizon track. */}
        <div className="relative mt-1.5 h-2 rounded-full bg-muted" aria-hidden>
          <div className="absolute inset-y-0 rounded-full opacity-30" style={{ left: `${campA}%`, width: `${Math.max(1, evA - campA)}%`, background: "var(--m-campaigns)" }} />
          <div className="absolute inset-y-0 rounded-full" style={{ left: `${evA}%`, width: `${Math.max(1.2, evB - evA)}%`, background: "var(--m-campaigns)" }} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
        <Tip content={r.basisNote}><span><Badge variant={b.variant}>{b.label}</Badge></span></Tip>
        {r.expectedLift && (
          <Tip content={`${METRIC_META[r.expectedLift.metric].short} in the 3 weeks before, past years · 95% range ${signed(r.expectedLift.lo)} to ${signed(r.expectedLift.hi)}`}>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular", r.expectedLift.lo > 0 ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
              {signed(r.expectedLift.point)}
            </span>
          </Tip>
        )}
        {r.maturity !== "none" && <Badge variant={mat.variant}>{mat.label}</Badge>}
        {!r.hasData && <Badge variant="outline">No traffic yet</Badge>}
      </div>
    </li>
  );
}
