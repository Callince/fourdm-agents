"use client";
import * as React from "react";
import { ChevronDown, History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { cn, dateTime, fmtInt, pct } from "@/lib/utils";
import { STATUS, type DestRow, type LogEntry, type RunRow } from "./types";

export function HistoryDialog({ dest }: { dest: DestRow }) {
  const runs = useApi<{ items: RunRow[] }>(`/api/sync/${dest.id}/runs`);
  const [open, setOpen] = React.useState<string | null>(null);
  return (
    <DialogContent wide title={`Run history · ${dest.segment_name}`} description={`${STATUS[dest.status]?.label ?? dest.status}${dest.external_audience_id ? ` · audience ${dest.external_audience_id}` : ""}`}>
      <Async state={runs} isEmpty={(d) => !d.items.length} empty={<EmptyState icon={History} title="No runs yet" body="Use Run now, or wait for the schedule." />}>
        {(d) => (
          <ul className="space-y-2">
            {d.items.map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, variant: "muted" as const };
              const isOpen = open === r.id || (open === null && r.id === d.items[0].id);
              return (
                <li key={r.id} className={cn("rounded-2xl border", r.status === "error" || r.status === "blocked" ? "border-rose-500/30" : "")}>
                  <button type="button" onClick={() => setOpen(isOpen ? "" : r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-3 text-left">
                    <Badge variant={st.variant}>{st.label}</Badge>
                    <span className="text-sm font-semibold">{dateTime(r.started_at)}</span>
                    <span className="text-xs text-muted-foreground tabular">
                      eligible {fmtInt(r.eligible)} · uploaded {fmtInt(r.uploaded)} · excluded {fmtInt(r.excluded_no_consent)} no consent / {fmtInt(r.excluded_no_identifier)} no id
                      {r.invalid ? ` · ${fmtInt(r.invalid)} rejected` : ""}
                      {r.match_rate != null ? ` · match ${pct(r.match_rate)}` : ""}
                      {r.duration_ms != null ? ` · ${(r.duration_ms / 1000).toFixed(1)}s` : ""}
                    </span>
                    <ChevronDown className={cn("ml-auto size-4 transition", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && (
                    <div className="space-y-2 border-t p-3">
                      {r.error && <p className="rounded-xl bg-rose-500/5 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{r.error}</p>}
                      <RequestLog log={r.log} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Async>
    </DialogContent>
  );
}

function RequestLog({ log }: { log: LogEntry[] }) {
  if (!log?.length) return <p className="text-xs text-muted-foreground">No requests logged.</p>;
  return (
    <div className="rounded-xl border">
      <Table className="text-xs">
        <THead>
          <TR>
            <TH>Time</TH>
            <TH>Request</TH>
            <TH className="text-right">Status</TH>
            <TH className="text-right">ms</TH>
          </TR>
        </THead>
        <TBody>
          {log.map((l, i) =>
            l.note ? (
              <TR key={i}>
                <TD className="whitespace-nowrap text-muted-foreground">{new Date(l.at).toLocaleTimeString("en-IN")}</TD>
                <TD colSpan={3} className={cn("text-muted-foreground", l.note.startsWith("FAILED") && "font-semibold text-rose-600 dark:text-rose-400")}>
                  {l.note}
                </TD>
              </TR>
            ) : (
              <TR key={i}>
                <TD className="whitespace-nowrap text-muted-foreground">{new Date(l.at).toLocaleTimeString("en-IN")}</TD>
                <TD className="max-w-[420px]">
                  <span className="font-mono font-semibold">{l.method}</span> <span className="break-all font-mono text-muted-foreground">{l.url}</span>
                  {l.error && <p className="mt-0.5 text-rose-600 dark:text-rose-400">{l.error}</p>}
                </TD>
                <TD className="text-right">
                  <Badge variant={l.status == null ? "danger" : l.status < 300 ? "success" : l.status < 500 ? "warning" : "danger"}>{l.status ?? "—"}</Badge>
                </TD>
                <TD className="text-right tabular">{fmtInt(l.ms)}</TD>
              </TR>
            ),
          )}
        </TBody>
      </Table>
    </div>
  );
}
