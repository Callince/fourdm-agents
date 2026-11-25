"use client";
import * as React from "react";
import { toast } from "sonner";
import { BrainCircuit, Database, FlaskConical, Gauge, History, ListChecks, Target, Users } from "lucide-react";
import { useApi } from "@/lib/api";
import { useCampaign } from "@/lib/campaign";
import { fmtInt, pct } from "@/lib/utils";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import type { Model, Overview } from "@/server/leads/types";
import { DataPanel } from "./_components/data-panel";
import { ModelPicker, ModelReport, StatusBadge } from "./_components/model-report";
import { HistoryPanel, QualifyPanel } from "./_components/qualify";
import { Kpi } from "./_components/viz";

export default function LeadsPage() {
  return (
    <React.Suspense fallback={<LoadingBlock rows={6} />}>
      <Leads />
    </React.Suspense>
  );
}

function Leads() {
  const { campaignId } = useCampaign();
  const [tabPick, setTab] = React.useState<string | null>(null);
  const [datasetPick, setDatasetId] = React.useState<string | null>(null);
  const [modelPick, setModelId] = React.useState<string | null>(null);
  const [batchPick, setBatchId] = React.useState<string | null>(null);
  const [started, setWatching] = React.useState<string | null>(null);      // a training this page started
  const ovState = useApi<Overview>("/api/leads", { poll: started ? 5000 : undefined });
  const ov = ovState.data;

  // What is shown is derived from the overview: the user's pick if it still exists, else the newest / active one.
  const datasetId = ov?.datasets.some((d) => d.id === datasetPick) ? datasetPick : ov?.datasets[0]?.id ?? null;
  const watching = started ?? ov?.trainingModelId ?? null;
  const modelId = modelPick && (modelPick === started || ov?.models.some((m) => m.id === modelPick)) ? modelPick : watching ?? ov?.activeModelId ?? ov?.models[0]?.id ?? null;
  const batchId = ov?.batches.some((b) => b.id === batchPick) ? batchPick : ov?.batches[0]?.id ?? null;
  const tab = tabPick ?? (ov?.models.some((m) => m.status === "ready" || m.status === "below_target") ? "model" : "data");

  const modelState = useApi<Model>(modelId ? `/api/leads/models/${modelId}` : null, { poll: watching && watching === modelId ? 1500 : undefined });
  const watchState = useApi<Model>(watching && watching !== modelId ? `/api/leads/models/${watching}` : null, { poll: 1500 });
  const pick = (m: Model | null, id: string | null) => (m && m.id === id ? m : null);
  const live = watching ? pick(watching === modelId ? modelState.data : watchState.data, watching) : null;
  const shown = pick(modelState.data, modelId);

  // the watched training finished → refresh lists, show the report
  const reloadOv = ovState.reload, reloadModel = modelState.reload;
  const announced = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!watching || !live || live.id !== watching || live.status === "training" || announced.current === live.id) return;
    announced.current = live.id;
    reloadOv(); reloadModel();
    if (live.status === "error") toast.error("Training stopped", { description: live.error ?? undefined });
    else if (live.status === "ready") toast.success(live.result?.verdict.headline ?? "Target met");
    else toast.warning(live.result?.verdict.headline ?? "Target not met", { description: "The report explains what is limiting accuracy." });
    const t = setTimeout(() => { setWatching(null); if (live.status !== "error") { setModelId(live.id); setTab("model"); } }, 0);
    return () => clearTimeout(t);
  }, [watching, live, reloadOv, reloadModel]);

  const onTrainStarted = (id: string) => { announced.current = null; setWatching(id); setModelId(id); ovState.reload(); toast.info("Training started", { description: "You can watch each step below." }); };
  const active = ov?.models.find((m) => m.id === ov.activeModelId) ?? null;
  const totalScored = ov?.batches.reduce((s, b) => s + b.rows, 0) ?? 0;
  const totalQual = ov?.batches.reduce((s, b) => s + b.qualified, 0) ?? 0;
  const trainingModel = live?.status === "training" ? live : shown?.status === "error" || shown?.status === "training" ? shown : null;

  return (
    <div>
      <PageHeader
        icon={BrainCircuit} accent="var(--m-leads)" title="Lead classification"
        description="A scikit-learn model that learns from your past leads and qualifies present and future ones — tested on leads it has never seen, and reported exactly as measured."
        actions={ov?.datasets.some((d) => d.synthetic) ? <Badge variant="muted"><FlaskConical /> Demo brand · synthetic leads</Badge> : undefined}
      />
      <Async state={ovState} loading={<LoadingBlock rows={8} />}>
        {(o) => (
          <div className="space-y-6">
            <div className="mesh grid grid-cols-2 gap-3 rounded-3xl border p-3 sm:p-4 lg:grid-cols-4">
              <Kpi icon={Gauge} label="Held-out accuracy" className="bg-card/85 backdrop-blur"
                value={active?.accuracy != null ? pct(active.accuracy, 1) : "—"}
                sub={active?.accuracy != null ? <span className="flex flex-wrap items-center gap-1.5"><StatusBadge status={active.status} /> <span>95% CI {pct(active.ci_low, 1)}–{pct(active.ci_high, 1)}</span></span> : "No model trained yet"} />
              <Kpi icon={Target} label="Target · majority baseline" className="bg-card/85 backdrop-blur" accent="var(--c2)"
                value={active ? <>{pct(active.target_accuracy, 0)} <span className="text-base font-semibold text-muted-foreground">· {pct(active.baseline, 1)}</span></> : "98%"}
                sub={active ? "what always guessing the commonest outcome scores" : "default target, adjustable per model"} />
              <Kpi icon={Database} label="Past leads learned from" className="bg-card/85 backdrop-blur" accent="var(--c3)"
                value={o.datasets.length ? fmtInt(o.datasets.find((d) => d.id === active?.dataset_id)?.rows ?? o.datasets[0].rows) : "—"}
                sub={o.datasets.length ? `${o.datasets.length} dataset${o.datasets.length === 1 ? "" : "s"} uploaded` : "Upload a leads database to begin"} />
              <Kpi icon={Users} label="New leads qualified" className="bg-card/85 backdrop-blur" accent="var(--c5)"
                value={totalScored ? fmtInt(totalQual) : "—"}
                sub={totalScored ? `of ${fmtInt(totalScored)} scored (${pct(totalQual / totalScored, 1)}) · model predictions` : "Nothing scored yet"} />
            </div>

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="data"><Database /> Past leads</TabsTrigger>
                <TabsTrigger value="model"><Gauge /> Model &amp; accuracy{watching && <span className="pulse-dot ml-1 size-2 rounded-full" style={{ background: "var(--m-leads)" }} />}</TabsTrigger>
                <TabsTrigger value="qualify"><ListChecks /> Qualify leads</TabsTrigger>
                <TabsTrigger value="history"><History /> History{o.batches.length > 0 && <span className="ml-1 rounded-full bg-muted-foreground/15 px-1.5 text-[10px] tabular">{o.batches.length}</span>}</TabsTrigger>
              </TabsList>

              <TabsContent value="data">
                <DataPanel ov={o} datasetId={datasetId} setDatasetId={setDatasetId} campaignId={campaignId} training={trainingModel} onChanged={ovState.reload} onTrainStarted={onTrainStarted} />
              </TabsContent>

              <TabsContent value="model">
                {!o.models.length ? (
                  <EmptyState icon={Gauge} title="No model yet" body="Train a model on the Past leads tab. Its accuracy on held-out leads, the 98% target line and the majority-class baseline will appear here — whatever they turn out to be." />
                ) : (
                  <div className="space-y-5">
                    <ModelPicker models={o.models} modelId={modelId} setModelId={setModelId} />
                    <Async state={modelState} loading={<LoadingBlock rows={8} />}>
                      {(m) => <ModelReport key={`${m.id}-${m.status}`} model={m} busy={!!o.trainingModelId || !!watching}
                        onChanged={() => { ovState.reload(); modelState.reload(); }} onRetrain={(id) => { onTrainStarted(id); }} />}
                    </Async>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="qualify">
                <QualifyPanel ov={o} batchId={batchId} setBatchId={setBatchId} onChanged={ovState.reload} />
              </TabsContent>

              <TabsContent value="history">
                <HistoryPanel ov={o} open={(id) => { setBatchId(id); setTab("qualify"); }} />
              </TabsContent>
            </Tabs>
          </div>
        )}
      </Async>
    </div>
  );
}
