"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, Download, FileSpreadsheet, FileText, Loader2, NotebookPen, Presentation, RotateCcw, ShieldCheck, Sparkles, Trash2, Workflow, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Select, Textarea } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";
import { download } from "../plan/parts";

type Opt = { key: string; label: string; hint?: string };
type Checks = { numbers_checked: number; untraceable: { text: string; line: string }[]; untraceable_total: number } | null;
type Report = {
  id: string; status: "writing" | "done" | "failed"; title: string; understood_as: string; request: { prompt: string; focus: string[]; audience: string; length: string };
  sources: { key: string; label: string }[]; checks: Checks; mode: "llm" | "rules" | null; model: string | null; cost_usd: number | null; error: string | null; created_at: string; finished_at: string | null;
  markdown?: string; plan?: { out_of_scope?: string[] };
};
type List = { reports: Report[]; ready: boolean; agents_done: number; model: { provider: string; model: string; label: string; available: boolean }; options: { focus: Opt[]; audiences: Opt[]; lengths: Opt[]; formats: Opt[] } };
type Form = { prompt: string; focus: string[]; audience: string; length: string };

const ACCENT = "var(--m-aiq)";
const EXAMPLES = [
  "Only the wins — every plus point for the brand since the campaign started.",
  "Just the course of action: what we must do next, who does it and by when.",
  "A one-page note for our CEO: what improved, what is at risk, and the decisions we need.",
  "Competitor watch plus the keywords we lost, and how to win them back.",
];
const FORMAT_ICON: Record<string, React.ComponentType<{ className?: string }>> = { docx: FileText, pdf: FileText, pptx: Presentation, xlsx: FileSpreadsheet };
const focusColor = (i: number) => `var(--c${(i % 8) + 1})`;

function Accuracy({ checks }: { checks: Checks }) {
  if (!checks) return <Badge variant="muted"><ShieldCheck /> figures not checked</Badge>;
  const bad = checks.untraceable_total ?? checks.untraceable.length;
  return bad ? <Badge variant="warning"><AlertTriangle /> {checks.numbers_checked} figures checked · {bad} not traced</Badge> : <Badge variant="success"><ShieldCheck /> all {checks.numbers_checked} figures traced</Badge>;
}

function ReportView({ row, formats, withC, onDeleted, onReuse }: { row: Report; formats: Opt[]; withC: (u: string) => string; onDeleted: () => void; onReuse: (f: Form) => void }) {
  const full = useApi<{ report: Report }>(row.status === "done" ? withC(`/api/reports/custom?id=${row.id}`) : null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const remove = async () => {
    setBusy("delete");
    try {
      await api.del(withC(`/api/reports/custom?id=${row.id}`));
      toast.success("Report removed");
      onDeleted();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
      setConfirm(false);
    }
  };
  const reuse = () => onReuse({ prompt: row.request.prompt ?? "", focus: row.request.focus ?? [], audience: row.request.audience ?? "marketing", length: row.request.length ?? "standard" });

  if (row.status === "writing")
    return (
      <div className="flex items-start gap-3 rounded-xl border border-dashed p-4 text-sm">
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" style={{ color: ACCENT }} />
        <p className="text-muted-foreground">Reading your request, choosing the data that answers it and writing the report. This usually takes one to three minutes — you can leave this page and come back.</p>
      </div>
    );
  if (row.status === "failed")
    return (
      <div className="space-y-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
        <p className="flex items-start gap-2 font-semibold text-destructive"><XCircle className="mt-0.5 size-4 shrink-0" /> This report could not be written</p>
        <p className="text-muted-foreground">{row.error ?? "No reason was recorded."}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={reuse}><RotateCcw /> Put this request back in the form</Button>
          <Button size="sm" variant="ghost" loading={busy === "delete"} onClick={remove}><Trash2 /> Remove</Button>
        </div>
      </div>
    );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {row.mode === "llm" ? <Badge variant="info"><Sparkles /> {row.model ?? "language model"}</Badge> : <Badge variant="muted">computed figures only — no model was available</Badge>}
        <Accuracy checks={row.checks} />
        {row.cost_usd != null && <Badge variant="outline">model cost ${row.cost_usd.toFixed(2)}</Badge>}
      </div>
      <div className="rounded-xl border bg-muted/30 p-3 text-sm">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">How your request was read</p>
        <p className="mt-1">{row.understood_as || "—"}</p>
        {row.sources.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Written from: {row.sources.map((s) => s.label).join(" · ")}</p>}
        {(full.data?.report.plan?.out_of_scope ?? []).length > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> Not in the data: {full.data!.report.plan!.out_of_scope!.join("; ")}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {formats.map((f) => {
          const Icon = FORMAT_ICON[f.key] ?? Download;
          return (
            <Button key={f.key} size="sm" variant={f.key === "docx" ? "brand" : "outline"} disabled={busy !== null} onClick={() => download(withC(`/api/reports/custom?id=${row.id}&format=${f.key}`), (b) => setBusy(b ? f.key : null))}>
              {busy === f.key ? <Loader2 className="animate-spin" /> : <Icon />} {f.label}
            </Button>
          );
        })}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={reuse} title="Put this request back in the form to adjust it"><RotateCcw /> Reuse request</Button>
        {confirm ? (
          <Button size="sm" variant="destructive" loading={busy === "delete"} onClick={remove}><Trash2 /> Confirm remove</Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}><Trash2 /> Remove</Button>
        )}
      </div>
      <Async state={full} loading={<LoadingBlock rows={4} />}>{(d) => (
        <div className="max-h-[70vh] overflow-y-auto rounded-xl border bg-card p-4 sm:p-6">
          <Markdown>{d.report.markdown || "_The report is empty._"}</Markdown>
          {(d.report.checks?.untraceable ?? []).length > 0 && (
            <div className="mt-6 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
              <p className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300"><AlertTriangle className="size-4" /> Figures that could not be traced to the data</p>
              <p className="mt-1 text-xs text-muted-foreground">These numbers are in the text but not in the data the report was written from. Check them before you share the report.</p>
              <ul className="mt-2 space-y-1 text-xs">{d.report.checks!.untraceable.slice(0, 20).map((u, i) => <li key={i}><span className="font-semibold tabular">{u.text}</span> — <span className="text-muted-foreground">{u.line}</span></li>)}</ul>
            </div>
          )}
        </div>
      )}</Async>
    </div>
  );
}

