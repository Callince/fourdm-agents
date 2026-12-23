"use client";
import * as React from "react";
import Link from "next/link";
import { Archive, Code2, Download, FileSpreadsheet, FileText, FileType, NotebookPen, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { scoreColor } from "@/lib/content";

type Out = { idx: number; label: string; title: string; words: number; stage: string; scores: { overall?: number; pass?: boolean } | null; gate: { score?: number | null } | null; meta: { platform?: string; scheduled_date?: string } };
type View = { campaign: { id: string; brand: string }; kind: { key: string; label: string; unit: string }; building: boolean; summary: { written: number; expected: number; scored: number; passed: number; words: number }; outputs: Out[] };

const ALL = [
  { format: "docx", icon: FileText, title: "Word document", what: "Every output in one .docx: a cover, then each output on its own page with its title, metadata table and formatted body." },
  { format: "xlsx", icon: FileSpreadsheet, title: "Excel workbook", what: "One row per output: title, words, platform, hook, body, hashtags, metadata and scores. Calendars get a dated sheet; metadata gets its own sheet with character counts." },
  { format: "md", icon: FileType, title: "Markdown", what: "All outputs in one .md file, ready to paste into a CMS or a repository." },
  { format: "html", icon: Code2, title: "HTML", what: "Clean, semantic HTML for each output (a .zip when there is more than one)." },
  { format: "txt", icon: FileText, title: "Plain text", what: "The text with all formatting removed, for pasting anywhere." },
  { format: "zip", icon: Archive, title: "Everything (.zip)", what: "The Word document, the workbook, every output as markdown and plain text, and the report." },
] as const;

function DownloadsInner() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const state = useApi<View>(campaign ? withC("/api/outputs") : null);
  const head = (extra?: React.ReactNode) => (
    <PageHeader icon={Download} accent="var(--m-plan)" title="Downloads" description="Take the finished content away: the whole set in one file, or any single output in the format you need." actions={extra} />
  );
  if (loading) return <>{head()}<LoadingBlock rows={4} /></>;
  if (!campaign) return <>{head()}<NoCampaign what="downloads" /></>;
  const url = (format: string, idx?: number) => withC(`/api/downloads?format=${format}${idx != null ? `&idx=${idx}` : ""}`);
  return (
    <>
      {head(<CampaignPicker campaigns={campaigns} campaign={campaign} />)}
      <Async state={state} loading={<LoadingBlock rows={5} />}>{(v) => !v.outputs.length ? (
        <EmptyState icon={Download} title="There is nothing to download yet" body="Run the content builder first. Each output is available here as soon as it is written."
          action={<Button asChild variant="brand"><Link href={withC("/builder")}><Workflow /> Open the content builder</Link></Button>} />
      ) : (
        <div className="space-y-6">
          {(v.building || v.summary.scored < v.summary.written) && (
            <p className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">{v.building ? "The builder is still running, so a download now holds the text as it stands at this moment." : `${v.summary.written - v.summary.scored} output(s) have not been through the final gate yet. A download holds the newest text of each output, whatever its stage.`}</p>
          )}
          <section>
            <h2 className="mb-3 font-display text-lg font-bold">The whole set <span className="text-sm font-normal text-muted-foreground">· {v.summary.written} {v.kind.unit}{v.summary.written === 1 ? "" : "s"}, {v.summary.words.toLocaleString()} words, {v.summary.passed} passed the final gate</span></h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {ALL.map((f) => (
                <Card key={f.format} className="glow-card"><CardHeader className="flex-row items-center gap-3 pb-2"><span className="grid size-10 place-items-center rounded-xl bg-secondary text-secondary-foreground"><f.icon className="size-5" /></span><CardTitle className="text-base">{f.title}</CardTitle></CardHeader>
                  <CardContent><p className="min-h-[60px] text-sm text-muted-foreground">{f.what}</p><Button asChild variant={f.format === "docx" || f.format === "zip" ? "brand" : "outline"} className="mt-3 w-full"><a href={url(f.format)}><Download /> Download</a></Button></CardContent></Card>
              ))}
              <Card className="glow-card"><CardHeader className="flex-row items-center gap-3 pb-2"><span className="grid size-10 place-items-center rounded-xl bg-secondary text-secondary-foreground"><NotebookPen className="size-5" /></span><CardTitle className="text-base">The report (Word)</CardTitle></CardHeader>
                <CardContent><p className="min-h-[60px] text-sm text-muted-foreground">The brief, what each agent found, the keyword and SEO plans, the gate results and the scores, as one document.</p><Button asChild variant="outline" className="mt-3 w-full"><a href={url("report")}><Download /> Download</a></Button></CardContent></Card>
            </div>
          </section>
          <section>
            <h2 className="mb-3 font-display text-lg font-bold">Output by output</h2>
            <div className="overflow-x-auto rounded-2xl border bg-card">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-3 py-2.5">#</th><th className="px-3 py-2.5">Output</th><th className="px-3 py-2.5">Words</th><th className="px-3 py-2.5">Score</th><th className="px-3 py-2.5">Gate</th><th className="px-3 py-2.5 text-right">Download as</th></tr></thead>
                <tbody>{v.outputs.map((o) => (
                  <tr key={o.idx} className="border-b last:border-0 hover:bg-muted/40">
                    <td className="px-3 py-2.5 font-semibold">{o.idx}</td>
                    <td className="px-3 py-2.5"><span className="block max-w-[420px] truncate font-semibold">{o.title || o.label}</span><span className="text-xs text-muted-foreground">{o.label}{o.meta?.scheduled_date ? ` · ${o.meta.scheduled_date}` : ""}</span></td>
                    <td className="px-3 py-2.5">{o.words.toLocaleString()}</td>
                    <td className="px-3 py-2.5 font-display font-bold" style={{ color: scoreColor(o.scores?.overall) }}>{o.scores?.overall != null ? Math.round(o.scores.overall) : "—"}</td>
                    <td className="px-3 py-2.5">{o.scores ? (o.scores.pass ? <Badge variant="success">Passed</Badge> : <Badge variant="warning">Held</Badge>) : <Badge variant="muted">Not scored</Badge>}</td>
                    <td className="px-3 py-2.5"><div className="flex justify-end gap-1.5">{(["docx", "md", "html", "txt"] as const).map((f) => <Button key={f} asChild size="sm" variant="outline"><a href={url(f, o.idx)} aria-label={`Download output ${o.idx} as ${f}`}>.{f}</a></Button>)}</div></td>
                  </tr>))}</tbody>
              </table>
            </div>
          </section>
        </div>
      )}</Async>
    </>
  );
}

export default function DownloadsPage() {
  return <React.Suspense fallback={<LoadingBlock rows={4} />}><DownloadsInner /></React.Suspense>;
}
