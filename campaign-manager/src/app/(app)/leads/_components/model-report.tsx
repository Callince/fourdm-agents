"use client";
import * as React from "react";
import { toast } from "sonner";
import { Activity, AlertTriangle, BadgeCheck, CheckCircle2, CircleSlash, Crosshair, Gauge, Info, Layers, MessageSquareText, RefreshCw, Scale, ShieldAlert, ShieldCheck, Sigma, Star, Target, Trash2, TrendingUp, XCircle } from "lucide-react";
import { api, type ApiClientError } from "@/lib/api";
import { cn, dateTime, fmtInt, pct } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import type { Diagnosis, GuardRow, Model, ModelLite } from "@/server/leads/types";
import { AccuracyGauge, CandidateDots, ConfusionMatrix, Curve, Kpi, LearningCurve, TargetBullet } from "./viz";
import { TrainingProgress } from "./data-panel";

export function StatusBadge({ status }: { status: Model["status"] }) {
  if (status === "ready") return <Badge variant="success"><BadgeCheck /> Target met</Badge>;
  if (status === "below_target") return <Badge variant="warning"><AlertTriangle /> Below target</Badge>;
  if (status === "training") return <Badge variant="info"><RefreshCw className="animate-spin" /> Training</Badge>;
  return <Badge variant="danger"><XCircle /> Failed</Badge>;
}

const SEV: Record<Diagnosis["severity"], { cls: string; label: string; icon: React.ComponentType<{ className?: string }> }> = {
  high: { cls: "border-rose-500/40 bg-rose-500/5", label: "Main limit", icon: AlertTriangle },
  medium: { cls: "border-amber-500/40 bg-amber-500/5", label: "Contributes", icon: AlertTriangle },
  low: { cls: "border-emerald-500/30 bg-emerald-500/5", label: "Not the problem", icon: CheckCircle2 },
  info: { cls: "border-sky-500/30 bg-sky-500/5", label: "Note", icon: Info },
};
const SEV_TEXT: Record<Diagnosis["severity"], string> = { high: "text-rose-600 dark:text-rose-300", medium: "text-amber-600 dark:text-amber-300", low: "text-emerald-600 dark:text-emerald-300", info: "text-sky-600 dark:text-sky-300" };

export function ModelPicker({ models, modelId, setModelId }: { models: ModelLite[]; modelId: string | null; setModelId: (id: string) => void }) {
  if (models.length < 2) return null;
  return (
    <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
      {models.map((m) => (
        <button key={m.id} onClick={() => setModelId(m.id)} className={cn("flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition cursor-pointer", m.id === modelId ? "border-[var(--m-leads)] bg-[color-mix(in_oklab,var(--m-leads)_8%,transparent)]" : "hover:bg-muted")}>
          <span>
            <span className="flex items-center gap-1.5 font-semibold">{m.algo_label ?? (m.status === "training" ? "Training…" : "Model")} {m.active && <Star className="size-3.5 fill-amber-400 text-amber-400" aria-label="Active model" />}</span>
            <span className="block text-[11px] text-muted-foreground tabular">{dateTime(m.created_at)}{m.accuracy != null && <> · {pct(m.accuracy, 1)} vs {pct(m.target_accuracy, 0)}</>}</span>
          </span>
          <StatusBadge status={m.status} />
        </button>
      ))}
    </div>
  );
}

export function ModelReport({ model, onChanged, onRetrain, busy }: { model: Model; onChanged: () => void; onRetrain: (modelId: string) => void; busy: boolean }) {
  if (model.status === "training") return <TrainingProgress model={model} />;
  if (model.status === "error" || !model.metrics || !model.result || !model.features) {
    return (
      <div className="space-y-4">
        <TrainingProgress model={{ ...model, status: "error" }} />
        <Button variant="outline" onClick={async () => { await api.del(`/api/leads/models/${model.id}`).catch(() => {}); onChanged(); }}><Trash2 /> Remove this attempt</Button>
      </div>
    );
  }
  return <Report model={model} onChanged={onChanged} onRetrain={onRetrain} busy={busy} />;
}

