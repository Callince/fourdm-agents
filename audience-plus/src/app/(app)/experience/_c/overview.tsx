"use client";
import * as React from "react";
import { Activity, Database, Lightbulb, MousePointerClick, ShieldCheck, Video } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { CHANNEL_LABEL, FRICTION_LABEL, FRICTION_KINDS, type Channel } from "@/lib/experience";
import { Gate, SyntheticNote, pctOrGate, qs, type Filters, type PageRow, type Weights } from "./shared";

type Overview = {
  days: number; enabled: boolean;
  captured: { sessions: number; pageviews: number; replays: number; synthetic: number; events: number };
  consent: { analytics: number; experience: number; rate: number | null };
  channels: { channel: Channel; sessions: number; enough: boolean; cr: number | null; eqiMedian: number | null; frictionShare: number | null }[];
  weights: Weights;
  fixes: PageRow[];
  pagesWithData: number; pagesEnough: number;
};

function Stat({ icon: Icon, label, value, sub }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted"><Icon className="size-4 text-muted-foreground" /></span>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="font-display text-xl font-bold tabular">{value}</p>
          {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

export function OverviewTab({ filters, onOpenPage }: { filters: Filters; onOpenPage: (path: string) => void }) {
  const s = useApi<Overview>(`/api/experience/overview?${qs(filters)}`);
  return (
    <Async state={s} isEmpty={(d) => d.captured.sessions === 0} empty={
      <EmptyState icon={MousePointerClick} title="No behaviour captured in this window" body="Switch Experience analytics on in the Settings tab. Data appears once visitors grant analytics and experience consent (and, for recordings, fall in the sample)." />
    }>
      {(d) => (
        <div className="space-y-6">
          <SyntheticNote n={d.captured.synthetic} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat icon={Activity} label="Sessions with behaviour" value={fmtInt(d.captured.sessions)} sub={`${fmtInt(d.captured.pageviews)} page views`} />
            <Stat icon={Database} label="Interactions captured" value={fmtInt(d.captured.events)} sub={`${d.pagesEnough} of ${d.pagesWithData} pages past the sample gate`} />
            <Stat icon={ShieldCheck} label="Experience consent" value={d.consent.rate == null ? "—" : `${Math.round(d.consent.rate * 100)}%`} sub={`${fmtInt(d.consent.experience)} of ${fmtInt(d.consent.analytics)} analytics grants`} />
            <Stat icon={Video} label="Recordings kept" value={fmtInt(d.captured.replays)} sub="encrypted, auto-deleted on expiry" />
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Lightbulb className="size-4" /> Fix these first</CardTitle>
              <CardDescription>Ranked by expected lead gain: sessions × friction × the gap to the best cohort&apos;s conversion on that page.</CardDescription>
            </CardHeader>
            <CardContent>
              {d.fixes.length === 0 ? (
                <EmptyState title="No page has a measurable gap yet" body="A page needs 385+ sessions and at least one cohort converting better before it can be ranked." />
              ) : (
                <Table>
                  <THead><TR><TH>Page</TH><TH className="text-right">Sessions</TH><TH className="text-right">Friction</TH><TH className="text-right">Conversion</TH><TH className="text-right">Best cohort</TH><TH className="text-right">Priority</TH></TR></THead>
                  <TBody>
                    {d.fixes.map((p) => (
                      <TR key={p.path_t} className="cursor-pointer" onClick={() => onOpenPage(p.path_t)}>
                        <TD className="max-w-[220px] truncate font-mono text-xs">{p.path_t}</TD>
                        <TD className="text-right tabular">{fmtInt(p.sessions)}</TD>
                        <TD className="text-right tabular">{p.F?.toFixed(1)}</TD>
                        <TD className="text-right">{pctOrGate(p.cr, p.sessions)}</TD>
                        <TD className="text-right text-xs">{p.bestChannel ? `${CHANNEL_LABEL[p.bestChannel as Channel]} · ${((p.crTarget ?? 0) * 100).toFixed(1)}%` : "—"}</TD>
                        <TD className="text-right font-semibold tabular">{p.priority.toFixed(1)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <Card>
              <CardHeader><CardTitle>Cohorts</CardTitle><CardDescription>Session-level, last {d.days} days. Use a Study for significance tests.</CardDescription></CardHeader>
              <CardContent>
                <Table>
                  <THead><TR><TH>Cohort</TH><TH className="text-right">Sessions</TH><TH className="text-right">Conversion</TH><TH className="text-right">Median EQI</TH><TH className="text-right">Any friction</TH></TR></THead>
                  <TBody>
                    {d.channels.sort((a, b) => b.sessions - a.sessions).map((c) => (
                      <TR key={c.channel}>
                        <TD>{CHANNEL_LABEL[c.channel]}</TD>
                        <TD className="text-right tabular">{fmtInt(c.sessions)}</TD>
                        <TD className="text-right">{pctOrGate(c.cr, c.sessions)}</TD>
                        <TD className="text-right tabular">{c.eqiMedian == null ? <Gate n={c.sessions} /> : c.eqiMedian.toFixed(0)}</TD>
                        <TD className="text-right">{pctOrGate(c.frictionShare, c.sessions)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">Friction weights <Badge variant={d.weights.method === "fitted" ? "success" : "muted"}>{d.weights.method === "fitted" ? "Fitted to your outcomes" : "Expert defaults"}</Badge></CardTitle>
                <CardDescription>
                  {d.weights.method === "fitted"
                    ? `Refit from ${fmtInt(d.weights.nConversions)} conversions in the last 90 days.`
                    : `Defaults until 300 conversions in 90 days (now ${fmtInt(d.weights.nConversions)}); then refit by logistic regression on your own outcomes.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {FRICTION_KINDS.map((k) => (
                  <div key={k} className="flex items-center gap-3 text-sm">
                    <span className="w-28 text-muted-foreground">{FRICTION_LABEL[k]}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[var(--m-audience)]" style={{ width: `${d.weights.weights[k] * 100}%` }} /></div>
                    <span className="w-10 text-right tabular">{d.weights.weights[k].toFixed(2)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </Async>
  );
}
