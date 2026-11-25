"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowDown, ArrowUp, ClipboardPaste, Download, Flame, History, Inbox, Search, Snowflake, Sun, Trash2, Users } from "lucide-react";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn, dateTime, fmtInt, pct } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Chart } from "@/components/ui/charts";
import type { Batch, ModelLite, Overview, ScoredRow } from "@/server/leads/types";
import { Dropzone, upload } from "./data-panel";
import { Kpi, ProbBar } from "./viz";

type BatchPage = { batch: Batch; rows: ScoredRow[]; total: number; limit: number; offset: number; histogram: { bucket: string; n: number }[] };

const BAND: Record<string, { cls: string; icon: React.ComponentType<{ className?: string }> }> = {
  Hot: { cls: "bg-rose-500/12 text-rose-700 dark:text-rose-300", icon: Flame },
  Warm: { cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300", icon: Sun },
  Cold: { cls: "bg-sky-500/12 text-sky-700 dark:text-sky-300", icon: Snowflake },
};
export const BandChip = ({ band }: { band: string }) => {
  const b = BAND[band] ?? BAND.Warm;
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold", b.cls)}><b.icon className="size-3" />{band}</span>;
};

export function ActiveModelNote({ model }: { model: ModelLite }) {
  const met = model.status === "ready";
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl border p-4 text-sm", met ? "border-emerald-500/30 bg-emerald-500/5" : "border-amber-500/40 bg-amber-500/5")}>
      {!met && <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />}
      <p>
        Scoring with <b>{model.algo_label}</b> — held-out accuracy <b className="tabular">{pct(model.accuracy, 1)}</b> (95% CI {pct(model.ci_low, 1)}–{pct(model.ci_high, 1)}, majority baseline {pct(model.baseline, 1)}) against a {pct(model.target_accuracy, 0)} target.{" "}
        {met ? "The target was met on held-out leads." : <>This model is <b>below its target</b>: treat the labels as a ranking aid — work Hot leads first — not as a final decision. Roughly {model.accuracy != null ? Math.round((1 - model.accuracy) * 100) : "—"} in 100 labels will be wrong.</>}
      </p>
    </div>
  );
}

export function QualifyPanel({ ov, batchId, setBatchId, onChanged }: { ov: Overview; batchId: string | null; setBatchId: (id: string | null) => void; onChanged: () => void }) {
  const active = ov.models.find((m) => m.id === ov.activeModelId) ?? null;
  const [busy, setBusy] = React.useState(false);
  const [text, setText] = React.useState("");
  const [err, setErr] = React.useState<{ message: string; hint?: string } | null>(null);

  if (!active) {
    return <EmptyState icon={Users} title="No model to qualify leads with yet" body="Upload your past leads and train a model first. New leads can be scored as soon as a model has been trained and tested." />;
  }

  const done = (b: Batch) => {
    toast.success(`${fmtInt(b.qualified)} of ${fmtInt(b.rows)} leads qualified`, { description: (b.summary.warnings ?? [])[0] });
    setBatchId(b.id); setText(""); onChanged();
  };
  const onFile = async (f: File) => {
    setBusy(true); setErr(null);
    try { const form = new FormData(); form.append("file", f); done(await upload<Batch>("/api/leads/score", form)); }
    catch (e) { const x = e as Error & { hint?: string }; setErr({ message: x.message, hint: x.hint }); }
    finally { setBusy(false); }
  };
  const onPaste = async () => {
    setBusy(true); setErr(null);
    try { done(await api.post<Batch>("/api/leads/score", { text })); }
    catch (e) { const x = e as ApiClientError; setErr({ message: x.message, hint: x.hint }); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-5">
      <ActiveModelNote model={active} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Upload new leads</CardTitle><CardDescription>Same column names as the training file; the outcome column is not needed. Unknown values and missing columns are tolerated and reported.</CardDescription></CardHeader>
          <CardContent><Dropzone onFile={onFile} busy={busy} compact title="Drop a file of new leads" hint=".xlsx, .csv, .docx, .pptx or text .pdf — up to 20,000 leads per batch" /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>…or paste rows</CardTitle><CardDescription>Copy rows from a spreadsheet including the header line.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false} placeholder={"source\tcity\tpurchase_timeline\tcalls_connected\n…"} className="font-mono text-xs" />
            <Button variant="brand" onClick={onPaste} loading={busy} disabled={text.trim().split(/\r?\n/).length < 2}><ClipboardPaste /> Qualify pasted leads</Button>
          </CardContent>
        </Card>
      </div>
      {err && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" />
          <div><p className="text-sm font-semibold">{err.message}</p>{err.hint && <p className="mt-0.5 text-sm text-muted-foreground">{err.hint}</p>}</div>
        </div>
      )}
      {batchId ? <BatchView key={batchId} id={batchId} onDeleted={() => { setBatchId(null); onChanged(); }} /> : (
        <EmptyState icon={Inbox} title="No scored leads yet" body="Upload or paste new leads above — each one gets a probability, a Qualified / Not qualified label, a Hot / Warm / Cold band and the reasons behind its score." />
      )}
    </div>
  );
}

