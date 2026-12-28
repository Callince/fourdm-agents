"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, FileBarChart, FileSpreadsheet, FileText, Loader2, MessagesSquare, Play, Presentation, ScrollText } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { useIsClient } from "@/components/shell/app-shell";
import { MeasureBar, periodLabel, useMeasure } from "@/lib/period";
import type { Period } from "@/lib/measure";
import { ago, cn, dateTime } from "@/lib/utils";

const A = "var(--m-plan)";
type Format = "docx" | "pptx" | "xlsx";
type Qa = { report: true; from: string; to: string; compare: Period | null; read: "council" | "rules"; council_sections: string[]; charts: number; slides: number | null; sheets: number | null; failed: string[] };
type FileRow = { id: string; kind: string; filename: string; size: number; created_at: string; qa: Qa | null };
type Job = { id: string; status: "running" | "done" | "failed"; log: string[]; error: string | null; started_at: string; finished_at: string | null; result: { files: FileRow[]; charts: number; slides: number | null; gaps: number; failed: string[] } | null };
type State = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean }; period: Period; compare: Period | null;
  formats: { key: Format; label: string }[];
  reads: { overview: "council" | "rules"; overview_read_at: string | null; council_sections: string[]; rules_sections: string[] };
  can_build: boolean; job: Job | null; files: FileRow[];
};

