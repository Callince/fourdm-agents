"use client";
import { Heart } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Metric, WeddingMetric, WeddingResult } from "@/server/calendar/types";

const COLS: [Metric, string][] = [["sessions", "Sessions"], ["research", "Research"], ["leads", "Leads"], ["deals", "Deals"]];
const x = (n: number | null) => (n == null ? "—" : `${n.toFixed(2)}×`);

function Cell({ m }: { m?: WeddingMetric }) {
  if (!m || m.status !== "ok") return <Tip content={m?.reason ?? "Not enough data"}><span className="text-xs text-muted-foreground">withheld</span></Tip>;
  const v = m.didRatio ?? m.ratio;
  const lo = m.didRatio != null ? m.didLo : m.lo;
  const hi = m.didRatio != null ? m.didHi : m.hi;
  return (
    <Tip content={`Raw season / off-season ratio ${x(m.ratio)} (${x(m.lo)}–${x(m.hi)})${m.didRatio != null ? `; vs regions without a season ${x(m.didRatio)} (${x(m.didLo)}–${x(m.didHi)})` : ""}`}>
      <span className="inline-flex flex-col items-end">
        <span className={cn("font-semibold tabular", m.significant && (v! > 1 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"))}>{x(v)}</span>
        <span className="text-[11px] tabular text-muted-foreground">{x(lo)}–{x(hi)}</span>
      </span>
    </Tip>
  );
}

/** Wedding-season effect: season vs off-season rate ratio per region (festival windows removed), controlled against regions without a season. */
export function WeddingView({ rows }: { rows: WeddingResult[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Heart className="size-4" /> Wedding seasons</CardTitle>
        <CardDescription>Daily rate during wedding seasons vs the rest of the year, weekday-adjusted with festival windows removed. Where possible it is relative to regions with no season on those dates (1.00× = no difference).</CardDescription>
      </CardHeader>
      <CardContent>
        {!rows.length ? (
          <EmptyState icon={Heart} title="No wedding-season days in your data yet" body="Wedding seasons in the calendar don't overlap tracked traffic yet — or none are enabled for your regions." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead><TR><TH>Region</TH><TH>Season / off days</TH>{COLS.map(([, l]) => <TH key={l} className="text-right">{l}</TH>)}</TR></THead>
              <TBody>
                {rows.map((w) => (
                  <TR key={w.region}>
                    <TD>
                      <p className="font-medium">{w.region}</p>
                      <p className="text-[11px] text-muted-foreground">{w.controls.length ? `vs ${w.controls.slice(0, 2).join(", ")}${w.controls.length > 2 ? ` +${w.controls.length - 2}` : ""}` : "no control region"}</p>
                    </TD>
                    <TD className="tabular"><Badge variant="outline">{w.seasonDays} / {w.offDays}</Badge></TD>
                    {COLS.map(([m]) => <TD key={m} className="text-right"><Cell m={w.metrics[m]} /></TD>)}
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
