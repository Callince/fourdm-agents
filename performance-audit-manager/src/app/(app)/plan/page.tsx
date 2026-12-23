"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, FileStack, Loader2, RefreshCw, ShieldAlert, Target, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";
import { makeDisp, PlanBody } from "@/components/agents/strategy";
import { FILE_META, QaPanel } from "@/components/agents/report";

type R = Record<string, unknown>;
type Gate = { name: string; passed: boolean; hard: boolean; reason: string; overridden?: boolean; checks: { check: string; passed: boolean; value?: number | string | null; limit?: number | string | null; note?: string }[] };
type Stage = { key: string; code: string; label: string; status: string; mode: string | null; model: string | null; gate: Gate | null; error: string | null; finished_at: string | null };
type FileRow = { id: string; kind: "docx" | "pptx" | "xlsx"; filename: string; size: number; created_at: string; qa: { passed?: boolean; overridden?: boolean; numbers_checked?: number; mismatches?: number; unsourced?: number; tone?: number; charts_failed?: number; modelled_unlabelled?: number } | null };
type Plan = {
  campaign: { id: string; name: string; brand: string; currency: string; is_demo: boolean }; building: boolean; stages: { strategy: Stage; report: Stage };
  plan: R | null; displays: Record<string, { display: string }>; files: FileRow[];
  report: { qa: R | null; summary: { headline?: string; paragraphs?: string[]; actions?: string[]; mode?: string } | null; sections: { id: string; title: string }[]; overridden_gates: R[]; stale_rules: R[]; sources: { title: string; url: string; pulled: string | null }[] } | null;
};
const A = "var(--m-plan)";
const KINDS = ["docx", "pptx", "xlsx"] as const;

function StageNote({ s, building }: { s: Stage; building: boolean }) {
  if (s.status === "done" && (!s.gate || s.gate.passed)) return null;
  const tone = s.status === "gate_failed" || s.status === "error" ? "bad" : "warn";
  const text = building && (s.status === "running" || s.status === "queued") ? `${s.code} ${s.label} is running now.`
    : s.status === "not_run" ? `${s.code} ${s.label} has not run for this audit yet.`
    : s.status === "gate_failed" ? `${s.code} stopped at its gate: ${s.gate?.reason ?? s.error ?? "it did not pass"}`
    : s.status === "error" ? `${s.code} failed: ${s.error ?? "see the work log on the audit page"}`
    : s.status === "blocked" ? `${s.code} is waiting on an earlier stage: ${s.error ?? ""}`
    : s.status === "done" && s.gate && !s.gate.passed ? `${s.code} finished with a flag: ${s.gate.reason}` : `${s.code} is ${s.status}.`;
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl border p-4", tone === "bad" ? "border-rose-500/40 bg-rose-500/5" : "border-amber-500/30 bg-amber-500/5")}>
      {building && s.status === "running" ? <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-sky-600" /> : tone === "bad" ? <ShieldAlert className="mt-0.5 size-5 shrink-0 text-rose-600 dark:text-rose-400" /> : <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />}
      <p className="min-w-0 flex-1 text-sm">{text}</p>
      <Button asChild size="sm" variant="outline"><Link href="/builder"><Workflow /> Open the audit run</Link></Button>
    </div>
  );
}