function Report({ model, onChanged, onRetrain, busy }: { model: Model; onChanged: () => void; onRetrain: (id: string) => void; busy: boolean }) {
  const m = model.metrics!, r = model.result!, f = model.features!;
  const met = model.status === "ready";
  const target = model.target_accuracy;
  const [explaining, setExplaining] = React.useState(false);
  const [explanation, setExplanation] = React.useState(model.explanation);
  const [noLLM, setNoLLM] = React.useState(false);

  const activate = async () => {
    try { await api.post(`/api/leads/models/${model.id}/activate`); toast.success("This model now qualifies new leads"); onChanged(); } catch (e) { toast.error((e as ApiClientError).message); }
  };
  const remove = async () => {
    if (!window.confirm("Delete this model and the batches scored with it?")) return;
    try { await api.del(`/api/leads/models/${model.id}`); toast.success("Model deleted"); onChanged(); } catch (e) { toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint }); }
  };
  const explain = async () => {
    setExplaining(true);
    try {
      const res = await api.post<{ explanation: Model["explanation"] }>(`/api/leads/models/${model.id}/explain`);
      if (res.explanation) setExplanation(res.explanation); else setNoLLM(true);
    } catch (e) { toast.error((e as ApiClientError).message); } finally { setExplaining(false); }
  };

  const impMax = Math.max(0.0001, ...f.importance.map((i) => Math.max(0, i.auc_drop ?? i.accuracy_drop)));
  const lc = r.learning_curve;

  return (
    <div className="space-y-5">
      {/* verdict */}
      <Card className="glow-card overflow-hidden" style={{ "--glow": met ? "var(--success)" : "var(--m-leads)" } as React.CSSProperties}>
        <CardContent className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[340px_1fr] lg:items-center">
          <AccuracyGauge accuracy={m.accuracy} low={m.ci.low} high={m.ci.high} target={target} baseline={m.baseline.accuracy} met={met} />
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={model.status} />
              {model.active ? <Badge variant="brand"><Star /> Active model</Badge> : <Badge variant="outline">Not active</Badge>}
              <Badge variant="muted">{r.algo_label}</Badge>
              <Badge variant="outline">observed · measured once on {fmtInt(m.support.total)} held-out leads</Badge>
            </div>
            <div>
              <h2 className="font-display text-xl font-bold tracking-tight sm:text-2xl">{r.verdict.headline}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">{r.verdict.detail}</p>
            </div>
            <TargetBullet accuracy={m.accuracy} low={m.ci.low} high={m.ci.high} target={target} baseline={m.baseline.accuracy} />
            <div className="flex flex-wrap gap-2">
              {!model.active && <Button variant="brand" onClick={activate}><Star /> Use this model to qualify leads</Button>}
              <Button variant="outline" onClick={explain} loading={explaining}><MessageSquareText /> Explain in plain words</Button>
              <Button variant="ghost" onClick={remove}><Trash2 /> Delete</Button>
            </div>
            {noLLM && !explanation && <p className="text-xs text-muted-foreground">No language-model key is configured for this brand, so the written explanation is omitted. Every figure on this page is computed without one.</p>}
          </div>
        </CardContent>
        {explanation && (
          <div className="border-t bg-muted/40 px-5 py-4 sm:px-6">
            <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground"><MessageSquareText className="size-3.5" /> Plain-language reading · written by {explanation.model} from the figures on this page</p>
            <p className="whitespace-pre-line text-sm leading-relaxed">{explanation.text}</p>
          </div>
        )}
      </Card>

      {/* headline metrics */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi icon={Scale} label="Balanced accuracy" value={pct(m.balanced_accuracy, 1)} sub="mean of the two recalls" accent="var(--c1)" />
        <Kpi icon={Crosshair} label="Precision" value={pct(m.precision, 1)} sub="of leads called qualified, how many were" accent="var(--c2)" />
        <Kpi icon={Target} label="Recall" value={pct(m.recall, 1)} sub="of qualified leads, how many were caught" accent="var(--c3)" />
        <Kpi icon={Sigma} label="F1" value={pct(m.f1, 1)} sub="precision and recall combined" accent="var(--c4)" />
        <Kpi icon={Activity} label="ROC-AUC" value={m.roc_auc?.toFixed(3) ?? "—"} sub="ranking quality · 0.5 = chance" accent="var(--c5)" />
        <Kpi icon={TrendingUp} label="PR-AUC" value={m.pr_auc?.toFixed(3) ?? "—"} sub={`chance level ${pct(m.support.positive / Math.max(1, m.support.total), 0)}`} accent="var(--c6)" />
      </div>

      {/* diagnosis */}
      <Card>
        <CardHeader>
          <CardTitle>{met ? "What the result rests on" : "Why the target was not met — and what would raise it"}</CardTitle>
          <CardDescription>Each finding is computed from this dataset: the learning curve, cross-validated predictions on the training rows and the held-out results.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          {[...r.diagnosis].sort((a, b) => "high medium info low".split(" ").indexOf(a.severity) - "high medium info low".split(" ").indexOf(b.severity)).map((d) => {
            const S = SEV[d.severity];
            return (
              <div key={d.factor} className={cn("rounded-2xl border p-4", S.cls)}>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-display font-semibold">{d.title}</p>
                  <span className={cn("inline-flex shrink-0 items-center gap-1 text-[11px] font-bold uppercase tracking-wider", SEV_TEXT[d.severity])}><S.icon className="size-3.5" />{S.label}</span>
                </div>
                <p className="mt-1.5 text-sm">{d.finding}</p>
                {d.action !== "No action needed." && <p className="mt-2 text-sm text-muted-foreground"><b className="text-foreground">What would help:</b> {d.action}</p>}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Layers className="size-4" style={{ color: "var(--m-leads)" }} /> Candidate models</CardTitle>
            <CardDescription>{r.selection.cv_folds}-fold cross-validated accuracy on the {fmtInt(r.split.train_rows)} training leads (dot = mean, bar = ±1 sd across folds). The held-out leads played no part in this choice.</CardDescription>
          </CardHeader>
          <CardContent><CandidateDots candidates={model.candidates ?? []} target={target} /></CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Gauge className="size-4" style={{ color: "var(--m-leads)" }} /> Confusion matrix — held-out leads</CardTitle>
            <CardDescription>A lead is called qualified at a probability of {pct(m.threshold, 0)} or more. {m.threshold_note} {fmtInt(m.errors)} of {fmtInt(m.support.total)} were wrong; a {pct(target, 0)} target allows {fmtInt(r.verdict.errors_allowed)}.</CardDescription>
          </CardHeader>
          <CardContent><ConfusionMatrix c={m.confusion} /></CardContent>
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle>ROC curve</CardTitle><CardDescription>AUC {m.roc_auc?.toFixed(3) ?? "—"} · dashed line = guessing</CardDescription></CardHeader>
          <CardContent><Curve points={m.curves.roc.map((p) => ({ x: p.fpr, y: p.tpr }))} xLabel="False-positive rate" yLabel="True-positive rate" color="var(--c1)" diagonal /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Precision–recall curve</CardTitle><CardDescription>PR-AUC {m.pr_auc?.toFixed(3) ?? "—"} · dashed line = share of qualified leads</CardDescription></CardHeader>
          <CardContent><Curve points={m.curves.pr.map((p) => ({ x: p.recall, y: p.precision }))} xLabel="Recall" yLabel="Precision" color="var(--c2)" flat={m.support.positive / Math.max(1, m.support.total)} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Are the probabilities honest?</CardTitle><CardDescription>Predicted probability vs the share actually qualified ({m.calibration} calibration). On the dashed line = well calibrated.</CardDescription></CardHeader>
          <CardContent><Curve points={m.curves.calibration.map((p) => ({ x: p.predicted, y: p.observed }))} xLabel="Predicted probability" yLabel="Actually qualified" color="var(--c5)" diagonal /></CardContent>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>What the model relies on</CardTitle>
            <CardDescription>Drop in held-out ROC-AUC when a column is shuffled (all features derived from it together). Bigger = the model leans on it more.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5">
              {f.importance.slice(0, 14).map((i, k) => {
                const v = Math.max(0, i.auc_drop ?? i.accuracy_drop);
                return (
                  <li key={i.feature} className="relative overflow-hidden rounded-lg">
                    <div className="absolute inset-y-0 left-0 rounded-lg opacity-20" style={{ width: `${(v / impMax) * 100}%`, background: `var(--c${(k % 8) + 1})` }} />
                    <div className="relative flex items-center gap-3 px-2.5 py-1.5 text-sm">
                      <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold">{i.feature}</span>
                      <span className="hidden text-[11px] text-muted-foreground sm:inline">{i.type}</span>
                      <Tip content={`Accuracy drop ${(i.accuracy_drop * 100).toFixed(2)} pts (±${(i.accuracy_drop_std * 100).toFixed(2)})`}><span className="shrink-0 cursor-help font-semibold tabular">{v < 0.0005 ? "≈ 0" : `−${v.toFixed(3)}`}</span></Tip>
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">{f.importance_method}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Would more data help?</CardTitle>
            <CardDescription>
              {lc.verdict === "still_rising" ? "Accuracy is still rising as leads are added — more history should help." : lc.verdict === "plateau" ? "Accuracy has levelled off — more rows of the same kind will not close the gap." : lc.verdict === "flattening" ? "Accuracy is flattening — more rows will help only a little." : "Learning curve unavailable."}
              {lc.last_gain != null && lc.points.length >= 2 && <> ({lc.last_gain >= 0 ? "+" : ""}{(lc.last_gain * 100).toFixed(2)} pts from {fmtInt(lc.points[lc.points.length - 2].n)} to {fmtInt(lc.points[lc.points.length - 1].n)} leads)</>}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <LearningCurve points={lc.points} target={target} ceiling={lc.ceiling?.accuracy} />
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: "var(--c1)" }} /> cross-validated (unseen folds)</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed" style={{ borderColor: "var(--c3)" }} /> on its own training rows</span>
              {lc.ceiling && <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed" style={{ borderColor: "var(--c4)" }} /> ceiling — estimated ({lc.ceiling.method.split(";")[0]})</span>}
            </div>
          </CardContent>
        </Card>
      </div>

      <GuardCard model={model} onRetrain={onRetrain} busy={busy} />

      <Card>
        <CardHeader><CardTitle>How this was measured</CardTitle></CardHeader>
        <CardContent className="grid gap-x-8 gap-y-3 text-sm md:grid-cols-2">
          <Fact k="Split" v={r.split.reason} />
          <Fact k="Held-out leads" v={`${fmtInt(r.split.test_rows)}${r.split.test_range ? ` (${r.split.test_range.from} → ${r.split.test_range.to})` : ""} — ${pct(r.split.test_positive_rate, 1)} qualified. Training: ${fmtInt(r.split.train_rows)}${r.split.train_range ? ` (${r.split.train_range.from} → ${r.split.train_range.to})` : ""} — ${pct(r.split.train_positive_rate, 1)} qualified.`} />
          <Fact k="Outcome" v={`“${r.target.column}”: ${r.target.positive_values.join(", ")} = qualified; ${r.target.negative_values.join(", ")} = not. ${fmtInt(r.target.n_excluded)} leads left out (${r.target.excluded_values.map((v) => `${v.value} ${fmtInt(v.count)}`).join(", ") || "none"}).`} />
          <Fact k="Rows" v={`${fmtInt(r.data.rows_in_file)} in the file · ${fmtInt(r.data.duplicates_removed)} exact duplicates removed · ${fmtInt(r.data.rows_labelled)} with a known outcome.`} />
          <Fact k="Selection" v={r.selection.note} />
          <Fact k="Confidence interval" v={`${pct(m.ci.low, 2)}–${pct(m.ci.high, 2)} (${m.ci.method}). Baseline: ${m.baseline.note}`} />
          <Fact k="Bands used when scoring" v={r.bands.stats.map((b) => `${b.band}: ${b.qualified_rate == null ? "—" : pct(b.qualified_rate, 0)} were qualified (${fmtInt(b.n)} training leads, out-of-fold)`).join(" · ")} />
          <Fact k="Software" v={`${Object.entries(r.versions).map(([k, v]) => `${k.replace("_", "-")} ${v}`).join(" · ")} · trained in ${r.seconds}s on ${dateTime(model.created_at)}`} />
        </CardContent>
      </Card>
    </div>
  );
}

const Fact = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{k}</p><p className="mt-0.5">{v}</p></div>
);

const RULE_LABEL: Record<string, string> = {
  identifier: "Identifier", personal_name: "Personal name", no_information: "No information", post_outcome_name: "Post-outcome field",
  filled_after_outcome: "Filled after outcome", near_perfect_proxy: "Near-perfect proxy", excluded_by_user: "Excluded by you",
};

function GuardCard({ model, onRetrain, busy }: { model: Model; onRetrain: (id: string) => void; busy: boolean }) {
  const rows = model.features!.report;
  const initial = React.useMemo(() => Object.fromEntries(rows.map((r) => [r.column, r.action !== "dropped"])), [rows]);
  const [use, setUse] = React.useState<Record<string, boolean>>(initial);
  const [starting, setStarting] = React.useState(false);
  const changed = rows.filter((r) => use[r.column] !== initial[r.column]);
  const isGuardRule = (r: GuardRow) => !!r.rule && r.rule !== "excluded_by_user";
  const forceKeep = rows.filter((r) => use[r.column] && isGuardRule(r) && r.rule !== "no_information").map((r) => r.column);
  const exclude = rows.filter((r) => !use[r.column] && (r.action === "kept" || r.rule === "excluded_by_user")).map((r) => r.column);
  const newlyForced = changed.filter((r) => use[r.column] && isGuardRule(r));
  const order = { dropped: 0, forced: 1, kept: 2 } as const;
  const sorted = [...rows].sort((a, b) => order[a.action] - order[b.action] || (b.evidence.single_auc ?? 0) - (a.evidence.single_auc ?? 0));

  const retrain = async () => {
    setStarting(true);
    try {
      const cfg = model.config;
      const r = await api.post<{ modelId: string }>("/api/leads/models", { datasetId: model.dataset_id, target: cfg.target, roles: cfg.roles, targetAccuracy: model.target_accuracy, forceKeep, exclude });
      onRetrain(r.modelId);
    } catch (e) { toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint }); } finally { setStarting(false); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" style={{ color: "var(--m-leads)" }} /> Leakage guard — which columns the model may see</CardTitle>
        <CardDescription>
          {model.features!.dropped.length} of {rows.length} columns were withheld. A column that is only known after a lead is closed makes the test look brilliant and the model useless on a new lead. Switch a column on to force-keep it, or off to exclude it, then retrain.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Table>
          <THead><TR><TH>Use</TH><TH>Column</TH><TH>Decision</TH><TH>Why</TH><TH className="text-right">Alone: AUC</TH><TH className="text-right">Filled: qual. / not</TH></TR></THead>
          <TBody>
            {sorted.map((r) => (
              <TR key={r.column}>
                <TD><Switch checked={!!use[r.column]} disabled={r.rule === "no_information"} onCheckedChange={(v) => setUse((u) => ({ ...u, [r.column]: v }))} aria-label={`Use ${r.column}`} /></TD>
                <TD className="font-mono text-[13px] font-semibold">{r.column}<span className="ml-2 font-sans text-[11px] font-normal text-muted-foreground">{r.type}</span></TD>
                <TD>
                  {r.action === "dropped" ? <Badge variant="danger"><CircleSlash /> {RULE_LABEL[r.rule ?? ""] ?? "Withheld"}</Badge>
                    : r.action === "forced" ? <Badge variant="warning"><ShieldAlert /> Forced in</Badge>
                    : r.warning ? <Badge variant="warning"><AlertTriangle /> Used · check</Badge> : <Badge variant="success"><CheckCircle2 /> Used</Badge>}
                </TD>
                <TD className="min-w-[260px] max-w-[460px] text-xs text-muted-foreground">{r.reason ?? "Known when the lead arrives; no sign of leakage."}</TD>
                <TD className="text-right tabular">{r.evidence.single_auc != null ? r.evidence.single_auc.toFixed(3) : "—"}</TD>
                <TD className="text-right text-xs tabular">{r.evidence.fill_positive != null ? `${pct(r.evidence.fill_positive, 0)} / ${pct(r.evidence.fill_negative, 0)}` : "—"}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {newlyForced.length > 0 && (
          <p className="flex gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <span>You are forcing in <b>{newlyForced.map((r) => r.column).join(", ")}</b>. If a new lead does not have this value when it arrives, the accuracy you get will be inflated and will not hold in use. The model will be marked as trained with forced columns.</span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="brand" onClick={retrain} loading={starting} disabled={!changed.length || busy}><RefreshCw /> Retrain with {changed.length || "these"} change{changed.length === 1 ? "" : "s"}</Button>
          {changed.length > 0 && <Button variant="ghost" onClick={() => setUse(initial)}>Reset</Button>}
          <p className="text-xs text-muted-foreground">Every retrain is tested on the same held-out leads. Retrying many times and keeping the best run makes that test optimistic — change columns for a reason, not to chase the number.</p>
        </div>
      </CardContent>
    </Card>
  );
}
