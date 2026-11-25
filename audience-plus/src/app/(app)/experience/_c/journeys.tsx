"use client";
import * as React from "react";
import { Route } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { BarList } from "@/components/ui/charts";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { Gate, qs, type Filters } from "./shared";

type J = { sessions: number; enough: boolean; baseConversion: number | null; pages: { page: string; visits: number; removalEffect: number; share: number }[]; topPaths: { path: string; sessions: number; cr: number }[] };

export function JourneysTab({ filters }: { filters: Filters }) {
  const s = useApi<J>(`/api/experience/journeys?${qs(filters)}`);
  return (
    <Async state={s} isEmpty={(d) => d.sessions === 0} empty={<EmptyState icon={Route} title="No journeys yet" body="Journeys appear once consented sessions span more than one page." />}>
      {(d) => !d.enough ? (
        <EmptyState icon={Route} title="Not enough sessions for journey attribution" body={<><Gate n={d.sessions} /> The Markov model needs 385+ sessions in the window.</>} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Pages that carry visitors to a lead</CardTitle>
              <CardDescription>Removal effect from a first-order Markov model of {fmtInt(d.sessions)} sessions (base conversion {((d.baseConversion ?? 0) * 100).toFixed(1)}%): how much conversion would fall without the page. Not the same as most-visited.</CardDescription>
            </CardHeader>
            <CardContent>
              <BarList items={d.pages.slice(0, 12).map((p) => ({ label: p.page, value: Math.round(p.removalEffect * 1000) / 10, sub: `${fmtInt(p.visits)} visits · ${(p.share * 100).toFixed(0)}% of total effect` }))} unit="%" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Common opening paths</CardTitle><CardDescription>First three pages of each session (30+ sessions).</CardDescription></CardHeader>
            <CardContent>
              <Table>
                <THead><TR><TH>Path</TH><TH className="text-right">Sessions</TH><TH className="text-right">Conversion</TH></TR></THead>
                <TBody>
                  {d.topPaths.map((p) => (
                    <TR key={p.path}><TD className="font-mono text-xs">{p.path}</TD><TD className="text-right tabular">{fmtInt(p.sessions)}</TD><TD className="text-right tabular">{p.sessions >= 385 ? `${(p.cr * 100).toFixed(1)}%` : <Gate n={p.sessions} />}</TD></TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}
    </Async>
  );
}
