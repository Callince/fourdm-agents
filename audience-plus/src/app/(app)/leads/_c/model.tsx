"use client";
import * as React from "react";
import { toast } from "sonner";
import { Brain, Eye, MessageSquareText, RefreshCw } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { BarList, Chart } from "@/components/ui/charts";
import { Progress } from "@/components/ui/progress";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, fmt, pct } from "@/lib/utils";
import { BAND_COLOR, Stat, useRole, type Band } from "./shared";

type Weights = { blend: { explicit: number; implicit: number }; explicit: Record<string, number>; vaguePenalty: number; implicit: Record<string, number>; implicitK: number; calib?: { a: number; b: number } };
type Metrics = {
  auc: number | null; baselineAuc: number | null; explicitAuc: number | null; implicitAuc: number | null; holdout: number; train: number; positives: number; winRate: number;
  calibration: { band: Band; n: number; won: number; actualRate: number | null; predictedRate: number | null }[]; trigger: string;
};
type ModelResp = {
  current: { version: number; weights: Weights; trainedOn: number; metrics: Metrics; createdAt: string } | null;
  defaults: Weights; labels: Record<string, string>; minOutcomes: number; outcomes: number; won: number; newSinceTraining: number;
  history: { version: number; trainedOn: number; auc: number | null; baselineAuc: number | null; trigger: string | null; createdAt: string }[];
  bands: { band: Band; min: number }[];
};

function aucWord(a: number | null) {
  if (a == null) return "—";
  if (a >= 0.8) return "strong";
  if (a >= 0.7) return "useful";
  if (a >= 0.6) return "weak but real";
  return "close to chance";
}

