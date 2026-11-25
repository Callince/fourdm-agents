"use client";
import * as React from "react";
import { toast } from "sonner";
import { Database, Play } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Async } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, useApi } from "@/lib/api";
import { ago, fmtInt } from "@/lib/utils";

type Resp = {
  runs: { id: string; kind: string; status: string; started_at: string; events_processed: number; duration_ms: number | null; error: string | null }[];
  counts: { sessions: number; visitors: number; rollup_rows: number };
  scheduler: { started: boolean; log: { at: string; job: string; ok: boolean; msg?: string }[] };
};

export function PipelinePanel() {
  const state = useApi<Resp>("/api/pipeline", { poll: 15000 });
  const [busy, setBusy] = React.useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await api.post<{ events: number; sessions: number; ms: number }>("/api/pipeline");
      toast.success(`Rollup done: ${fmtInt(r.events)} new events → ${fmtInt(r.sessions)} sessions in ${(r.ms / 1000).toFixed(1)}s`);
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Async state={state}>
      {(d) => (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {[["Session rollups", d.counts.sessions], ["Visitor feature vectors", d.counts.visitors], ["Metric rollup rows", d.counts.rollup_rows]].map(([l, v]) => (
              <Card key={l as string} className="p-5"><p className="text-sm text-muted-foreground">{l}</p><p className="mt-1 font-display text-2xl font-bold tabular">{fmtInt(v as number)}</p></Card>
            ))}
          </div>
          <Card>
            <CardHeader className="flex-row items-start justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><Database className="size-4" /> Rollup Engine</CardTitle>
                <CardDescription>Raw events are never queried by dashboards or models — this engine turns them into rollups hourly, nightly and shortly after new events arrive.</CardDescription>
              </div>
              <Button onClick={run} loading={busy}><Play /> Run now</Button>
            </CardHeader>
            <CardContent>
              <Table>
                <THead><TR><TH>Started</TH><TH>Kind</TH><TH>Status</TH><TH className="text-right">New events</TH><TH className="text-right">Duration</TH></TR></THead>
                <TBody>
                  {d.runs.map((r) => (
                    <TR key={r.id}>
                      <TD>{ago(r.started_at)}</TD>
                      <TD><Badge variant="outline">{r.kind}</Badge></TD>
                      <TD>{r.status === "ok" ? <Badge variant="success">ok</Badge> : r.status === "failed" ? <Badge variant="danger" title={r.error ?? ""}>failed</Badge> : <Badge variant="warning">{r.status}</Badge>}{r.error && <p className="mt-1 max-w-xs truncate text-xs text-destructive">{r.error}</p>}</TD>
                      <TD className="text-right tabular">{fmtInt(r.events_processed)}</TD>
                      <TD className="text-right tabular">{r.duration_ms != null ? `${(r.duration_ms / 1000).toFixed(1)}s` : "—"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Scheduler</CardTitle><CardDescription>{d.scheduler.started ? "Running: SLA sweeps every minute, rollups + segment refresh hourly, retention purge nightly." : "Not started in this process."}</CardDescription></CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {d.scheduler.log.slice(0, 10).map((l, i) => (
                  <li key={i} className="flex items-center gap-3 py-1.5"><Badge variant={l.ok ? "success" : "danger"}>{l.ok ? "ok" : "error"}</Badge><span className="font-mono text-xs">{l.job}</span><span className="truncate text-xs text-muted-foreground">{l.msg}</span><span className="ml-auto text-xs text-muted-foreground">{ago(l.at)}</span></li>
                ))}
                {!d.scheduler.log.length && <li className="py-2 text-muted-foreground">No scheduled runs yet in this process.</li>}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </Async>
  );
}
