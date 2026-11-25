"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarRange, CheckCircle2, Columns3, Copy, FileSpreadsheet, FlaskConical, Loader2, Rows3, ShieldAlert, Sparkles, Target, Trash2, UploadCloud } from "lucide-react";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn, fmtInt, pct } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Async, EmptyState } from "@/components/ui/states";
import { Progress } from "@/components/ui/progress";
import type { Dataset, Model, Overview, ProfileColumn, ValueRole } from "@/server/leads/types";
import { Kpi } from "./viz";

export const ACCEPT = ".xlsx,.xlsm,.csv,.tsv,.docx,.pptx,.pdf";

/** multipart POST that follows the API error contract. */
export async function upload<T>(url: string, form: FormData): Promise<T> {
  const res = await fetch(url, { method: "POST", body: form, credentials: "same-origin" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (data as { error?: { message?: string; hint?: string } } | null)?.error;
    throw Object.assign(new Error(e?.message ?? `Upload failed (${res.status})`), { hint: e?.hint });
  }
  return data as T;
}

export function Dropzone({ onFile, busy, title, hint, compact }: { onFile: (f: File) => void; busy?: boolean; title: string; hint: string; compact?: boolean }) {
  const [over, setOver] = React.useState(false);
  const ref = React.useRef<HTMLInputElement>(null);
  return (
    <div
      role="button" tabIndex={0} aria-label={title}
      onClick={() => !busy && ref.current?.click()}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !busy) { e.preventDefault(); ref.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f && !busy) onFile(f); }}
      className={cn("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 text-center transition", compact ? "py-6" : "py-10",
        over ? "border-[var(--m-leads)] bg-[color-mix(in_oklab,var(--m-leads)_8%,transparent)]" : "hover:border-[var(--m-leads)] hover:bg-muted/50")}
    >
      <input ref={ref} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
      <span className="grid size-12 place-items-center rounded-2xl" style={{ background: "color-mix(in oklab, var(--m-leads) 14%, transparent)" }}>
        {busy ? <Loader2 className="size-5 animate-spin" style={{ color: "var(--m-leads)" }} /> : <UploadCloud className="size-5" style={{ color: "var(--m-leads)" }} />}
      </span>
      <p className="font-display font-semibold">{busy ? "Reading the file…" : title}</p>
      <p className="max-w-md text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

const TYPE_BADGE: Record<string, { variant: "info" | "default" | "warning" | "muted" | "outline" | "danger"; label: string }> = {
  numeric: { variant: "info", label: "Number" }, categorical: { variant: "default", label: "Category" }, datetime: { variant: "warning", label: "Date" },
  text: { variant: "muted", label: "Free text" }, id: { variant: "outline", label: "Identifier" }, pii: { variant: "danger", label: "Personal" },
  empty: { variant: "outline", label: "Empty" }, constant: { variant: "outline", label: "Constant" },
};

