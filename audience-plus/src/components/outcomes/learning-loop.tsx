"use client";
import * as React from "react";
import { ArrowRight, Brain, Database, Footprints, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList, Chart } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Progress } from "@/components/ui/progress";
import { dateShort, fmt, pct } from "@/lib/utils";
import { SOURCE_LABEL, type CoverageCardData } from "./types";

/**
 * "Learning loop" — makes the moat visible: every recorded outcome is a labelled example of real
 * pre-enquiry behaviour → the scoring model retrains → AUC over model versions.
 */
export function LearningLoop({ d }: { d: CoverageCardData }) {
  const m = d.moat;
  const last = m.models[m.models.length - 1];
  const step = (icon: React.ReactNode, label: string, value: React.ReactNode, sub: React.ReactNode) => (
    <div className="flex-1 rounded-2xl border bg-muted/30 p-3.5">
      <p className="flex items-center gap-1.5 text-[12px] font-semibold text-muted-foreground">{icon}{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular">{value}</p>
      <p className="text-xs text-muted-foreground">{sub}</p>
    </div>
  );
  const arrow = <ArrowRight className="hidden size-5 shrink-0 self-center text-muted-foreground md:block" />;
  const toTrain = m.totalOutcomes < m.minOutcomesToTrain;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Sparkles className="size-4 text-m-leads" />Learning loop</CardTitle>
        <CardDescription>
          Every won/lost is a real Indian dealer-network sale tied to what the buyer did before enquiring. The scoring model retrains on them — this corpus is what competitors can&apos;t copy.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="flex flex-col gap-2 md:flex-row">
          {step(<Database className="size-3.5" />, "Outcomes captured", fmt(m.totalOutcomes), `${fmt(m.won)} won · ${fmt(m.lost)} lost${m.firstOutcomeAt ? ` · since ${dateShort(m.firstOutcomeAt)}` : ""}`)}
          {arrow}
          {step(<Footprints className="size-3.5" />, "With pre-enquiry behaviour", pct(m.behaviourShare, 0), `${fmt(m.withBehaviour)} outcomes · ${fmt(m.sessionsBeforeEnquiry)} sessions before enquiry`)}
          {arrow}
          {step(<Brain className="size-3.5" />, "Model retrains", fmt(m.modelVersions), toTrain ? `first model at ${m.minOutcomesToTrain} outcomes` : `next after ${m.nextRetrainIn} more outcome${m.nextRetrainIn === 1 ? "" : "s"}`)}
          {arrow}
          {step(<Sparkles className="size-3.5" />, "Holdout AUC", last?.auc == null ? "—" : fmt(last.auc, 3), last?.baselineAuc != null ? `vs ${fmt(last.baselineAuc, 3)} with default weights` : "0.5 = coin flip, 1.0 = perfect")}
        </div>

        {toTrain && (
          <div>
            <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Outcomes toward the first trained model</span><span className="tabular">{m.totalOutcomes}/{m.minOutcomesToTrain}</span></div>
            <Progress value={(m.totalOutcomes / m.minOutcomesToTrain) * 100} color="var(--m-leads)" />
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-sm font-semibold">AUC by model version</p>
            {m.models.length ? (
              <Chart
                spec={{
                  type: "line", unit: "", height: 220, x: "label",
                  data: m.models.map((v) => ({ label: `v${v.version} · ${v.trainedOn}`, auc: v.auc, baseline: v.baselineAuc })),
                  series: [{ key: "auc", label: "Trained model", color: "var(--m-leads)" }, { key: "baseline", label: "Default weights", color: "var(--c8)" }],
                }}
              />
            ) : (
              <EmptyState icon={Brain} title="No trained model yet" body={`The model trains itself once ${m.minOutcomesToTrain} outcomes (≥5 won and ≥5 lost) are recorded. Share dealer close-out links to get there.`} />
            )}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold">Outcomes recorded per week</p>
            <Chart spec={{ type: "bar", unit: "count", height: 220, x: "label", data: d.trend.map((w) => ({ label: dateShort(w.week), recorded: w.recorded })), series: [{ key: "recorded", label: "Outcomes", color: "var(--c2)" }] }} />
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold">Where outcomes come from</p>
          {m.bySource.length ? (
            <BarList items={m.bySource.map((s) => ({ label: SOURCE_LABEL[s.source] ?? s.source, value: s.n }))} color="var(--m-leads)" />
          ) : (
            <p className="text-sm text-muted-foreground">No outcomes yet — dealer links, the DMS webhook and CSV imports all feed this.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