function Files({ data, canExport, onRebuild, busy }: { data: Plan; canExport: boolean; onRebuild: (kinds: string[]) => void; busy: string | null }) {
  const byKind = new Map(data.files.map((f) => [f.kind, f]));
  const qa = data.report?.qa ?? null;
  const blocked = !!qa && qa.passed === false && qa.overridden !== true;
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      {KINDS.map((k) => {
        const f = byKind.get(k), m = FILE_META[k], q = f?.qa ?? null;
        const flags = q ? (q.unsourced ?? 0) + (q.tone ?? 0) + (q.modelled_unlabelled ?? 0) + (q.charts_failed ?? 0) : 0;
        return (
          <Card key={k} className="glow-card flex flex-col">
            <CardContent className="flex flex-1 flex-col gap-3 p-5">
              <div className="flex items-start gap-3">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl" style={{ background: `color-mix(in oklab, ${m.color} 16%, transparent)` }}><m.icon className="size-6" style={{ color: m.color }} /></span>
                <div className="min-w-0"><p className="font-display text-lg font-bold">{m.label} <span className="text-xs font-semibold uppercase text-muted-foreground">.{k}</span></p><p className="text-xs text-muted-foreground">{m.who}</p></div>
              </div>
              {f ? (<>
                <p className="truncate text-xs text-muted-foreground" title={f.filename}>{f.filename} · {Math.max(1, Math.round(f.size / 1024))} KB · built {ago(f.created_at)}</p>
                <div className="rounded-xl border p-3 text-xs">
                  <p className="mb-1.5 flex items-center gap-1.5 font-semibold">{q?.passed ? <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" /> : <ShieldAlert className="size-4 text-rose-600 dark:text-rose-400" />}{q?.passed ? "QA passed for this file" : q?.overridden ? "QA failed — exported under an override" : "QA result not recorded"}</p>
                  <ul className="space-y-1 text-muted-foreground">
                    <li><b className="tabular text-foreground">{q?.numbers_checked ?? 0}</b> figures checked against the register · <b className={cn("tabular", (q?.mismatches ?? 0) ? "text-rose-600" : "text-foreground")}>{q?.mismatches ?? 0}</b> mismatches</li>
                    <li><b className="tabular text-foreground">{q?.unsourced ?? 0}</b> claims without a source · <b className="tabular text-foreground">{q?.modelled_unlabelled ?? 0}</b> modelled figures to label</li>
                    <li><b className="tabular text-foreground">{q?.tone ?? 0}</b> tone flags · <b className="tabular text-foreground">{q?.charts_failed ?? 0}</b> charts left out</li>
                  </ul>
                  {flags > 0 && <Badge variant="warning" className="mt-2">{flags} soft flag{flags === 1 ? "" : "s"} — listed below</Badge>}
                </div>
              </>) : (
                <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">{blocked ? "Not exported: the QA gate found a figure that matches no registered cell. The sentences are listed below." : "Not built yet. The report stage builds it at the end of the audit run."}</p>)}
              <div className="mt-auto flex flex-wrap gap-2 pt-1">
                {f && <Button asChild variant="brand"><a href={`/api/exports/${f.id}`}><Download /> Download</a></Button>}
                <Button variant="outline" disabled={!canExport || !!busy} loading={busy === k} onClick={() => onRebuild([k])}><RefreshCw /> {f ? "Rebuild" : "Build"}</Button>
              </div>
            </CardContent>
          </Card>);
      })}
    </div>
  );
}

export default function PlanPage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const [busy, setBusy] = React.useState<string | null>(null);
  const state = useApi<Plan>(campaign ? withC("/api/plan") : null, { poll: busy ? undefined : 20000 });
  const rebuild = async (kinds: string[]) => {
    setBusy(kinds.length === 1 ? kinds[0] : "all");
    try {
      const r = await api.post<{ built: string[]; blocked: boolean; qa: { mismatches?: unknown[] } }>(withC("/api/exports"), { kinds });
      if (r.blocked) toast.error("Export blocked by the QA gate", { description: `${r.qa.mismatches?.length ?? 0} figure(s) in the narrative match no registered cell. They are listed under the QA result.` });
      else toast.success(`${r.built.length} file${r.built.length === 1 ? "" : "s"} rebuilt from the stored results`, { description: "The QA gate ran again before the files were written." });
      state.reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally { setBusy(null); }
  };
  if (!loading && !campaign) return (<><PageHeader title="Next campaign & reports" icon={Target} accent={A} /><NoCampaign what="the plan" /></>);
  return (
    <>
      <PageHeader title="Next campaign & reports" icon={Target} accent={A}
        description="What to carry forward, the KPI tree, the budget split from response curves, tests, audiences, creative direction and the weekly cadence — and the report, the deck and the workbook, each with its QA result."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      <Async state={state}>{(d) => {
        const { d: disp, fill } = makeDisp(d.plan?.displays, d.displays);
        const canExport = !d.building;
        return (
          <Tabs defaultValue="plan">
            <TabsList><TabsTrigger value="plan"><Target /> Next campaign</TabsTrigger><TabsTrigger value="files"><FileStack /> Report, deck and workbook {d.files.length > 0 && <Badge variant="muted">{d.files.length}</Badge>}</TabsTrigger></TabsList>
            <TabsContent value="plan" className="space-y-4">
              <StageNote s={d.stages.strategy} building={d.building} />
              {d.plan ? (<>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant={d.stages.strategy.mode === "llm" ? "info" : "outline"}>{d.stages.strategy.mode === "llm" ? `Reading written by ${d.stages.strategy.model ?? "a model"}; every figure is a cell` : "Written from the computed numbers, without a model"}</Badge>
                  {d.stages.strategy.finished_at && <span>planned {ago(d.stages.strategy.finished_at)}</span>}
                  <span>· The app only recommends: a person makes each change in the ad account.</span>
                </div>
                <PlanBody plan={d.plan} d={disp} fill={fill} />
              </>) : <EmptyState icon={Target} title="No plan yet" body="The next-campaign plan is written by stage S9 once the indices, the forensics, the audience and the competitor stages have finished." action={<Button asChild variant="brand"><Link href="/builder"><Workflow /> Run the audit</Link></Button>} />}
            </TabsContent>
            <TabsContent value="files" className="space-y-4">
              <StageNote s={d.stages.report} building={d.building} />
              <Files data={d} canExport={canExport} onRebuild={rebuild} busy={busy} />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-2xl text-xs text-muted-foreground">All three files are built from the same computed data and the same numbers register, so they cannot disagree. Rebuilding runs the QA gate again; it does not call a model.</p>
                <Button variant="secondary" disabled={!canExport || !!busy} loading={busy === "all"} onClick={() => rebuild([...KINDS])}><RefreshCw /> Rebuild all three</Button>
              </div>
              <Card><CardHeader><CardTitle>QA gate — what was checked, and what failed</CardTitle><CardDescription>Runs before anything is exported. A number that matches no registered cell blocks the export; everything else travels as a flag.</CardDescription></CardHeader>
                <CardContent><QaPanel qa={d.report?.qa} /></CardContent></Card>
              {d.report && (
                <div className="grid gap-4 xl:grid-cols-2">
                  <Card><CardHeader><CardTitle>What the report answers</CardTitle><CardDescription>The brief&apos;s questions, in order.</CardDescription></CardHeader>
                    <CardContent>{d.report.summary?.headline && <p className="mb-3 font-display text-base font-semibold leading-snug">{d.report.summary.headline}</p>}
                      <ol className="space-y-1.5 text-sm">{d.report.sections.map((s) => <li key={s.id} className="rounded-lg bg-muted/50 px-3 py-2">{s.title}</li>)}</ol></CardContent></Card>
                  <Card><CardHeader><CardTitle>Sources, overrides and stale rules</CardTitle><CardDescription>Printed at the end of the report.</CardDescription></CardHeader>
                    <CardContent className="space-y-3 text-sm">
                      <div className="flex flex-wrap gap-2">{d.report.overridden_gates.length ? d.report.overridden_gates.map((g, i) => <Badge key={i} variant="warning">{String(g.stage)} gate overridden by {String(g.by)}</Badge>) : <Badge variant="success">No gate overridden</Badge>}
                        {d.report.stale_rules.length ? <Badge variant="warning">{d.report.stale_rules.length} stale platform rule{d.report.stale_rules.length === 1 ? "" : "s"}</Badge> : <Badge variant="success">No stale rule</Badge>}</div>
                      {d.report.sources.length ? (<ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1 scrollbar-thin">{d.report.sources.slice(0, 60).map((s, i) => (
                        <li key={i} className="flex items-baseline justify-between gap-3 border-b pb-1.5 last:border-0"><span className="min-w-0 truncate">{s.url ? <a className="underline-offset-2 hover:underline" href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : s.title}</span><span className="shrink-0 text-xs tabular text-muted-foreground">{s.pulled ?? "date not recorded"}</span></li>))}</ul>)
                        : <p className="text-muted-foreground">No external source was used in this audit.</p>}
                    </CardContent></Card>
                </div>)}
            </TabsContent>
          </Tabs>);
      }}</Async>
    </>
  );
}