function BatchView({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const [label, setLabel] = React.useState("");
  const [band, setBand] = React.useState("");
  const [q, setQ] = React.useState("");
  const [dq, setDq] = React.useState("");
  const [offset, setOffset] = React.useState(0);
  React.useEffect(() => { const t = setTimeout(() => { setDq(q); setOffset(0); }, 300); return () => clearTimeout(t); }, [q]);
  const qs = new URLSearchParams({ limit: "50", offset: String(offset), ...(label ? { label } : {}), ...(band ? { band } : {}), ...(dq ? { q: dq } : {}) });
  const state = useApi<BatchPage>(`/api/leads/batches/${id}?${qs}`);

  const remove = async () => {
    if (!window.confirm("Delete this scored batch?")) return;
    try { await api.del(`/api/leads/batches/${id}`); toast.success("Batch deleted"); onDeleted(); } catch (e) { toast.error((e as ApiClientError).message); }
  };

  return (
    <Async state={state} loading={<LoadingBlock rows={6} />}>
      {(d) => {
        const s = d.batch.summary;
        const thr = s.threshold ?? 0.5;
        const prefer = ["name", "full_name", "email", "phone", "mobile", "source", "campaign", "city", "product_interest", "purchase_timeline"];
        const cols = [...prefer.filter((c) => s.columns?.includes(c)), ...(s.columns ?? []).filter((c) => !prefer.includes(c))].slice(0, 4);
        const chip = (val: string, cur: string, set: (v: string) => void, text: string, n?: number) => (
          <button key={text} onClick={() => { set(cur === val ? "" : val); setOffset(0); }} className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer", cur === val ? "border-transparent text-white" : "text-muted-foreground hover:bg-muted")} style={cur === val ? { background: "var(--m-leads)" } : undefined}>
            {text}{n != null && <span className="ml-1.5 tabular opacity-80">{fmtInt(n)}</span>}
          </button>
        );
        return (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi icon={Users} label="Leads scored" value={fmtInt(d.batch.rows)} sub={d.batch.name} />
              <Kpi icon={Flame} label="Predicted qualified" value={fmtInt(d.batch.qualified)} sub={`${pct(d.batch.rows ? d.batch.qualified / d.batch.rows : null, 1)} of the batch · model prediction`} accent="var(--success)" />
              <Kpi icon={Flame} label="Hot leads" value={fmtInt(s.bands?.Hot ?? 0)} sub="probability ≥ 70% — call first" accent="var(--c7)" />
              <Kpi icon={Snowflake} label="Cold leads" value={fmtInt(s.bands?.Cold ?? 0)} sub="probability under 30%" accent="var(--c6)" />
            </div>

            {(s.warnings?.length ?? 0) > 0 && (
              <div className="space-y-1.5 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
                {s.warnings!.map((w, i) => <p key={i} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /><span>{w}</span></p>)}
              </div>
            )}

            <div className="grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
              <Card className="min-w-0">
                <CardHeader><CardTitle>Score distribution</CardTitle><CardDescription>Leads by predicted probability of qualifying. The model labels a lead Qualified from {pct(thr, 0)}.</CardDescription></CardHeader>
                <CardContent><Chart spec={{ type: "bar", data: d.histogram, x: "bucket", series: [{ key: "n", label: "Leads", color: "var(--m-leads)" }], unit: "count", height: 220 }} /></CardContent>
              </Card>
              <Card className="min-w-0">
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><CardTitle>Scored leads</CardTitle><CardDescription>Highest probability first. Personal fields are masked on screen; the CSV export has the full values.</CardDescription></div>
                    <div className="flex gap-2">
                      <Button asChild variant="outline" size="sm"><a href={`/api/leads/batches/${id}/export`} download><Download /> Export CSV</a></Button>
                      <Button variant="ghost" size="sm" onClick={remove}><Trash2 /></Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {chip("Qualified", label, setLabel, "Qualified", d.batch.qualified)}
                    {chip("Not qualified", label, setLabel, "Not qualified", d.batch.rows - d.batch.qualified)}
                    <span className="mx-1 h-5 w-px bg-border" />
                    {(["Hot", "Warm", "Cold"] as const).map((b) => chip(b, band, setBand, b, s.bands?.[b] ?? 0))}
                    <span className="relative ml-auto w-full sm:w-52">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search leads…" className="h-9 pl-9" aria-label="Search leads" />
                    </span>
                  </div>
                </CardHeader>
                <CardContent>
                  {d.rows.length === 0 ? <EmptyState icon={Search} title="No leads match these filters" className="py-8" /> : (
                    <Table>
                      <THead><TR><TH>Probability</TH><TH>Label</TH><TH>Band</TH><TH>Why</TH>{cols.map((c) => <TH key={c}>{c.replace(/_/g, " ")}</TH>)}</TR></THead>
                      <TBody>
                        {d.rows.map((r) => (
                          <TR key={r.row_no}>
                            <TD><ProbBar p={r.probability} threshold={thr} /></TD>
                            <TD><Badge variant={r.label === "Qualified" ? "success" : "muted"}>{r.label}</Badge></TD>
                            <TD><BandChip band={r.band} /></TD>
                            <TD className="min-w-[230px]">
                              <span className="flex flex-wrap gap-1">
                                {r.reasons.length === 0 && <span className="text-xs text-muted-foreground">no single column moves it</span>}
                                {r.reasons.map((x) => (
                                  <span key={x.feature} title={`${x.feature} = ${x.value}: ${x.effect >= 0 ? "+" : ""}${(x.effect * 100).toFixed(1)} points`} className={cn("inline-flex max-w-[190px] items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium", x.direction === "up" ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : "bg-rose-500/10 text-rose-700 dark:text-rose-300")}>
                                    {x.direction === "up" ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" />}
                                    <span className="truncate">{x.feature.replace(/_/g, " ")}: {x.value}</span>
                                  </span>
                                ))}
                              </span>
                            </TD>
                            {cols.map((c) => <TD key={c} className="max-w-[180px] truncate text-xs">{r.row[c] == null || r.row[c] === "" ? "—" : String(r.row[c])}</TD>)}
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="tabular">{d.total ? `${fmtInt(d.offset + 1)}–${fmtInt(Math.min(d.offset + d.limit, d.total))} of ${fmtInt(d.total)}` : "0 leads"}</span>
                    <span className="flex gap-2">
                      <Button variant="outline" size="sm" disabled={d.offset === 0} onClick={() => setOffset(Math.max(0, d.offset - d.limit))}>Previous</Button>
                      <Button variant="outline" size="sm" disabled={d.offset + d.limit >= d.total} onClick={() => setOffset(d.offset + d.limit)}>Next</Button>
                    </span>
                  </div>
                  {s.reason_method && <p className="mt-3 text-xs text-muted-foreground"><b>How “Why” is computed:</b> {s.reason_method}</p>}
                </CardContent>
              </Card>
            </div>
          </div>
        );
      }}
    </Async>
  );
}

export function HistoryPanel({ ov, open }: { ov: Overview; open: (batchId: string) => void }) {
  if (!ov.batches.length) return <EmptyState icon={History} title="No scored batches yet" body="Every batch of new leads you qualify is kept here, with the share predicted to qualify over time." />;
  const asc = [...ov.batches].sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  const trend = asc.map((b) => ({ label: new Date(b.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), rate: b.rows ? (b.qualified / b.rows) * 100 : 0, hot: b.rows ? ((b.summary.bands?.Hot ?? 0) / b.rows) * 100 : 0 }));
  const total = ov.batches.reduce((s, b) => s + b.rows, 0), qual = ov.batches.reduce((s, b) => s + b.qualified, 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={History} label="Batches scored" value={fmtInt(ov.batches.length)} />
        <Kpi icon={Users} label="Leads scored" value={fmtInt(total)} accent="var(--c3)" />
        <Kpi icon={Flame} label="Predicted qualified" value={fmtInt(qual)} sub={`${pct(total ? qual / total : null, 1)} overall`} accent="var(--success)" />
        <Kpi icon={Sun} label="Latest batch" value={pct(asc[asc.length - 1].rows ? asc[asc.length - 1].qualified / asc[asc.length - 1].rows : null, 1)} sub="predicted qualified rate" accent="var(--c4)" />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Predicted qualified rate by batch</CardTitle>
          <CardDescription>Share of each scored batch the model labelled Qualified (and Hot). These are model predictions, not observed outcomes — they become checkable once the leads are closed and added to the training file.</CardDescription>
        </CardHeader>
        <CardContent>
          {trend.length < 2 ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">A trend needs at least two batches — one has been scored so far ({pct(trend[0].rate / 100, 1)} predicted qualified).</p>
            : <Chart spec={{ type: "line", data: trend, x: "label", series: [{ key: "rate", label: "Predicted qualified", color: "var(--m-leads)" }, { key: "hot", label: "Hot", color: "var(--c7)" }], unit: "%", height: 260 }} />}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Scored batches</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <THead><TR><TH>Batch</TH><TH>Scored</TH><TH className="text-right">Leads</TH><TH className="text-right">Qualified</TH><TH>Rate</TH><TH>Hot / Warm / Cold</TH><TH>Model</TH><TH /></TR></THead>
            <TBody>
              {ov.batches.map((b) => (
                <TR key={b.id} className="cursor-pointer" onClick={() => open(b.id)}>
                  <TD className="max-w-[280px] truncate font-semibold">{b.name}</TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">{dateTime(b.created_at)}</TD>
                  <TD className="text-right tabular">{fmtInt(b.rows)}</TD>
                  <TD className="text-right tabular">{fmtInt(b.qualified)}</TD>
                  <TD><ProbBar p={b.rows ? b.qualified / b.rows : 0} /></TD>
                  <TD className="whitespace-nowrap text-xs tabular">{b.summary.bands?.Hot ?? 0} / {b.summary.bands?.Warm ?? 0} / {b.summary.bands?.Cold ?? 0}</TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">{b.summary.model?.algo_label ?? "—"}{b.summary.model?.holdout && <> · {pct(b.summary.model.holdout.accuracy, 1)} held-out</>}</TD>
                  <TD><Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); open(b.id); }}>Open</Button></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
