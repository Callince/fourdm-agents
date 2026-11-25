"use client";
import * as React from "react";
import { toast } from "sonner";
import { Gauge, RefreshCw, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BarList } from "@/components/ui/charts";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { api, useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { PROPENSITY_MIN_AUC, PROPENSITY_MIN_CONVERSIONS } from "@/lib/experience";
import { PrivacyNote, canAnalyse, qs, type Filters, type Me } from "./shared";

type Model = {
  kind: "propensity" | "propensity_preform";
  label: string;
  k: number;
  auc: number | null;
  brier: number | null;
  brierBase: number | null;
  nTrain: number;
  nTest: number;
  nConversions: number;
  passed: boolean;
  reason: string | null;
  importance: { feature: string; gain: number }[];
  calibration: { bin: number; n: number; predicted: number; actual: number }[];
  fittedAt: string;
};
type Dist = { kind: string; k: number; buckets: { from: number; to: number; sessions: number; converted: number }[] } | null;
type P = { minAuc: number; minConversions: number; days: number; models: Model[]; distributions: Record<string, Dist> };

const KIND_HELP: Record<string, string> = {
  propensity:
    "Scored from the first k events of a session, whatever those events are. Used at form submit, where it joins the lead's implicit score. Its accuracy is usually dominated by form-field activity — touching a form is a precondition of submitting one — so it is a lead-scoring signal, not an early warning.",
  propensity_preform:
    "The same features, but the window is cut at the visitor's first form-field event, so the model has to predict from browsing alone: pages, scroll, sections read, key interactions, friction. This is the one worth acting on while the visitor is still deciding.",
};

function Verdict({ m }: { m: Model }) {
  return m.passed
    ? <Badge variant="success">Passed its gate</Badge>
    : <Badge variant="muted">Held back</Badge>;
}

function ModelCard({ m, dist }: { m: Model; dist: Dist }) {
  const active = m.passed && dist?.k === m.k;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            First {m.k} events <Verdict m={m} />
            {active && <Badge variant="outline">In use</Badge>}
          </CardTitle>
          <span className="text-xs text-muted-foreground">{fmtInt(m.nTrain)} train · {fmtInt(m.nTest)} holdout · {fmtInt(m.nConversions)} conversions</span>
        </div>
        <CardDescription>
          {m.auc === null
            ? "Not evaluated."
            : <>AUC <b className="tabular">{m.auc.toFixed(3)}</b> on a time-split holdout (gate {PROPENSITY_MIN_AUC}). Brier <span className="tabular">{m.brier?.toFixed(4)}</span> against a base rate of <span className="tabular">{m.brierBase?.toFixed(4)}</span>.</>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {m.reason && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
            <b>No score is shown.</b> {m.reason}.
          </p>
        )}
        {m.passed && m.importance.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium">What the model leans on</p>
            <BarList items={m.importance.map((f) => ({ label: f.feature, value: Math.round(f.gain * 1000) / 10 }))} unit="%" />
          </div>
        )}
        {m.passed && m.calibration.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium">Calibration</p>
            <CardDescription className="mb-2">What the model promised against what happened. A model can rank well and still be over-confident, and a propensity we act on has to be a real number.</CardDescription>
            <Table>
              <THead><TR><TH>Predicted band</TH><TH className="text-right">Sessions</TH><TH className="text-right">Predicted</TH><TH className="text-right">Actual</TH></TR></THead>
              <TBody>
                {m.calibration.map((c) => (
                  <TR key={c.bin}>
                    <TD className="tabular">{(c.bin / 10).toFixed(1)}–{((c.bin + 1) / 10).toFixed(1)}</TD>
                    <TD className="text-right tabular">{fmtInt(c.n)}</TD>
                    <TD className="text-right tabular">{(c.predicted * 100).toFixed(1)}%</TD>
                    <TD className="text-right tabular">{(c.actual * 100).toFixed(1)}%</TD>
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

export function PropensityTab({ filters, me }: { filters: Filters; me: Me }) {
  const s = useApi<P>(`/api/experience/propensity?${qs(filters)}`);
  const [busy, setBusy] = React.useState(false);

  const train = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ models: Model[] }>("/api/experience/propensity/train", { days: filters.days, includeSynthetic: true });
      const shipped = r.models.filter((m) => m.passed).length;
      toast.success(shipped ? `${shipped} of ${r.models.length} models passed their gate` : "No model passed its gate — see the reasons below");
      s.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Async state={s}>
      {(d) => {
        const kinds = ["propensity_preform", "propensity"] as const;
        const any = d.models.some((m) => m.passed);
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PrivacyNote>
                Propensity is computed from behaviour counts only — no typed values, no identifiers. A model ships only if it
                reaches AUC {PROPENSITY_MIN_AUC} on a holdout that is the recent end of the window, and beats the base rate on
                Brier. Below {PROPENSITY_MIN_CONVERSIONS} conversions nothing is fitted at all.
              </PrivacyNote>
              {canAnalyse(me) && <Button variant="outline" disabled={busy} onClick={train}><RefreshCw /> {busy ? "Training…" : "Retrain now"}</Button>}
            </div>

            {!d.models.length ? (
              <EmptyState
                icon={Gauge}
                title="No model has been fitted yet"
                body={`Propensity is fitted nightly once the brand has ${PROPENSITY_MIN_CONVERSIONS} dealer-confirmed conversions in the window.`}
              />
            ) : kinds.map((kind) => {
              const models = d.models.filter((m) => m.kind === kind);
              if (!models.length) return null;
              const dist = d.distributions?.[kind] ?? null;
              return (
                <section key={kind} className="space-y-3">
                  <div>
                    <h3 className="text-base font-semibold">{models[0].label}</h3>
                    <p className="max-w-3xl text-sm text-muted-foreground">{KIND_HELP[kind]}</p>
                  </div>
                  {dist && (
                    <Card>
                      <CardHeader>
                        <CardTitle>Score distribution</CardTitle>
                        <CardDescription>Sessions in the last {d.days} days by predicted probability, with how many actually converted. Read it as a check: the right-hand bands should convert more often than the left.</CardDescription>
                      </CardHeader>
                      <CardContent>
                        <Table>
                          <THead><TR><TH>Band</TH><TH className="text-right">Sessions</TH><TH className="text-right">Converted</TH><TH className="text-right">Actual rate</TH></TR></THead>
                          <TBody>
                            {dist.buckets.map((b) => (
                              <TR key={b.from}>
                                <TD className="tabular">{b.from.toFixed(1)}–{b.to.toFixed(1)}</TD>
                                <TD className="text-right tabular">{fmtInt(b.sessions)}</TD>
                                <TD className="text-right tabular">{fmtInt(b.converted)}</TD>
                                <TD className="text-right tabular">{b.sessions ? `${((b.converted / b.sessions) * 100).toFixed(1)}%` : "—"}</TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </CardContent>
                    </Card>
                  )}
                  <div className="grid gap-4 lg:grid-cols-3">
                    {models.map((m) => <ModelCard key={`${m.kind}-${m.k}`} m={m} dist={dist} />)}
                  </div>
                </section>
              );
            })}

            {d.models.length > 0 && !any && (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" />
                <span>Nothing is scored while every variant is held back. That is the intended behaviour: the gates exist so a model we do not trust never reaches a client dashboard.</span>
              </p>
            )}
          </div>
        );
      }}
    </Async>
  );
}