const KIND: Record<string, { label: string; what: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string }> = {
  docx: { label: "Document", what: "The full client-ready report: summary, the three parts with tables and charts, gaps and method.", icon: FileText, color: "var(--c6)" },
  pptx: { label: "Deck", what: "The same story in 12 to 18 slides: key figures, a chart and the findings of each module.", icon: Presentation, color: "var(--c4)" },
  xlsx: { label: "Workbook", what: "Every measured figure, the findings, the gaps and the scorecard, one sheet per section.", icon: FileSpreadsheet, color: "var(--c5)" },
};
const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function ReportsPage() {
  const client = useIsClient();
  const m = useMeasure();
  const url = m.withP("/api/measure/report");
  const [polling, setPolling] = React.useState(false);
  const state = useApi<State>(url, { poll: polling ? 2500 : undefined });
  const [picked, setPicked] = React.useState<Record<Format, boolean>>({ docx: true, pptx: true, xlsx: true });
  const [starting, setStarting] = React.useState(false);
  const running = state.data?.job?.status === "running";
  React.useEffect(() => { setPolling(!!running); }, [running]);
  const logRef = React.useRef<HTMLOListElement>(null);
  const lines = state.data?.job?.log.length ?? 0;
  React.useEffect(() => { if (running && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [running, lines]);

  const chosen = (Object.keys(picked) as Format[]).filter((k) => picked[k]);
  const build = async () => {
    if (!url || !chosen.length) return;
    setStarting(true);
    try {
      await api.post(url, { formats: chosen });
      setPolling(true); state.reload();
    } catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
    finally { setStarting(false); }
  };

  return (
    <>
      <PageHeader title="Reports" icon={FileBarChart} accent={A} actions={<MeasureBar m={m} />}
        description="One client-ready report of the period you picked: performance, website audience and SEO achievements, as a document, a deck and a workbook. Every figure is the one the measurement pages show." />
      {!m.loading && !m.campaign ? <NoCampaign what="the report" /> : (
        <Async state={state}>
          {(d) => {
            const job = d.job;
            const failed = job?.status === "failed";
            const done = job?.status === "done" ? job : null;
            return (
              <div className="space-y-5">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Build the report</CardTitle>
                    <CardDescription>
                      For <span className="tabular font-semibold text-foreground">{periodLabel(d.period)}</span>
                      {d.compare ? <> against <span className="tabular font-semibold text-foreground">{periodLabel(d.compare)}</span></> : ", with no comparison period"}. Change the period at the top of the page.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-3" role="group" aria-label="Formats to build">
                      {d.formats.map((f) => {
                        const k = KIND[f.key];
                        const on = picked[f.key];
                        return (
                          <label key={f.key} className={cn("flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors", on ? "bg-muted/50" : "hover:bg-muted/30")} style={on ? { borderColor: A } : undefined}>
                            <Checkbox checked={on} disabled={running} onCheckedChange={(v) => setPicked((p) => ({ ...p, [f.key]: v === true }))} className="mt-0.5" aria-label={f.label} />
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5 text-sm font-semibold"><k.icon className="size-4 shrink-0" style={{ color: k.color }} /> {f.label}</span>
                              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{k.what}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    <div className="flex items-start gap-3 rounded-xl border-l-4 bg-muted/50 px-3 py-2.5 text-sm" style={{ borderColor: d.reads.overview === "council" ? "var(--m-settings)" : A }}>
                      <MessagesSquare className="mt-0.5 size-4 shrink-0" style={{ color: "var(--m-settings)" }} />
                      <div className="min-w-0 space-y-1">
                        {d.reads.overview === "council" ? (
                          <p><span className="font-semibold">The executive summary will carry the council read</span> of the whole picture for this period{d.reads.overview_read_at ? `, saved on ${d.reads.overview_read_at}` : ""}.</p>
                        ) : (
                          <p><span className="font-semibold">The executive summary will carry the rules read.</span> No council read of the whole picture exists for exactly this period, so the headline is written by code from the measured figures and labelled as such.</p>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {d.reads.council_sections.length > 0 ? `Sections with a council read: ${d.reads.council_sections.join(", ")}. ` : "No section has a council read for this period. "}
                          {d.reads.rules_sections.length > 0 && d.reads.council_sections.length > 0 ? `Rules read: ${d.reads.rules_sections.join(", ")}. ` : ""}
                          {!client && <><Link href={m.href("/insights")} className="font-semibold text-foreground underline-offset-2 hover:underline">Convene the council first</Link> to have its findings in the report.</>}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <Button variant="brand" disabled={!d.can_build || running || starting || !chosen.length} onClick={build}>
                        {running || starting ? <Loader2 className="animate-spin" /> : <Play />} {running ? "Building the report" : "Build the report"}
                      </Button>
                      {!chosen.length && <p className="text-xs text-muted-foreground">Choose at least one format.</p>}
                      {!d.can_build && <p className="text-xs text-muted-foreground">Your role can download reports but cannot build one.</p>}
                      {d.campaign.is_demo && <Badge variant="warning">Demo brand: synthetic figures</Badge>}
                    </div>
                  </CardContent>
                </Card>

                {running && job && (
                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-base"><Loader2 className="size-4 animate-spin" style={{ color: A }} /> The report is being built</CardTitle>
                      <CardDescription>Each module is measured for the period, then the files are written. This takes a minute or two; you can leave the page.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <ol ref={logRef} className="max-h-64 space-y-1 overflow-y-auto break-words rounded-xl bg-muted/50 p-3 font-mono text-xs" aria-live="polite">
                        {job.log.length ? job.log.map((l, i) => <li key={i}>{l}</li>) : <li>Starting…</li>}
                      </ol>
                    </CardContent>
                  </Card>
                )}
                {failed && job && (
                  <Card className="border-rose-500/40">
                    <CardContent className="flex items-start gap-3 p-4 text-sm">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-500" />
                      <div className="min-w-0">
                        <p className="font-semibold">The last build did not finish</p>
                        <p className="break-words text-muted-foreground">{job.error}</p>
                        {job.log.length > 0 && (
                          <details className="mt-2 text-xs text-muted-foreground">
                            <summary className="cursor-pointer font-semibold">Work log</summary>
                            <ol className="mt-1 max-h-48 space-y-1 overflow-y-auto break-words rounded-xl bg-muted/50 p-3 font-mono">{job.log.map((l, i) => <li key={i}>{l}</li>)}</ol>
                          </details>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )}
                {done?.result && (
                  <Card>
                    <CardContent className="flex items-start gap-3 p-4 text-sm">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                      <div className="min-w-0">
                        <p className="font-semibold">Built {ago(done.finished_at)} for this period</p>
                        <p className="text-muted-foreground">
                          <span className="tabular">{done.result.files.length}</span> {done.result.files.length === 1 ? "file" : "files"}, <span className="tabular">{done.result.charts}</span> charts
                          {done.result.slides != null ? <>, <span className="tabular">{done.result.slides}</span> slides</> : null}. <span className="tabular">{done.result.gaps}</span> {done.result.gaps === 1 ? "gap is" : "gaps are"} listed in the report under what could not be measured.
                        </p>
                        {done.result.failed.length > 0 && <p className="mt-1 text-amber-700 dark:text-amber-300">Could not be measured and listed as a gap: {done.result.failed.join(", ")}.</p>}
                        <details className="mt-2 text-xs text-muted-foreground">
                          <summary className="cursor-pointer font-semibold">Work log</summary>
                          <ol className="mt-1 max-h-48 space-y-1 overflow-y-auto break-words rounded-xl bg-muted/50 p-3 font-mono">{done.log.map((l, i) => <li key={i}>{l}</li>)}</ol>
                        </details>
                      </div>
                    </CardContent>
                  </Card>
                )}

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base"><ScrollText className="size-4" style={{ color: A }} /> Report files</CardTitle>
                    <CardDescription>The newest file of each kind for this brief. Building again replaces the file of the same kind.</CardDescription>
                  </CardHeader>
                  {d.files.length === 0 ? (
                    <CardContent>
                      <EmptyState icon={FileBarChart} title="No report has been built for this brief yet" body="Choose the formats above and build the report. The files appear here for download." />
                    </CardContent>
                  ) : (
                    <CardContent className="divide-y p-0">
                      {d.files.map((f) => {
                        const k = KIND[f.kind] ?? KIND.docx;
                        const samePeriod = f.qa && f.qa.from === d.period.from && f.qa.to === d.period.to;
                        return (
                          <div key={f.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: k.color }}><k.icon className="size-4.5" /></span>
                            <div className="min-w-0 flex-1">
                              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                                {k.label}
                                {f.qa && <Badge variant={f.qa.read === "council" ? "info" : "muted"}>{f.qa.read === "council" ? "Council read" : "Rules read"}</Badge>}
                                {f.qa && !samePeriod && <Badge variant="outline">Another period</Badge>}
                              </p>
                              <p className="truncate text-xs text-muted-foreground" title={f.filename}>{f.filename}</p>
                              <p className="tabular mt-0.5 text-xs text-muted-foreground">
                                {f.qa ? periodLabel({ from: f.qa.from, to: f.qa.to }) : "Period not recorded"} · {size(f.size)} · {dateTime(f.created_at)} ({ago(f.created_at)})
                              </p>
                            </div>
                            <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
                              <a href={`/api/exports/${f.id}`} download={f.filename}><Download /> Download</a>
                            </Button>
                          </div>
                        );
                      })}
                    </CardContent>
                  )}
                </Card>
              </div>
            );
          }}
        </Async>
      )}
    </>
  );
}