function ColumnRow({ c }: { c: ProfileColumn }) {
  const b = TYPE_BADGE[c.type] ?? TYPE_BADGE.text;
  const miss = c.missing_pct ?? 0;
  return (
    <TR>
      <TD className="font-mono text-[13px] font-semibold">{c.name}</TD>
      <TD><Badge variant={b.variant}>{c.type === "pii" ? `Personal · ${c.pii}` : b.label}</Badge></TD>
      <TD>
        <span className="flex items-center gap-2">
          <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${miss}%`, background: miss > 30 ? "var(--destructive)" : miss > 5 ? "var(--warning)" : "var(--success)" }} /></span>
          <span className="tabular text-xs">{miss.toFixed(1)}%</span>
        </span>
      </TD>
      <TD className="tabular">{fmtInt(c.cardinality)}</TD>
      <TD className="max-w-[340px] truncate text-xs text-muted-foreground">{c.examples.join(" · ") || "—"}</TD>
    </TR>
  );
}

const ROLE: Record<ValueRole, { label: string; cls: string }> = {
  positive: { label: "Qualified", cls: "border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  negative: { label: "Not qualified", cls: "border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  open: { label: "Open — left out", cls: "border-dashed bg-muted/60 text-muted-foreground" },
};
const NEXT: Record<ValueRole, ValueRole> = { positive: "negative", negative: "open", open: "positive" };

export function TrainingProgress({ model }: { model: Model }) {
  const p = model.progress;
  const logRef = React.useRef<HTMLDivElement>(null);
  const n = p.log?.length ?? 0;
  React.useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [n]);
  const failed = model.status === "error";
  return (
    <Card className="glow-card" style={{ "--glow": failed ? "var(--destructive)" : "var(--m-leads)" } as React.CSSProperties}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {failed ? <AlertTriangle className="size-4 text-destructive" /> : <span className="pulse-dot size-2.5 rounded-full" style={{ background: "var(--m-leads)" }} />}
          {failed ? "Training stopped" : "Training the classifier"}
        </CardTitle>
        <CardDescription>{failed ? model.error : `Step ${p.step ?? 0} of ${p.total ?? 12} — ${p.label ?? "starting"}`}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!failed && <Progress value={((p.step ?? 0) / (p.total ?? 12)) * 100} color="linear-gradient(90deg, var(--c1), var(--c2))" />}
        <div ref={logRef} className="max-h-64 overflow-y-auto rounded-xl bg-[#0b0b16] p-3 font-mono text-[11.5px] leading-relaxed text-slate-200 scrollbar-thin" aria-live="polite">
          {n ? p.log!.map((l, i) => <div key={i} className={cn("whitespace-pre-wrap", /^\[\d+\/\d+\]/.test(l) ? "mt-1 font-semibold text-fuchsia-300" : /dropped|FORCED/.test(l) ? "text-amber-300" : "text-slate-300")}>{l}</div>) : <span className="text-slate-400">Waiting for the Python engine…</span>}
        </div>
        {!failed && <p className="text-xs text-muted-foreground">The held-out leads are set aside at step 3 and scored once, at step 9. Usually one to three minutes.</p>}
      </CardContent>
    </Card>
  );
}

export function DataPanel({ ov, datasetId, setDatasetId, campaignId, training, onChanged, onTrainStarted }: {
  ov: Overview; datasetId: string | null; setDatasetId: (id: string | null) => void; campaignId: string | null; training: Model | null;
  onChanged: () => void; onTrainStarted: (modelId: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [uploadErr, setUploadErr] = React.useState<{ message: string; hint?: string } | null>(null);
  const ds = useApi<Dataset>(datasetId ? `/api/leads/datasets/${datasetId}` : null);

  const onFile = async (f: File) => {
    setBusy(true); setUploadErr(null);
    try {
      const form = new FormData();
      form.append("file", f);
      if (campaignId) form.append("c", campaignId);
      const r = await upload<{ datasetId: string; message: string }>("/api/leads/datasets", form);
      toast.success("Leads database read", { description: r.message });
      setDatasetId(r.datasetId);
      onChanged();
    } catch (e) {
      const err = e as Error & { hint?: string };
      setUploadErr({ message: err.message, hint: err.hint });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>Past leads database</CardTitle>
          <CardDescription>The history the model learns from: one row per lead, with a column that records how each lead ended.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Dropzone onFile={onFile} busy={busy} title={ov.datasets.length ? "Upload another leads database" : "Drop your leads database here"} hint="Excel (.xlsx), CSV, Word (.docx) or PowerPoint (.pptx) tables, or a text PDF — up to 60 MB. Spreadsheets are read exactly; PDF tables are reconstructed best-effort." compact={ov.datasets.length > 0} />
          {uploadErr && (
            <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" />
              <div><p className="text-sm font-semibold">{uploadErr.message}</p>{uploadErr.hint && <p className="mt-0.5 text-sm text-muted-foreground">{uploadErr.hint}</p>}</div>
            </div>
          )}
          {ov.datasets.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {ov.datasets.map((d) => (
                <button key={d.id} onClick={() => setDatasetId(d.id)} className={cn("flex max-w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition cursor-pointer", d.id === datasetId ? "border-[var(--m-leads)] bg-[color-mix(in_oklab,var(--m-leads)_8%,transparent)]" : "hover:bg-muted")}>
                  <FileSpreadsheet className="size-4 shrink-0" style={{ color: "var(--m-leads)" }} />
                  <span className="min-w-0"><span className="block truncate font-semibold">{d.name}</span><span className="block text-[11px] text-muted-foreground tabular">{fmtInt(d.rows)} leads · {d.n_columns} columns</span></span>
                  {d.synthetic && <Badge variant="muted">Synthetic demo</Badge>}
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {!datasetId ? (
        <EmptyState icon={FileSpreadsheet} title="No leads database yet" body="Upload the leads you have accumulated so far. Nothing is trained, and no accuracy is shown, until there is real history to learn from." />
      ) : (
        <Async state={ds}>
          {(d) => <DatasetView key={d.id} d={d} ov={ov} training={training} onDeleted={() => { setDatasetId(null); onChanged(); }} onTrainStarted={onTrainStarted} />}
        </Async>
      )}
    </div>
  );
}

function DatasetView({ d, ov, training, onDeleted, onTrainStarted }: { d: Dataset; ov: Overview; training: Model | null; onDeleted: () => void; onTrainStarted: (id: string) => void }) {
  const p = d.profile;
  const firstCandidate = p.targets.find((t) => t.candidate)?.column ?? "";
  const [target, setTarget] = React.useState<string>(d.target_col ?? firstCandidate);
  const tinfo = p.targets.find((t) => t.column === target) ?? null;
  const defaults = React.useCallback((col: string): Record<string, ValueRole> => {
    const t = p.targets.find((x) => x.column === col);
    return Object.fromEntries((t?.values ?? []).map((v) => [v.value, v.suggest]));
  }, [p.targets]);
  const [roles, setRoles] = React.useState<Record<string, ValueRole>>(() => (d.target_col && Object.keys(d.value_roles ?? {}).length ? d.value_roles : defaults(d.target_col ?? firstCandidate)));
  const [acc, setAcc] = React.useState("98");
  const [starting, setStarting] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);

  const counts = { positive: 0, negative: 0, open: 0 } as Record<ValueRole, number>;
  for (const v of tinfo?.values ?? []) counts[roles[v.value] ?? "open"] += v.count;
  counts.open += tinfo?.missing ?? 0;
  const labelled = counts.positive + counts.negative;
  const accNum = Number(acc) / 100;
  const problems: string[] = [];
  if (!tinfo) problems.push("Choose the column that records each lead's outcome.");
  else {
    if (!counts.positive) problems.push("Mark at least one value as Qualified.");
    if (!counts.negative) problems.push("Mark at least one value as Not qualified.");
    if (labelled > 0 && labelled < 100) problems.push(`Only ${labelled} leads have a known outcome — at least 100 are needed to hold back a test set.`);
    if (Math.min(counts.positive, counts.negative) > 0 && Math.min(counts.positive, counts.negative) < 20) problems.push("The rarer outcome has fewer than 20 examples — too few to learn or test.");
  }
  if (!(accNum >= 0.5 && accNum <= 1)) problems.push("Target accuracy must be between 50% and 100%.");
  const busyElsewhere = !!ov.trainingModelId;

  const train = async () => {
    setStarting(true);
    try {
      const r = await api.post<{ modelId: string }>("/api/leads/models", { datasetId: d.id, target, roles, targetAccuracy: accNum, forceKeep: [], exclude: [] });
      onTrainStarted(r.modelId);
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setStarting(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete “${d.name}” and the models trained on it? This cannot be undone.`)) return;
    try { await api.del(`/api/leads/datasets/${d.id}`); toast.success("Dataset deleted"); onDeleted(); } catch (e) { toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint }); }
  };

  const piiCols = p.columns.filter((c) => c.type === "pii").length;
  const cols = showAll ? p.columns : p.columns.slice(0, 12);
  const candidates = p.targets.filter((t) => t.candidate);
  const others = p.targets.filter((t) => !t.candidate);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Rows3} label="Leads in the file" value={fmtInt(p.rows)} sub={p.source.used} />
        <Kpi icon={Columns3} label="Columns" value={p.n_columns} sub={`${piiCols} personal · ${p.type_counts.categorical ?? 0} category · ${p.type_counts.numeric ?? 0} number`} accent="var(--c3)" />
        <Kpi icon={Copy} label="Exact duplicate rows" value={fmtInt(p.duplicates.exact_rows ?? 0)} sub="removed before training" accent="var(--c4)" />
        <Kpi icon={CalendarRange} label="Lead dates" value={p.date_range ? `${p.date_range.days} days` : "—"} sub={p.date_range ? `${p.date_range.from} → ${p.date_range.to}` : "No lead-creation date column found"} accent="var(--c6)" />
      </div>

      {(p.warnings.length > 0 || p.synthetic) && (
        <div className="space-y-2 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          {p.synthetic && <p className="flex gap-2"><FlaskConical className="mt-0.5 size-4 shrink-0 text-amber-600" /><span><b>Synthetic demo data.</b> Generated for the demo brand with realistic noise; it is not tuned towards the accuracy target — the result below is whatever the pipeline honestly measures.</span></p>}
          {p.warnings.map((w, i) => <p key={i} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /><span>{w}</span></p>)}
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Target className="size-4" style={{ color: "var(--m-leads)" }} /> What counts as a qualified lead?</CardTitle>
            <CardDescription>Pick the outcome column, then click a value to change what it means. Leads still open are left out of training — their result is not known yet.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Outcome column" hint={candidates.length ? undefined : "No column looked like an outcome (Status / Stage / Qualified…). Choose one manually — without it nothing can be learned."}>
              <Select value={target} onChange={(e) => { setTarget(e.target.value); setRoles(defaults(e.target.value)); }}>
                <option value="">— choose —</option>
                {candidates.length > 0 && <optgroup label="Looks like an outcome">{candidates.map((t) => <option key={t.column} value={t.column}>{t.column} ({t.values.length} values)</option>)}</optgroup>}
                {others.length > 0 && <optgroup label="Other columns with few values">{others.map((t) => <option key={t.column} value={t.column}>{t.column} ({t.values.length} values)</option>)}</optgroup>}
              </Select>
            </Field>
            {tinfo && (
              <>
                <div className="flex flex-wrap gap-2">
                  {tinfo.values.map((v) => {
                    const r = roles[v.value] ?? "open";
                    return (
                      <button key={v.value} onClick={() => setRoles((x) => ({ ...x, [v.value]: NEXT[r] }))} title="Click to change" className={cn("rounded-xl border px-3 py-1.5 text-left text-sm transition cursor-pointer hover:brightness-95", ROLE[r].cls)}>
                        <span className="font-semibold">{v.value}</span> <span className="tabular opacity-80">{fmtInt(v.count)}</span>
                        <span className="block text-[10px] font-bold uppercase tracking-wider opacity-80">{ROLE[r].label}</span>
                      </button>
                    );
                  })}
                </div>
                <div>
                  <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                    {(["positive", "negative", "open"] as ValueRole[]).map((r) => <span key={r} style={{ width: `${(counts[r] / Math.max(1, p.rows)) * 100}%`, background: r === "positive" ? "var(--success)" : r === "negative" ? "var(--destructive)" : "var(--muted-foreground)", opacity: r === "open" ? 0.35 : 0.85 }} />)}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground tabular">
                    <b className="text-foreground">{fmtInt(counts.positive)}</b> qualified · <b className="text-foreground">{fmtInt(counts.negative)}</b> not qualified · {fmtInt(counts.open)} open or blank (left out)
                    {labelled > 0 && <> · {pct(counts.positive / labelled, 1)} of closed leads are qualified</>}
                  </p>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="glow-card" style={{ "--glow": "var(--m-leads)" } as React.CSSProperties}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Sparkles className="size-4" style={{ color: "var(--m-leads)" }} /> Train the classifier</CardTitle>
            <CardDescription>Five scikit-learn models are compared by cross-validation on the training part only; the winner is tuned, calibrated and then scored once on leads it has never seen.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Accuracy target (%)" hint="The model is marked Ready only if accuracy on the held-out leads reaches this. It cannot be promised in advance — it depends on what the data allows.">
              <Input type="number" inputMode="decimal" min={50} max={100} step={0.5} value={acc} onChange={(e) => setAcc(e.target.value)} className="max-w-32 tabular" />
            </Field>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li className="flex gap-2"><ShieldAlert className="mt-0.5 size-3.5 shrink-0" style={{ color: "var(--m-leads)" }} /> Identifiers, names and anything recorded after the outcome (closed date, deal value, notes…) are withheld automatically and listed.</li>
              <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /> Accuracy is always shown beside the majority-class baseline and a 95% confidence interval.</li>
            </ul>
            {problems.length > 0 && <ul className="space-y-1 rounded-xl bg-muted/70 p-3 text-xs">{problems.map((x) => <li key={x} className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />{x}</li>)}</ul>}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="brand" size="lg" onClick={train} loading={starting} disabled={problems.length > 0 || busyElsewhere}><Sparkles /> {busyElsewhere ? "Training in progress…" : "Train model"}</Button>
              <Button variant="ghost" onClick={remove} disabled={busyElsewhere}><Trash2 /> Delete dataset</Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {training && (training.status === "training" || training.status === "error") && training.dataset_id === d.id && <TrainingProgress model={training} />}

      <Card>
        <CardHeader>
          <CardTitle>Columns</CardTitle>
          <CardDescription>Types are inferred from the values. Personal fields are masked here and never used as raw values — only derived signals (e-mail domain type, phone validity).</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <THead><TR><TH>Column</TH><TH>Type</TH><TH>Missing</TH><TH>Distinct</TH><TH>Examples</TH></TR></THead>
            <TBody>{cols.map((c) => <ColumnRow key={c.name} c={c} />)}</TBody>
          </Table>
          {p.columns.length > 12 && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll((s) => !s)}>{showAll ? "Show fewer" : `Show all ${p.columns.length} columns`}</Button>}
        </CardContent>
      </Card>
    </div>
  );
}
