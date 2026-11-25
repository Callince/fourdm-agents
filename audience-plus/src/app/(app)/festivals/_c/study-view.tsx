"use client";
import * as React from "react";
import { Activity, Info } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/form";
import { Chart, type ChartSpec } from "@/components/ui/charts";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { METRICS, METRIC_META, PHASES, PHASE_LABEL, type EventStudy, type Metric, type StudySummary } from "@/server/calendar/types";
import { MATURITY, dayMonthYear, signed } from "./format";

/** Event-study curve for one festival × region: lift by day relative to the event start, with a 95% band. */
export function StudyView({ studies, pick, onPick }: { studies: StudySummary[]; pick: { family: string; region: string } | null; onPick: (p: { family: string; region: string }) => void }) {
  const families = React.useMemo(() => {
    const m = new Map<string, { family: string; name: string; measured: number }>();
    for (const s of studies) {
      const x = m.get(s.family) ?? { family: s.family, name: s.name, measured: 0 };
      if (s.maturity !== "insufficient") x.measured++;
      m.set(s.family, x);
    }
    return [...m.values()].sort((a, z) => z.measured - a.measured || a.name.localeCompare(z.name));
  }, [studies]);
  const regions = studies.filter((s) => s.family === pick?.family).map((s) => s.region);
  const url = pick ? `/api/calendar/timing?event=${encodeURIComponent(pick.family)}&region=${encodeURIComponent(pick.region)}` : null;
  const state = useApi<{ asOf: string; study: EventStudy }>(url);
  const [metric, setMetric] = React.useState<Metric | "">("");
  const study = state.data?.study;
  const m: Metric = metric && study?.metrics[metric]?.status === "ok" ? metric : study?.researchMetric ?? "research";

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Activity className="size-4" /> Event study</CardTitle>
        <CardDescription>Lift by day relative to the first festival day (0), vs {study?.method === "did" ? "regions that don't celebrate it" : "the region's weekday-adjusted baseline"}. The two thin lines are the 95% band.</CardDescription>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <Select value={pick?.family ?? ""} aria-label="Festival" onChange={(e) => {
            const fam = e.target.value;
            const first = studies.filter((s) => s.family === fam).sort((a, z) => Number(z.maturity !== "insufficient") - Number(a.maturity !== "insufficient"))[0];
            if (first) onPick({ family: fam, region: first.region });
          }}>
            {!pick && <option value="">Pick a festival</option>}
            {families.map((f) => <option key={f.family} value={f.family}>{f.name}{f.measured ? "" : " (withheld)"}</option>)}
          </Select>
          <Select value={pick?.region ?? ""} aria-label="Region" onChange={(e) => pick && onPick({ family: pick.family, region: e.target.value })} disabled={!pick}>
            {regions.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
          <Select value={m} aria-label="Metric" onChange={(e) => setMetric(e.target.value as Metric)} disabled={!study}>
            {METRICS.map((x) => <option key={x} value={x} disabled={study?.metrics[x].status !== "ok"}>{METRIC_META[x].short}{study && study.metrics[x].status !== "ok" ? " — withheld" : ""}</option>)}
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {!pick ? (
          <EmptyState icon={Activity} title="No festival windows in your data yet" body="Once tracked traffic covers a festival's six weeks before and two weeks after, its event study appears here." />
        ) : (
          <Async state={state}>
            {(d) => <StudyBody study={d.study} metric={m} />}
          </Async>
        )}
      </CardContent>
    </Card>
  );
}

function StudyBody({ study, metric }: { study: EventStudy; metric: Metric }) {
  const ms = study.metrics[metric];
  const mat = MATURITY[study.maturity];
  const spec: ChartSpec = {
    type: "line",
    unit: "%",
    x: "day",
    height: 260,
    data: ms.curve.filter((c) => c.lift != null).map((c) => ({ day: c.k > 0 ? `+${c.k}` : String(c.k), lift: c.lift, low: c.lo, high: c.hi })),
    series: [
      { key: "lift", label: "Lift", color: "var(--m-campaigns)" },
      { key: "high", label: "95% high", color: "var(--muted-foreground)" },
      { key: "low", label: "95% low", color: "var(--muted-foreground)" },
    ],
  };
  const kpis: [string, string, string?][] = [
    [`${METRIC_META[study.researchMetric].short} starts rising`, study.researchLeadDays != null ? `${study.researchLeadDays} days before` : study.provisionalLeadDays != null ? `~${study.provisionalLeadDays} days (provisional)` : "not detected", study.researchLeadDays == null ? (study.provisionalLeadDays != null ? "Baseline on one side only and no control region — a trend can't be ruled out." : "No pre-event rise whose interval excludes zero.") : undefined],
    [`${METRIC_META[study.researchMetric].short} peak`, study.researchPeakDaysBefore != null ? (study.researchPeakDaysBefore === 0 ? "on day 0" : `${study.researchPeakDaysBefore} days before`) : "—"],
    ["Leads peak", study.leadPeakK != null ? `day ${study.leadPeakK > 0 ? "+" : ""}${study.leadPeakK}` : "—"],
    ["Deals peak", study.dealPeakK != null ? `day ${study.dealPeakK > 0 ? "+" : ""}${study.dealPeakK}` : "—"],
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge variant={mat.variant}>{mat.label} data</Badge>
        <Badge variant="outline">{study.method === "did" ? `DiD vs ${study.controls.slice(0, 3).join(", ")}${study.controls.length > 3 ? ` +${study.controls.length - 3}` : ""}` : "Own weekday-adjusted baseline"}</Badge>
        {!study.trendSafe && <Badge variant="warning" title="No control region and clean baseline days on one side only — a growth trend can't be told apart from the festival.">Trend not separable</Badge>}
        {study.instances.map((i) => <Badge key={i.key} variant={i.verified ? "muted" : "warning"}>{dayMonthYear(i.start)}{i.verified ? "" : " · verify"}</Badge>)}
      </div>
      {study.summary && <p className="text-sm">{study.summary}</p>}
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" /> {study.maturityWhy}{study.overlaps.length ? ` Also inside this window: ${study.overlaps.join(", ")} — their effect is mixed in.` : ""}</p>
      {ms.status !== "ok" ? (
        <EmptyState icon={Activity} title={`${METRIC_META[metric].short}: withheld`} body={`Below the minimum-data rules: ${ms.reason ?? "not enough data"}.`} />
      ) : (
        <>
          <Chart spec={spec} />
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {kpis.map(([l, v, hint]) => (
              <div key={l} className="rounded-xl border p-3" title={hint}>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{l}</p>
                <p className="mt-0.5 font-display font-semibold tabular">{v}</p>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <THead><TR><TH>Phase</TH><TH className="text-right">Lift</TH><TH className="text-right">95% CI</TH><TH className="text-right">Observed / expected</TH></TR></THead>
              <TBody>
                {PHASES.filter((p) => ms.phases[p]).map((p) => {
                  const l = ms.phases[p]!;
                  return (
                    <TR key={p}>
                      <TD>{PHASE_LABEL[p]}</TD>
                      <TD className={cn("text-right font-semibold tabular", l.significant && (l.lift > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"))}>{signed(l.lift)}</TD>
                      <TD className="text-right tabular text-muted-foreground">{signed(l.lo)} … {signed(l.hi)}</TD>
                      <TD className="text-right tabular text-muted-foreground">{l.observed.toLocaleString("en-IN")} / {Math.round(l.expected).toLocaleString("en-IN")}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