export default function ReportsPage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const [writing, setWriting] = React.useState(false);
  const state = useApi<List>(campaign ? withC("/api/reports/custom") : null, { poll: writing ? 4000 : undefined });
  const [form, setForm] = React.useState<Form>({ prompt: "", focus: [], audience: "marketing", length: "standard" });
  const [sending, setSending] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const formRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => { setWriting(!!state.data?.reports.some((r) => r.status === "writing")); }, [state.data]);

  if (loading) return <><PageHeader icon={NotebookPen} accent={ACCENT} title="Custom reports" /><LoadingBlock rows={5} /></>;
  if (!campaign) return <><PageHeader icon={NotebookPen} accent={ACCENT} title="Custom reports" /><NoCampaign what="a custom report" /></>;

  const toggle = (k: string) => setForm((f) => ({ ...f, focus: f.focus.includes(k) ? f.focus.filter((x) => x !== k) : [...f.focus, k] }));
  const submit = async () => {
    if (!form.prompt.trim() && !form.focus.length) { toast.error("Say what the report should cover", { description: "Describe it in your own words, tick one or more topics, or both." }); return; }
    setSending(true);
    try {
      const r = await api.post<{ id: string }>(withC("/api/reports/custom"), form);
      toast.success("Writing your report", { description: "It appears in the list on the right and opens when it is ready." });
      setOpen(r.id);
      setWriting(true);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSending(false);
    }
  };
  const reuse = (f: Form) => { setForm(f); formRef.current?.focus(); window.scrollTo({ top: 0, behavior: "smooth" }); };

  return (
    <>
      <PageHeader icon={NotebookPen} accent={ACCENT} title="Custom reports"
        description="Ask for the report you need in your own words — only the wins, only what to do next, or any mix. It is written from this campaign's results, around the brand and the brief, and every figure is checked against the data."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      <Async state={state}>{(d) => {
        if (!d.ready)
          return <EmptyState icon={Workflow} title="Nothing to report on yet" body="A custom report is written from the agents' finished results. Run the campaign builder first."
            action={<Button asChild variant="brand"><Link href={withC("/builder")}>Open the campaign builder</Link></Button>} />;
        const focusLabel = (k: string) => d.options.focus.find((f) => f.key === k)?.label ?? k;
        const current = open ?? d.reports[0]?.id ?? null;
        return (
          <div className="grid gap-5 lg:grid-cols-5">
            <Card className="h-fit lg:col-span-2" style={{ borderTop: `4px solid ${ACCENT}` }}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><NotebookPen className="size-5" style={{ color: ACCENT }} /> What should the report say?</CardTitle>
                <CardDescription>Write it the way you would brief a colleague. Ticking topics is optional — use them alone or with your own words.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <Field label="Your request" hint={`${form.prompt.length} / 4000`}>
                  <Textarea ref={formRef} rows={5} maxLength={4000} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                    placeholder="e.g. Only the plus points for the brand this quarter, then the three things we must do next month." />
                </Field>
                <div className="flex flex-wrap gap-1.5">
                  {EXAMPLES.map((x) => (
                    <button key={x} type="button" onClick={() => setForm({ ...form, prompt: x })} className="cursor-pointer rounded-full border px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground">{x}</button>
                  ))}
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium">Topics <span className="font-normal text-muted-foreground">— tick any mix</span></p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {d.options.focus.map((f, i) => {
                      const on = form.focus.includes(f.key);
                      return (
                        <button key={f.key} type="button" aria-pressed={on} onClick={() => toggle(f.key)}
                          className={cn("flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 text-left transition-colors", on ? "bg-card shadow-sm" : "hover:bg-muted/60")}
                          style={on ? { borderColor: focusColor(i), background: `color-mix(in oklab, ${focusColor(i)} 9%, transparent)` } : undefined}>
                          <CheckCircle2 className={cn("mt-0.5 size-4 shrink-0", !on && "text-muted-foreground/40")} style={on ? { color: focusColor(i) } : undefined} />
                          <span className="min-w-0"><span className="block text-sm font-semibold leading-tight">{f.label}</span><span className="mt-0.5 block text-xs text-muted-foreground">{f.hint}</span></span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Written for">
                    <Select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>{d.options.audiences.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</Select>
                  </Field>
                  <Field label="Length">
                    <Select value={form.length} onChange={(e) => setForm({ ...form, length: e.target.value })}>{d.options.lengths.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</Select>
                  </Field>
                </div>
                {d.model.available ? (
                  <p className="flex items-start gap-2 text-xs text-muted-foreground"><Sparkles className="mt-0.5 size-3.5 shrink-0" style={{ color: ACCENT }} /> Read and written by {d.model.label}. You can change the model in <Link href="/settings" className="font-medium text-primary underline underline-offset-2">Settings → Models</Link> (“Custom reports”).</p>
                ) : (
                  <p className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> No model key is set, so the report will be put together from the computed figures for the topics that match your request. Add an Anthropic key in <Link href="/settings" className="font-medium underline underline-offset-2">Settings → Keys</Link> to have it written to your exact request.</p>
                )}
                <Button variant="brand" className="w-full" loading={sending} onClick={submit}><Sparkles /> Write the report</Button>
              </CardContent>
            </Card>
            <Card className="lg:col-span-3">
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><FileText className="size-5 text-primary" /> Your reports</CardTitle>
                <CardDescription>Saved for this campaign. Download any of them as Word, PDF, PowerPoint or Excel — downloading never calls the model again.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {!d.reports.length && <EmptyState icon={NotebookPen} title="No custom reports yet" body="Describe the report you need on the left and it will appear here." />}
                {d.reports.map((r) => {
                  const isOpen = current === r.id;
                  return (
                    <div key={r.id} className={cn("overflow-hidden rounded-2xl border bg-card", isOpen && "shadow-sm")} style={isOpen ? { borderLeft: `5px solid ${ACCENT}` } : undefined}>
                      <button onClick={() => setOpen(isOpen ? "" : r.id)} aria-expanded={isOpen} className="flex w-full cursor-pointer items-start gap-3 p-3 text-left sm:p-4">
                        <ChevronDown className={cn("mt-1 size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold leading-snug">{r.title}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-1.5">
                            {r.status === "writing" ? <Badge variant="info"><Loader2 className="animate-spin" /> writing</Badge> : r.status === "failed" ? <Badge variant="danger"><XCircle /> failed</Badge> : <Badge variant="success"><CheckCircle2 /> ready</Badge>}
                            {(r.request.focus ?? []).map((f) => <Badge key={f} variant="outline">{focusLabel(f)}</Badge>)}
                            <span className="text-xs text-muted-foreground">{ago(r.created_at)}</span>
                          </span>
                        </span>
                      </button>
                      {isOpen && <div className="border-t p-3 sm:p-4"><ReportView key={`${r.id}-${r.status}`} row={r} formats={d.options.formats} withC={withC} onDeleted={() => { setOpen(null); state.reload(); }} onReuse={reuse} /></div>}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </div>
        );
      }}</Async>
    </>
  );
}
