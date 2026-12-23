"use client";
import * as React from "react";
import { AlertTriangle, BadgeCheck, BookOpenCheck, CheckCircle2, ChevronDown, FileSpreadsheet, FileText, Link2, Presentation, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { AgentViewProps } from "./index";

/** S10 · Report & QA — the visual summary: the summary, the QA gate's result (what was checked, what failed) and the files. */

type R = Record<string, unknown>;
const obj = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = (v: unknown): R[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as R[]) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number => (typeof v === "number" && isFinite(v) ? v : 0);

export const FILE_META: Record<string, { label: string; who: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string }> = {
  docx: { label: "Audit report", who: "For the client's marketing team", icon: FileText, color: "var(--c6)" },
  pptx: { label: "Board deck", who: "For the client's leadership", icon: Presentation, color: "var(--c2)" },
  xlsx: { label: "Data workbook", who: "For analysts: every table and the numbers register", icon: FileSpreadsheet, color: "var(--c5)" },
};

function Fold({ title, count, tone, children, open: openAtStart }: { title: string; count: number; tone: "bad" | "warn" | "ok"; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = React.useState(!!openAtStart);
  if (!count) return null;
  return (
    <div className={cn("rounded-xl border", tone === "bad" ? "border-rose-500/35 bg-rose-500/5" : tone === "warn" ? "border-amber-500/30 bg-amber-500/5" : "bg-muted/40")}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left text-sm font-semibold">
        <span>{title} <span className="tabular text-muted-foreground">({count})</span></span><ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="border-t px-3 py-2.5 text-sm">{children}</div>}
    </div>
  );
}

/** The QA gate's full result: the five checks, then what failed in each. */
export function QaPanel({ qa, className }: { qa: R | null | undefined; className?: string }) {
  const q = obj(qa);
  if (!Object.keys(q).length) return <p className={cn("rounded-xl border border-dashed p-4 text-sm text-muted-foreground", className)}>The QA gate has not run yet. It runs at the end of the audit, before any file is written.</p>;
  const mism = arr(q.mismatches), uns = arr(q.unsourced), tone = arr(q.tone), charts = arr(q.charts), mod = arr(q.modelled_unlabelled), repl = arr(q.replaced), drop = arr(q.dropped), ver = obj(q.verifier), layout = arr(q.layout);
  const badCharts = charts.filter((c) => !c.ok);
  const passed = q.passed === true;
  const checks: { label: string; ok: boolean; hard?: boolean; detail: string }[] = [
    { label: "Every figure in the narrative matches a registered cell", ok: passed, hard: true, detail: passed ? `${num(q.numbers_checked)} figures in ${num(q.narratives_checked)} lines` : `${mism.length} figure${mism.length === 1 ? "" : "s"} match no cell — export blocked` },
    { label: "Every external claim has a source and the date pulled", ok: !uns.length, detail: uns.length ? `${uns.length} without a source or date` : "all sourced" },
    { label: "Modelled figures carry the label and their range", ok: !mod.length, detail: mod.length ? `${mod.length} to label` : "all labelled" },
    { label: "Tone against the house style (tone.md)", ok: !tone.length, detail: tone.length ? `${tone.length} flag${tone.length === 1 ? "" : "s"}` : "clean" },
    { label: "Charts rendered, checked for empty series and clipped labels", ok: !badCharts.length, detail: `${charts.length - badCharts.length} of ${charts.length} drawn` },
  ];
  return (
    <div className={cn("space-y-3", className)}>
      <div className={cn("flex flex-wrap items-center gap-3 rounded-2xl border p-4", passed ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/40 bg-rose-500/5")}>
        {passed ? <ShieldCheck className="size-7 text-emerald-600 dark:text-emerald-400" /> : <ShieldAlert className="size-7 text-rose-600 dark:text-rose-400" />}
        <div className="min-w-0 flex-1"><p className="font-display font-bold">{passed ? "QA gate passed" : q.overridden ? "QA gate failed — overridden by a person" : "QA gate failed — the export is blocked"}</p>
          <p className="text-sm text-muted-foreground">{passed ? "Every figure printed in the report, the deck and the summary is the display string of a registered cell. The built files were read back and checked again." : "A figure in the narrative is not in the numbers register. Nothing is exported until the stage that wrote it is run again, or the gate is overridden."}</p></div>
        {q.overridden === true && <Badge variant="warning">Overridden</Badge>}
      </div>
      <ul className="grid gap-2 md:grid-cols-2">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start gap-2.5 rounded-xl border p-3">
            {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> : c.hard ? <XCircle className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
            <div className="min-w-0"><p className="text-sm font-medium leading-snug">{c.label}</p><p className="text-xs tabular text-muted-foreground">{c.detail}{c.hard ? " · blocks the export" : " · travels as a flag"}</p></div>
          </li>))}
      </ul>
      <Fold title="Figures that match no registered cell" count={mism.length} tone="bad" open>
        <ul className="space-y-2">{mism.map((m, i) => <li key={i}><Badge variant="danger">{str(m.figure) || "figure"}</Badge> <span className="text-xs text-muted-foreground">{str(m.where)}</span><p className="mt-0.5 text-muted-foreground">“{str(m.sentence)}”</p></li>)}</ul>
      </Fold>
      <Fold title="External claims without a source or a date" count={uns.length} tone="warn">
        <ul className="space-y-1.5">{uns.map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)} · missing {str(m.missing) || "source"}</span><p>{str(m.claim)}</p></li>)}</ul>
      </Fold>
      <Fold title="Modelled figures to label" count={mod.length} tone="warn"><ul className="space-y-1.5">{mod.map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)}</span><p>{str(m.issue)}</p></li>)}</ul></Fold>
      <Fold title="Tone flags" count={tone.length} tone="warn"><ul className="space-y-1.5">{tone.map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)}</span><p>{str(m.issue)}</p></li>)}</ul></Fold>
      <Fold title="Charts left out" count={badCharts.length} tone="warn"><ul className="space-y-1.5">{badCharts.map((m, i) => <li key={i}><b>{str(m.name)}</b> — {str(m.issue)}</li>)}</ul></Fold>
      <Fold title="Sentences from earlier stages left out of the report" count={repl.length} tone="ok">
        <p className="mb-1.5 text-xs text-muted-foreground">Each carried a figure that is not in the register; the templated sentence was used instead, so the report stays clean.</p>
        <ul className="space-y-1">{repl.map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)}</span> — {str(m.why)}</li>)}</ul>
      </Fold>
      <Fold title="Templated sentences left out" count={drop.length} tone="warn"><ul className="space-y-1">{drop.map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)}</span> — {str(m.why)}</li>)}</ul></Fold>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {layout.length > 0 && <span><Presentation className="mr-1 inline size-3.5" />{layout.length} slides, {layout.every((l) => l.ok) ? "all text fitted at a readable size" : "some text did not fit"}</span>}
        {num(q.files_read_back) > 0 && <span><BookOpenCheck className="mr-1 inline size-3.5" />{num(q.files_read_back)} file{num(q.files_read_back) === 1 ? "" : "s"} read back and re-checked</span>}
        {str(ver.note) && <span><BadgeCheck className="mr-1 inline size-3.5" />{str(ver.note)}</span>}
      </div>
      {arr(ver.findings).length > 0 && <Fold title="Cross-model verifier findings (advisory)" count={arr(ver.findings).length} tone="warn"><ul className="space-y-1.5">{arr(ver.findings).map((m, i) => <li key={i}><span className="text-xs text-muted-foreground">{str(m.where)}</span><p>{str(m.issue)}</p></li>)}</ul></Fold>}
    </div>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = obj(output);
  if (o.stub) return null;
  const sp = obj(o.summary_parts), files = arr(o.files), glance = arr(o.glance), og = arr(o.overridden_gates), stale = arr(o.stale_rules), sources = arr(o.sources);
  return (
    <div className="space-y-4">
      {glance.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {glance.slice(0, 5).map((g, i) => (
            <div key={i} className="glow-card rounded-2xl border bg-card p-4"><p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{str(g.label)}</p><p className="mt-1.5 font-display text-xl font-bold tabular">{str(g.value)}</p>{str(g.note) && <p className="text-xs text-muted-foreground">{str(g.note)}</p>}</div>))}
        </div>)}
      {str(sp.headline) && (
        <Card><CardHeader><CardTitle>Executive summary</CardTitle><CardDescription>{str(sp.mode) === "llm" ? "Written by a model over the registered figures; every number is a cell." : "Written from the computed figures by template (no model was used)."}</CardDescription></CardHeader>
          <CardContent className="space-y-2.5"><p className="font-display text-base font-semibold leading-snug">{str(sp.headline)}</p>{strs(sp.paragraphs).map((p, i) => <p key={i} className="text-sm leading-relaxed text-muted-foreground">{p.replace(/`/g, "")}</p>)}
            {strs(sp.actions).length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">{strs(sp.actions).map((a, i) => <li key={i}>{a}</li>)}</ul>}</CardContent></Card>)}
      <Card><CardHeader><CardTitle>QA gate</CardTitle><CardDescription>What was checked before anything was exported, and what failed.</CardDescription></CardHeader><CardContent><QaPanel qa={obj(o.qa)} /></CardContent></Card>
      <Card><CardHeader><CardTitle>Files</CardTitle><CardDescription>All three are built from the same computed data, so they cannot disagree. Download them from Next campaign &amp; reports.</CardDescription></CardHeader>
        <CardContent>{files.length ? (<div className="grid gap-3 md:grid-cols-3">{files.map((f, i) => { const m = FILE_META[str(f.kind)] ?? FILE_META.docx; return (
          <a key={i} href={`/api/exports/${str(f.id)}`} className="flex items-center gap-3 rounded-xl border p-3 transition-colors hover:bg-muted/60"><span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${m.color} 16%, transparent)` }}><m.icon className="size-5" style={{ color: m.color }} /></span>
            <span className="min-w-0"><span className="block text-sm font-semibold">{m.label}</span><span className="block truncate text-xs text-muted-foreground">{str(f.filename)} · {Math.max(1, Math.round(num(f.size) / 1024))} KB</span></span></a>); })}</div>)
          : <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No file was exported. The QA result above says why.</p>}</CardContent></Card>
      {(og.length > 0 || stale.length > 0 || sources.length > 0) && (
        <div className="flex flex-wrap gap-2 text-xs">
          {og.map((g, i) => <Badge key={i} variant="warning">{str(g.stage)} gate overridden by {str(g.by)}</Badge>)}
          {stale.length > 0 && <Badge variant="warning">{stale.length} stale platform rule{stale.length === 1 ? "" : "s"}</Badge>}
          {sources.length > 0 && <Badge variant="outline"><Link2 /> {sources.length} sources listed with dates</Badge>}
        </div>)}
    </div>
  );
}