export function ModelTab({ onRetrained }: { onRetrained: () => void }) {
  const { canAnalyse } = useRole();
  const state = useApi<ModelResp>("/api/leads/model");
  const [busy, setBusy] = React.useState(false);

  async function retrain() {
    setBusy(true);
    try {
      const r = await api.post<{ version: number; metrics: Metrics }>("/api/leads/model/retrain");
      toast.success(`Model v${r.version} trained`, { description: `Holdout AUC ${fmt(r.metrics.auc, 2)}. Open leads were re-scored with the new weights.` });
      state.reload();
      onRetrained();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Async state={state} loading={<LoadingBlock rows={8} />}>
      {(d) => {
        const w = d.current?.weights ?? d.defaults;
        const m = d.current?.metrics;
        const enough = d.outcomes >= d.minOutcomes;
        const items = (obj: Record<string, number>) =>
          Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: d.labels[k] ?? k, value: Math.round(v * 1000) / 10 }));
        return (
          <div className="flex flex-col gap-4">
            <Card>
              <CardContent className="flex flex-col gap-5 p-5 lg:flex-row lg:items-center">
                <div className="flex items-start gap-3 lg:w-[34%]">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--m-leads) 14%, transparent)" }}><Brain className="size-5" style={{ color: "var(--m-leads)" }} /></span>
                  <div>
                    <p className="font-display font-semibold">{d.current ? `Model v${d.current.version}` : "Default weights"}</p>
                    <p className="text-sm text-muted-foreground">
                      {d.current ? `Fitted on ${d.current.trainedOn} outcomes ${ago(d.current.createdAt)} (${m?.trigger ?? "manual"}).` : enough ? "Enough outcomes to train your own model." : `Trains from your won/lost outcomes once there are ${d.minOutcomes}.`}
                    </p>
                  </div>
                </div>
                <div className="grid flex-1 grid-cols-2 gap-4 sm:grid-cols-4">
                  <Stat label="Holdout AUC" value={fmt(m?.auc, 2)} sub={m ? aucWord(m.auc) : "not trained yet"} />
                  <Stat label="Default weights AUC" value={fmt(m?.baselineAuc, 2)} sub="same holdout" />
                  <Stat label="Outcomes" value={d.outcomes} sub={`${d.won} won · ${d.newSinceTraining} new since training`} />
                  <Stat label="Win rate" value={pct(d.outcomes ? d.won / d.outcomes : null, 0)} sub="all recorded outcomes" />
                </div>
                {canAnalyse && (
                  <Button onClick={retrain} loading={busy} disabled={!enough} variant="outline" className="shrink-0">
                    <RefreshCw />Retrain now
                  </Button>
                )}
              </CardContent>
              {!enough && (
                <div className="border-t px-5 py-3">
                  <div className="flex items-center justify-between text-xs text-muted-foreground"><span>{d.outcomes} of {d.minOutcomes} outcomes needed</span><span>Record Won/Lost on closed leads</span></div>
                  <Progress value={(d.outcomes / d.minOutcomes) * 100} className="mt-1.5" color="var(--m-leads)" />
                </div>
              )}
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>Two scores, kept separate</CardTitle><CardDescription>Then blended into the number on each card</CardDescription></CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <div className="flex gap-3">
                    <MessageSquareText className="mt-0.5 size-5 shrink-0" style={{ color: "var(--c1)" }} />
                    <p><b>Explicit</b> — what the person told us: asking for a test ride or price, a timeline (“this weekend”, “before Diwali”), a budget (“1.4 lakh”), a specific model. Vague asks (“maybe next year”) cost points. Rules always run; with an Anthropic key the model reads the enquiry too and can only raise these, never lower them.</p>
                  </div>
                  <div className="flex gap-3">
                    <Eye className="mt-0.5 size-5 shrink-0" style={{ color: "var(--c3)" }} />
                    <p><b>Implicit</b> — what they did before enquiring, from session rollups: return visits, research depth, EMI calculator, dealer locator, comparisons, videos watched. Someone who enquires on their first visit gets a neutral <b>50</b> — never a penalty for having no history.</p>
                  </div>
                  <div>
                    <div className="mb-1 flex justify-between text-xs font-semibold"><span style={{ color: "var(--c1)" }}>Explicit {Math.round(w.blend.explicit * 100)}%</span><span style={{ color: "var(--c3)" }}>Implicit {Math.round(w.blend.implicit * 100)}%</span></div>
                    <div className="flex h-3 overflow-hidden rounded-full">
                      <div style={{ width: `${w.blend.explicit * 100}%`, background: "var(--c1)" }} />
                      <div style={{ width: `${w.blend.implicit * 100}%`, background: "var(--c3)" }} />
                    </div>
                    {m && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        On the holdout, explicit alone ranks leads with AUC {fmt(m.explicitAuc, 2)} and implicit alone {fmt(m.implicitAuc, 2)} — the blend leans toward whichever predicts sales better for this brand.
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {d.bands.map((b) => (
                      <span key={b.band} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold capitalize">
                        <span className="size-2 rounded-full" style={{ background: BAND_COLOR[b.band] }} />{b.band} {b.min > 0 ? `≥ ${b.min}` : `< 35`}
                      </span>
                    ))}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle>Calibration by band</CardTitle><CardDescription>Actual win rate vs the model&apos;s predicted win rate, across recorded outcomes</CardDescription></CardHeader>
                <CardContent>
                  {m?.calibration?.some((c) => c.n > 0) ? (
                    <>
                      <Chart
                        spec={{
                          type: "bar", x: "band", unit: "%", height: 220,
                          data: m.calibration.map((c) => ({ band: `${c.band[0].toUpperCase()}${c.band.slice(1)} (${c.n})`, actual: c.actualRate == null ? 0 : Math.round(c.actualRate * 1000) / 10, predicted: c.predictedRate == null ? 0 : Math.round(c.predictedRate * 1000) / 10 })),
                          series: [{ key: "actual", label: "Actual win rate", color: "var(--m-leads)" }, { key: "predicted", label: "Predicted", color: "var(--c1)" }],
                        }}
                      />
                      <p className="mt-2 text-xs text-muted-foreground">Bars should step down from hot to cold and the two colours should sit close together. Numbers in brackets are how many outcomes fall in each band.</p>
                    </>
                  ) : (
                    <EmptyState title="No calibration yet" body={enough ? "Retrain to see how well each band predicts a sale." : `Appears after the first retrain (${d.minOutcomes}+ outcomes).`} className="py-8" />
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><CardTitle>Explicit signal weights</CardTitle><CardDescription>Share of the explicit score · vague penalty {Math.round(w.vaguePenalty * 100)} pts</CardDescription></CardHeader>
                <CardContent><BarList items={items(w.explicit)} unit="%" max={100} color="var(--c1)" /></CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Implicit signal weights</CardTitle><CardDescription>Share of the implicit score</CardDescription></CardHeader>
                <CardContent><BarList items={items(w.implicit)} unit="%" max={Math.max(40, ...Object.values(w.implicit).map((v) => v * 100))} color="var(--c3)" /></CardContent>
              </Card>
            </div>

            {d.history.length > 0 && (
              <Card>
                <CardHeader><CardTitle>Version history</CardTitle></CardHeader>
                <CardContent className="p-0">
                  <Table>
                    <THead><TR><TH>Version</TH><TH>Trained</TH><TH className="text-right">Outcomes</TH><TH className="text-right">Holdout AUC</TH><TH className="text-right">Default AUC</TH><TH>Trigger</TH></TR></THead>
                    <TBody>
                      {d.history.map((h, i) => (
                        <TR key={h.version}>
                          <TD className="font-semibold">v{h.version} {i === 0 && <Badge variant="success" className="ml-1">current</Badge>}</TD>
                          <TD className="text-muted-foreground">{ago(h.createdAt)}</TD>
                          <TD className="text-right tabular">{h.trainedOn}</TD>
                          <TD className="text-right tabular font-semibold">{fmt(h.auc, 3)}</TD>
                          <TD className="text-right tabular text-muted-foreground">{fmt(h.baselineAuc, 3)}</TD>
                          <TD className="capitalize text-muted-foreground">{h.trigger ?? "—"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </CardContent>
              </Card>
            )}
          </div>
        );
      }}
    </Async>
  );
}
