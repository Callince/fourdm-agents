"use client";
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Download, NotebookPen, ShieldAlert, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { BarList } from "@/components/ui/charts";
import { Markdown } from "@/components/markdown";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { scoreColor } from "@/lib/content";
import { cn } from "@/lib/utils";

type Agent = { key: string; label: string; group: string; in_scope: boolean; status: string; mode: string | null; model: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; error: string | null };
type Out = { idx: number; label: string; title: string; words: number; overall: number | null; pass: boolean | null; parts: Record<string, number | null> | null; human_before: number | null; human_after: number | null; rounds: number; grammar_fixed: number | null; grammar_left: number | null };
type View = {
  campaign: { id: string; brand: string; category: string; kind_label: string; unit: string; outputs_count: number; objective: string };
  sections: { heading: string; markdown: string }[]; agents: Agent[];
  totals: { cost_usd: number | null; tokens_in: number; tokens_out: number; ms: number };
  scores: { threshold: number; parts: { key: string; label: string; weight: number; average: number | null }[] }; outputs: Out[];
};
const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : String(Math.round(v)));
const dur = (ms: number | null) => (ms == null ? "—" : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const STATUS: Record<string, { label: string; variant: "success" | "danger" | "muted" | "warning" | "info" }> = { done: { label: "Done", variant: "success" }, error: { label: "Failed", variant: "danger" }, skipped: { label: "Not needed", variant: "muted" }, stopped: { label: "Stopped", variant: "warning" }, running: { label: "Running", variant: "info" }, queued: { label: "Queued", variant: "info" }, idle: { label: "Not run", variant: "muted" } };

function ReportsInner() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const state = useApi<View>(campaign ? withC("/api/reports") : null);
  const [open, setOpen] = React.useState(0);
  const head = (extra?: React.ReactNode) => (
    <PageHeader icon={NotebookPen} accent="var(--m-aiq)" title="Reports" description="What the agents found, what was written, how it scored and what the run used. Read it here or take it away as a Word document." actions={extra} />
  );
  if (loading) return <>{head()}<LoadingBlock rows={4} /></>;
  if (!campaign) return <>{head()}<NoCampaign what="reports" /></>;
  return (
    <>
      {head(<><CampaignPicker campaigns={campaigns} campaign={campaign} /><Button asChild variant="brand"><a href={withC("/api/downloads?format=report")}><Download /> Report (.docx)</a></Button></>)}
      <Async state={state} loading={<LoadingBlock rows={5} />}>{(v) => v.sections.length < 2 ? (
        <EmptyState icon={NotebookPen} title="There is nothing to report yet" body="The report is built from what the agents find and write. Run the content builder first."
          action={<Button asChild variant="brand"><Link href={withC("/builder")}><Workflow /> Open the content builder</Link></Button>} />
      ) : (() => {
        const scored = v.outputs.filter((o) => o.overall != null);
        const passed = scored.filter((o) => o.pass).length;
        const avg = scored.length ? scored.reduce((s, o) => s + (o.overall ?? 0), 0) / scored.length : null;
        const before = v.outputs.map((o) => o.human_before).filter((x): x is number => x != null), after = v.outputs.map((o) => o.human_after).filter((x): x is number => x != null);
        const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
        const cur = v.sections[Math.min(open, v.sections.length - 1)];
        return (
          <div className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ["Outputs", `${v.outputs.length} of ${v.campaign.outputs_count}`, `${v.campaign.kind_label} · ${v.outputs.reduce((s, o) => s + o.words, 0).toLocaleString()} words`, undefined],
                ["Average content score", n0(avg), `${passed} of ${scored.length} passed the final gate`, scoreColor(avg)],
                ["Human score", `${n0(mean(before))} → ${n0(mean(after))}`, `first draft → after the AI check gate (pass mark ${v.scores.threshold})`, scoreColor(mean(after))],
                ["Model cost of the run", v.totals.cost_usd != null ? `$${v.totals.cost_usd.toFixed(2)}` : "—", `${(v.totals.tokens_in + v.totals.tokens_out).toLocaleString()} tokens · ${dur(v.totals.ms)} of agent time`, undefined],
              ].map(([l, val, sub, color]) => (
                <Card key={l as string} className="glow-card"><CardContent className="p-4"><p className="text-xs font-semibold text-muted-foreground">{l}</p><p className="mt-1 font-display text-2xl font-bold" style={{ color: color as string | undefined }}>{val}</p><p className="mt-0.5 text-xs text-muted-foreground">{sub}</p></CardContent></Card>
              ))}
            </div>
            <div className="grid gap-5 xl:grid-cols-2 [&>*]:min-w-0">
              <Card><CardHeader><CardTitle className="text-base">Score by part, averaged over the outputs</CardTitle></CardHeader><CardContent>
                {v.scores.parts.some((p) => p.average != null) ? <BarList max={100} items={v.scores.parts.filter((p) => p.average != null).map((p) => ({ label: p.label, value: Math.round(p.average!), sub: `${Math.round(p.weight * 100)}% of the score` }))} /> : <p className="text-sm text-muted-foreground">The final gate has not scored the outputs yet.</p>}
              </CardContent></Card>
              <Card><CardHeader><CardTitle className="text-base">The agents</CardTitle></CardHeader><CardContent className="overflow-x-auto">
                <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-2">Agent</th><th className="px-2 py-2">Status</th><th className="px-2 py-2">Model</th><th className="px-2 py-2 text-right">Cost</th><th className="py-2 pl-2 text-right">Time</th></tr></thead>
                  <tbody>{v.agents.map((a) => { const s = !a.in_scope ? STATUS.skipped : STATUS[a.status] ?? STATUS.idle; return (
                    <tr key={a.key} className="border-b last:border-0"><td className="py-2 pr-2 font-semibold">{a.label}</td><td className="px-2 py-2"><Badge variant={s.variant}>{s.label}</Badge></td><td className="max-w-[180px] truncate px-2 py-2 text-muted-foreground">{a.status === "done" ? a.model ?? (a.mode === "rules" ? "code only" : "—") : "—"}</td><td className="px-2 py-2 text-right">{a.cost_usd != null ? `$${a.cost_usd.toFixed(3)}` : "—"}</td><td className="py-2 pl-2 text-right">{dur(a.ms)}</td></tr>); })}</tbody></table>
              </CardContent></Card>
            </div>
            {v.outputs.length > 0 && (
              <Card><CardHeader><CardTitle className="text-base">Output by output</CardTitle></CardHeader><CardContent className="overflow-x-auto">
                <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-2">#</th><th className="px-2 py-2">Output</th><th className="px-2 py-2">Words</th><th className="px-2 py-2">Overall</th>{v.scores.parts.map((p) => <th key={p.key} className="px-2 py-2">{p.label.replace(" score", "").replace(" & spelling", "")}</th>)}<th className="px-2 py-2">Gate rounds</th><th className="py-2 pl-2">Final gate</th></tr></thead>
                  <tbody>{v.outputs.map((o) => (
                    <tr key={o.idx} className="border-b last:border-0"><td className="py-2 pr-2 font-semibold">{o.idx}</td><td className="px-2 py-2"><span className="block max-w-[260px] truncate font-semibold">{o.title || o.label}</span><span className="text-xs text-muted-foreground">{o.label}</span></td><td className="px-2 py-2">{o.words.toLocaleString()}</td>
                      <td className="px-2 py-2 font-display font-bold" style={{ color: scoreColor(o.overall) }}>{n0(o.overall)}</td>
                      {v.scores.parts.map((p) => { const val = o.parts?.[p.key]; return <td key={p.key} className="px-2 py-2" style={{ color: val == null ? undefined : scoreColor(val) }}>{o.parts ? (val == null ? "n/a" : n0(val)) : "—"}</td>; })}
                      <td className="px-2 py-2">{o.rounds || "—"}</td><td className="py-2 pl-2">{o.pass == null ? <Badge variant="muted">Not scored</Badge> : o.pass ? <Badge variant="success"><CheckCircle2 /> Passed</Badge> : <Badge variant="warning"><ShieldAlert /> Held</Badge>}</td></tr>))}</tbody></table>
              </CardContent></Card>
            )}
            <div className="grid gap-5 xl:grid-cols-[230px_minmax(0,1fr)]">
              <nav className="grid min-w-0 grid-cols-1 content-start gap-1" aria-label="Report sections">
                {v.sections.map((s, i) => <button key={s.heading} onClick={() => setOpen(i)} className={cn("rounded-xl px-3 py-2 text-left text-sm font-semibold transition hover:bg-muted/60", i === open ? "bg-muted text-foreground" : "text-muted-foreground")}>{s.heading}</button>)}
              </nav>
              <Card className="min-w-0"><CardHeader><CardTitle>{cur.heading}</CardTitle></CardHeader><CardContent><Markdown>{cur.markdown}</Markdown></CardContent></Card>
            </div>
          </div>
        );
      })()}</Async>
    </>
  );
}

export default function ReportsPage() {
  return <React.Suspense fallback={<LoadingBlock rows={4} />}><ReportsInner /></React.Suspense>;
}
