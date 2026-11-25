"use client";
import * as React from "react";
import { Trophy } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BarList } from "@/components/ui/charts";
import { Badge } from "@/components/ui/badge";
import { useApi } from "@/lib/api";
import { cn, fmt, pct } from "@/lib/utils";

type Row = {
  id: string; name: string; city: string; region: string | null; active: boolean; slaMinutes: number; capacityPerDay: number;
  assigned: number; open: number; measured: number; withinSla: number; slaRate: number | null; medianResponseMins: number | null;
  outcomes: number; won: number; conversionRate: number | null; escalations: number; today: number;
};

const slaTone = (r: number | null) => (r == null ? "text-muted-foreground" : r >= 0.8 ? "text-emerald-600 dark:text-emerald-400" : r >= 0.5 ? "text-amber-600 dark:text-amber-400" : "text-rose-600 dark:text-rose-400");

export function LeaderboardTab() {
  const [days, setDays] = React.useState(30);
  const state = useApi<{ days: number; items: Row[] }>(`/api/dealers/leaderboard?days=${days}`, { poll: 60000 });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Dealer response over the last</p>
        <div className="inline-flex rounded-xl bg-muted p-1">
          {[7, 30, 90].map((d) => (
            <button key={d} onClick={() => setDays(d)} className={cn("rounded-lg px-3 py-1 text-sm font-semibold", days === d ? "bg-card shadow-sm" : "text-muted-foreground")}>{d} days</button>
          ))}
        </div>
      </div>
      <Async
        state={state}
        loading={<LoadingBlock rows={8} />}
        isEmpty={(d) => d.items.every((r) => r.assigned === 0 && r.outcomes === 0)}
        empty={<EmptyState icon={Trophy} title="No dealer activity in this window" body="Once leads are routed and dealers respond, their SLA record and conversion show here. Try a longer window." />}
      >
        {(d) => {
          const ranked = d.items.filter((r) => r.measured > 0);
          return (
            <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
              <Card>
                <CardContent className="p-0">
                  <Table>
                    <THead>
                      <TR>
                        <TH>#</TH><TH>Dealer</TH><TH className="text-right">Assigned</TH><TH className="text-right">Within SLA</TH><TH className="text-right">Median response</TH>
                        <TH className="text-right">Conversion</TH><TH className="text-right">Escalations</TH><TH className="text-right">Today</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {d.items.map((r, i) => (
                        <TR key={r.id} className={cn(!r.active && "opacity-60")}>
                          <TD className="tabular text-muted-foreground">{r.measured > 0 ? i + 1 : "—"}</TD>
                          <TD>
                            <p className="font-semibold">{r.name}</p>
                            <p className="text-xs text-muted-foreground">{r.city} · SLA {r.slaMinutes}m{!r.active && " · inactive"}</p>
                          </TD>
                          <TD className="text-right tabular">{r.assigned}</TD>
                          <TD className="text-right">
                            <span className={cn("font-semibold tabular", slaTone(r.slaRate))}>{pct(r.slaRate, 0)}</span>
                            <p className="text-[11px] text-muted-foreground tabular">{r.withinSla}/{r.measured}</p>
                          </TD>
                          <TD className="text-right tabular">{r.medianResponseMins == null ? "—" : `${fmt(r.medianResponseMins, 0)}m`}</TD>
                          <TD className="text-right">
                            <span className="tabular font-semibold">{pct(r.conversionRate, 0)}</span>
                            <p className="text-[11px] text-muted-foreground tabular">{r.won}/{r.outcomes}</p>
                          </TD>
                          <TD className="text-right">{r.escalations ? <Badge variant="danger">{r.escalations}</Badge> : <span className="text-muted-foreground">0</span>}</TD>
                          <TD className="text-right tabular text-muted-foreground">{r.today}/{r.capacityPerDay}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </CardContent>
              </Card>
              <div className="flex flex-col gap-4">
                <Card>
                  <CardHeader><CardTitle>Contacted within SLA</CardTitle><CardDescription>Share of leads first contacted before the deadline</CardDescription></CardHeader>
                  <CardContent>
                    {ranked.length ? <BarList items={ranked.slice(0, 10).map((r) => ({ label: r.name, value: Math.round((r.slaRate ?? 0) * 1000) / 10 }))} unit="%" max={100} color="var(--m-leads)" /> : <p className="text-sm text-muted-foreground">No SLA measurements yet.</p>}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Conversion rate</CardTitle><CardDescription>Won ÷ outcomes recorded in the window</CardDescription></CardHeader>
                  <CardContent>
                    {d.items.some((r) => r.outcomes > 0) ? (
                      <BarList items={[...d.items].filter((r) => r.outcomes > 0).sort((a, b) => (b.conversionRate ?? 0) - (a.conversionRate ?? 0)).slice(0, 10).map((r) => ({ label: r.name, value: Math.round((r.conversionRate ?? 0) * 1000) / 10, sub: `${r.won}/${r.outcomes}` }))} unit="%" max={100} color="var(--c5)" />
                    ) : <p className="text-sm text-muted-foreground">No outcomes recorded in this window.</p>}
                  </CardContent>
                </Card>
              </div>
            </div>
          );
        }}
      </Async>
    </div>
  );
}
