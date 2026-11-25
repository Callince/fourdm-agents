"use client";
import * as React from "react";
import { Gauge } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { FRICTION_KINDS, FRICTION_LABEL } from "@/lib/experience";
import { Gate, pctOrGate, qs, type Filters, type PageRow, type Weights } from "./shared";

export function FrictionTab({ filters, onOpenPage }: { filters: Filters; onOpenPage: (path: string) => void }) {
  const s = useApi<{ weights: Weights; pages: PageRow[] }>(`/api/experience/pages?${qs(filters)}`);
  return (
    <Async state={s} isEmpty={(d) => d.pages.length === 0} empty={<EmptyState icon={Gauge} title="No pages to score yet" body="Friction scores appear once pages collect consented behaviour." />}>
      {(d) => (
        <Card>
          <CardHeader>
            <CardTitle>Friction by page</CardTitle>
            <CardDescription>
              Friction score F = 100 × Σ weight × share of sessions with that signal on the page ({d.weights.method === "fitted" ? "weights fitted to your conversions" : "expert default weights"}).
              Pages under 385 sessions show no rates. Click a page to see its heatmap.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <THead>
                <TR>
                  <TH>Page</TH><TH className="text-right">Sessions</TH><TH className="text-right">F</TH>
                  {FRICTION_KINDS.map((k) => <TH key={k} className="text-right">{FRICTION_LABEL[k]}</TH>)}
                  <TH className="text-right">Conversion</TH><TH className="text-right">Avg EQI</TH><TH className="text-right">Priority</TH>
                </TR>
              </THead>
              <TBody>
                {d.pages.map((p) => (
                  <TR key={p.path_t} className="cursor-pointer" onClick={() => onOpenPage(p.path_t)}>
                    <TD className="max-w-[220px] truncate font-mono text-xs">{p.path_t}</TD>
                    <TD className="text-right tabular">{fmtInt(p.sessions)}</TD>
                    <TD className="text-right font-semibold tabular">{p.F == null ? <Gate n={p.sessions} /> : p.F.toFixed(1)}</TD>
                    {FRICTION_KINDS.map((k) => <TD key={k} className="text-right">{p.rates ? pctOrGate(p.rates[k], p.sessions) : "—"}</TD>)}
                    <TD className="text-right">{pctOrGate(p.cr, p.sessions)}</TD>
                    <TD className="text-right tabular">{p.eqiAvg == null ? "—" : p.eqiAvg.toFixed(0)}</TD>
                    <TD className="text-right tabular">{p.priority ? p.priority.toFixed(1) : "—"}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </Async>
  );
}
