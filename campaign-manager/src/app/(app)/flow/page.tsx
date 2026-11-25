"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Activity, ArrowRight, FileSpreadsheet, FileText, CheckCircle2, ChevronDown, ClipboardCheck, Hammer, Loader2, Play, RefreshCw, Route, ShieldAlert, Smartphone, TriangleAlert, Waypoints } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";

type Kind = "design" | "audit" | "live";
type Step = { action: string; page: string; must_have: string[]; success_signal: string };
type Seg = { id: string; name: string; stage: string; retargeting: boolean; lines: string[]; mediums: string[]; audience: string; mindset: string; entry_url: string | null; entry_page: string; entry_reason: string; new_page_needed: boolean; steps: Step[]; conversion_action: string; fallback: string; friction_to_remove: string[]; measurement: string[] };
type Finding = { source: "code" | "model"; segments: string[]; page: string; kind: "missing" | "correct"; severity: "blocker" | "high" | "medium" | "low"; issue: string; evidence: string; fix: string };
type Walk = { entry: string; segments: string[]; reached_form: boolean; steps_to_form: number | null; notes: string[]; steps: { url: string; title: string; h1: string[]; cta_above_fold: string[]; next_click: { text: string } | null; lead_form: { fields: { name: string }[]; submit: string } | null; timing: { load_ms: number }; tracking_tags: string[]; screens_long: number }[] };
type LiveSeg = { id: string; name: string; status: "on_flow" | "deviating" | "no_traffic"; reading: string; matched_by: string | null; sessions: number; engagement_rate: number | null; lead_rate: number | null; on_flow_share?: number | null; designed_entry: string[]; deviations?: string[]; entry_pages?: { path: string; share: number; designed: boolean; sessions: number; engagement_rate: number | null; lead_rate: number | null }[] };
type Build = { segment: string; page: string; build: string; why: string; effort: string; expected_effect?: string; priority?: string };
type Doc<T> = { status: string; running: boolean; output: T | null; mode: string | null; error: string | null; log: { msg: string }[]; cost_usd: number | null; ms: number | null; finished_at: string | null } | null;
type Data = {
  campaign: { id: string; brand: string; brand_url: string; landing_url: string | null; start_date: string | null; end_date: string | null; is_demo: boolean };
  has_plan: boolean; ga4_rows: number; started: boolean; design_stale: boolean; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; routes: { design: string; audit: string; ideas: string; live: string };
  design: Doc<{ segments: Seg[]; site_wide: string[]; new_pages_needed: string[]; site_pages: number; gaps: string[]; utm_plan: { segment: string; line: string; utm_source: string; utm_medium: string; utm_campaign: string }[] }>;
  audit: Doc<{ readiness: { score: number; blockers: number; high: number; medium: number; low: number; verdict: string }; findings: Finding[]; journeys: Walk[]; summary: string; segment_readiness: { segment: string; ready: string; why: string }[]; browser: { ok: boolean; error: string | null }; device: string; read_at: string; gaps: string[]; site: { pages: number } }>;
  live: Doc<{ has_data: boolean; note?: string; started?: boolean; advice_as_of?: string | null; window?: { from: string; to: string; days: number; basis: string }; headline?: string; segments?: LiveSeg[]; readings?: { name: string; following: string; reading: string; likely_reason: string }[]; quick_builds?: Build[]; watch_next?: string[]; indistinguishable?: string[][]; limits?: string }>;
};

const SEV: Record<Finding["severity"], { label: string; tone: string }> = {
  blocker: { label: "Blocker", tone: "border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300" }, high: { label: "High", tone: "border-orange-500/50 bg-orange-500/10 text-orange-700 dark:text-orange-300" },
  medium: { label: "Medium", tone: "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300" }, low: { label: "Low", tone: "border-border bg-muted text-muted-foreground" },
};
const STAGE: Record<string, string> = { Awareness: "var(--c6)", Consideration: "var(--c2)", Conversion: "var(--c5)", Retention: "var(--c4)" };
const pc = (n: number | null | undefined, d = 0) => (n == null ? "—" : `${(n * 100).toFixed(n < 0.1 && d === 0 ? 2 : d)}%`);
const short = (u: string) => { try { const x = new URL(u); return x.pathname === "/" ? x.hostname : x.pathname; } catch { return u; } };

/** Run / re-run bar shared by the three stages: what it does, the button, the live work log, the last error. */
function StageBar({ kind, doc, title, what, can, why, onRun, model }: { kind: Kind; doc: Doc<unknown>; title: string; what: string; can: boolean; why?: string; onRun: (k: Kind) => void; model: string }) {
  const running = !!doc?.running;
  return (
    <div className="rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-72"><p className="font-display font-semibold">{title}</p><p className="text-sm text-muted-foreground">{what}</p></div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {doc?.finished_at && !running && <span>{doc.mode === "llm" ? "Model-written" : "From rules, no model"} · {ago(doc.finished_at)}{doc.cost_usd ? ` · $${doc.cost_usd.toFixed(3)}` : ""}</span>}
          <Button variant={doc?.output ? "outline" : "brand"} disabled={!can || running} onClick={() => onRun(kind)} title={why}>{running ? <Loader2 className="animate-spin" /> : doc?.output ? <RefreshCw /> : <Play />} {running ? "Working…" : doc?.output ? "Run again" : "Run"}</Button>
        </div>
      </div>
      {!can && why && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{why}</p>}
      {running && <ul className="mt-3 space-y-0.5 rounded-xl bg-muted/60 p-3 font-mono text-[11px] text-muted-foreground">{(doc?.log ?? []).slice(-8).map((l, k) => <li key={k}>{l.msg}</li>)}{!doc?.log?.length && <li>Starting…</li>}</ul>}
      {!running && doc?.error && <p className="mt-2 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> Last run did not finish: {doc.error}{doc.output ? " The last good result is shown below." : ""}</p>}
      {!running && can && <p className="mt-2 text-[11px] text-muted-foreground">{model}</p>}
    </div>
  );
}

function SegmentCard({ s }: { s: Seg }) {
  const [open, setOpen] = React.useState(false);
  const c = STAGE[s.stage] ?? "var(--c1)";
  return (
    <div className="overflow-hidden rounded-2xl border bg-card" style={{ borderLeft: `5px solid ${c}` }}>
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1 basis-64"><p className="font-display font-bold">{s.name}</p><p className="text-xs text-muted-foreground">{s.mediums.join(" · ")} — {s.lines.length} plan line{s.lines.length === 1 ? "" : "s"}</p></div>
          <Badge variant="outline" style={{ color: c, borderColor: c }}>{s.stage}</Badge>{s.retargeting && <Badge variant="info">Retargeting</Badge>}
        </div>
        <div className="grid gap-3 text-sm md:grid-cols-2">
          <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Who</p><p>{s.audience || "—"}</p></div>
          <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Arriving mindset</p><p>{s.mindset}</p></div>
        </div>
        <div className="flex flex-wrap items-stretch gap-2">
          <div className={cn("flex min-w-[150px] flex-1 flex-col rounded-xl border p-3", s.new_page_needed ? "border-rose-500/40 bg-rose-500/10" : "bg-muted/40")}>
            <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Enters on</p>
            <p className="break-words text-sm font-semibold">{s.entry_url ? short(s.entry_url) : s.entry_page}</p>
            {s.new_page_needed && <p className="mt-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300">New page needed</p>}
          </div>
          {s.steps.map((st, k) => (
            <React.Fragment key={k}>
              <ArrowRight className="size-4 shrink-0 self-center text-muted-foreground" />
              <div className="flex min-w-[170px] flex-1 flex-col rounded-xl border bg-card p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider" style={{ color: c }}>Step {k + 1} · {st.page}</p>
                <p className="text-sm font-semibold">{st.action}</p>
                {open && <><ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">{st.must_have.map((m) => <li key={m}>{m}</li>)}</ul><p className="mt-1.5 text-[11px] text-muted-foreground">Signal: <b className="text-foreground">{st.success_signal}</b></p></>}
              </div>
            </React.Fragment>
          ))}
          <ArrowRight className="size-4 shrink-0 self-center text-muted-foreground" />
          <div className="flex min-w-[140px] flex-1 flex-col rounded-xl p-3 text-white" style={{ background: c }}><p className="text-[10px] font-bold uppercase tracking-wider text-white/80">Conversion</p><p className="text-sm font-semibold">{s.conversion_action}</p></div>
        </div>
        <button onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" aria-expanded={open}>{open ? "Hide" : "Show"} what each step needs <ChevronDown className={cn("size-3.5 transition", open && "rotate-180")} /></button>
        {open && (
          <div className="grid gap-3 border-t pt-3 text-sm md:grid-cols-2">
            {s.entry_reason && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Why this entry page</p><p>{s.entry_reason}</p></div>}
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">If they do not convert</p><p>{s.fallback}</p></div>
            {s.friction_to_remove.length > 0 && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Friction to remove</p><ul className="list-disc pl-4">{s.friction_to_remove.map((x) => <li key={x}>{x}</li>)}</ul></div>}
            {s.measurement.length > 0 && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">What must be measured</p><ul className="list-disc pl-4">{s.measurement.map((x) => <li key={x}>{x}</li>)}</ul></div>}
          </div>
        )}
      </div>
    </div>
  );
}

export default function FlowPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Data>(campaignId ? `/api/flow?c=${campaignId}` : null, { poll: poll || undefined });
  const [tab, setTab] = React.useState<Kind>("design");
  const d = state.data;
  const anyRunning = !!(d?.design?.running || d?.audit?.running || d?.live?.running);
  React.useEffect(() => setPoll(anyRunning ? 2500 : 0), [anyRunning]);
  async function run(kind: Kind) {
    try {
      await api.post("/api/flow", { campaignId, kind });
      setPoll(2500);
      state.reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    }
  }
  const [downloading, setDownloading] = React.useState<"xlsx" | "pdf" | null>(null);
  // The first download after the design or audit changes writes the report's summary and action plan (a model call), so it can take a minute.
  async function download(format: "xlsx" | "pdf") {
    setDownloading(format);
    const t = toast.loading(format === "pdf" ? "Writing the report…" : "Building the workbook…", { description: "The first download after a change writes the summary and action plan; later ones are instant." });
    try {
      const r = await fetch(`/api/flow/export?c=${campaignId}&format=${format}`);
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `Download failed (${r.status})`);
      const name = decodeURIComponent((r.headers.get("content-disposition") ?? "").match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? `audience-flow.${format}`);
      const url = URL.createObjectURL(await r.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`${name} downloaded`, { id: t });
    } catch (e) {
      toast.error((e as Error).message, { id: t });
    } finally {
      setDownloading(null);
    }
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Route} accent="var(--m-flow)" title="Audience flow" /><NoCampaign what="the audience flow" /></>;
  const hasModel = d ? !d.llm.off && (d.llm.anthropic || d.llm.openrouter) : true;
  const noModel = "No model key: produced from the rules and measured facts only.";
  const dz = d?.design?.output, au = d?.audit?.output, lv = d?.live?.output;
  return (
    <div>
      <PageHeader icon={Route} accent="var(--m-flow)" title="Audience flow" description="What each audience segment in the plan has to be able to do on the website — designed first, checked against the real site before the campaign starts, then compared with what visitors actually do once it is running."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          <Button variant="outline" disabled={!state.data?.design?.output || !!downloading} onClick={() => download("xlsx")} title="Desired flow and website audit as a workbook: architecture lanes, every step, every finding, action plan">{downloading === "xlsx" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />} .xlsx</Button>
          <Button variant="brand" disabled={!state.data?.design?.output || !!downloading} onClick={() => download("pdf")} title="Desired flow and website audit as a report: architecture map, a flow page per segment, action plan">{downloading === "pdf" ? <Loader2 className="animate-spin" /> : <FileText />} Report .pdf</Button>
        </>} />
      {!d ? <LoadingBlock rows={5} /> : !d.has_plan ? (
        <EmptyState icon={Waypoints} title="The flow is designed from the media plan" body="Build the plan first — each audience segment in it gets its own website journey." action={<Button asChild variant="brand"><Link href={`/builder?c=${campaign.id}`}>Open the campaign builder</Link></Button>} />
      ) : (
        <Tabs value={tab} onValueChange={(v) => setTab(v as Kind)}>
          <TabsList>
            <TabsTrigger value="design"><Waypoints className="mr-1.5 size-4" />1 · Desired flow{dz ? ` (${dz.segments.length})` : ""}</TabsTrigger>
            <TabsTrigger value="audit"><ClipboardCheck className="mr-1.5 size-4" />2 · Website audit{au ? ` (${au.readiness.score}/100)` : ""}</TabsTrigger>
            <TabsTrigger value="live"><Activity className="mr-1.5 size-4" />3 · Live intelligence</TabsTrigger>
          </TabsList>

          <TabsContent value="design" className="space-y-4">
            <StageBar kind="design" doc={d.design} onRun={run} can title="Design the journey for each audience segment" what="Segments are taken from the plan's lines. For each: who arrives, the page they should land on, the steps they must be able to take, and the conversion."
              model={hasModel ? `Designed by ${d.routes.design} on the plan and a Scrapy map of the site. A paid model call.` : noModel} />
            {d.design_stale && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">The media plan has changed since this flow was designed. Run the design again so the segments match the plan.</p>}
            {dz && <>
              {dz.new_pages_needed.length > 0 && <Card><CardHeader><CardTitle>Pages that have to be built</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-1 pl-5 text-sm">{dz.new_pages_needed.map((x) => <li key={x}>{x}</li>)}</ul></CardContent></Card>}
              {dz.segments.map((s) => <SegmentCard key={s.id} s={s} />)}
              {dz.site_wide.length > 0 && <Card><CardHeader><CardTitle>Site-wide requirements</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-1 pl-5 text-sm">{dz.site_wide.map((x) => <li key={x}>{x}</li>)}</ul></CardContent></Card>}
              <Card><CardHeader><CardTitle>Campaign tagging</CardTitle><CardDescription>Use these on every ad's destination URL. Without distinct utm_campaign names, analytics cannot tell one segment's visitors from another's, and the live comparison falls back to channel.</CardDescription></CardHeader>
                <CardContent><div className="overflow-x-auto rounded-xl border"><table className="w-full text-sm"><thead><tr className="border-b bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Plan line</th><th className="px-3 py-2">utm_source</th><th className="px-3 py-2">utm_medium</th><th className="px-3 py-2">utm_campaign</th></tr></thead>
                  <tbody>{dz.utm_plan.map((u) => <tr key={u.line} className="border-b last:border-0"><td className="px-3 py-2">{u.line}</td><td className="px-3 py-2 font-mono text-xs">{u.utm_source}</td><td className="px-3 py-2 font-mono text-xs">{u.utm_medium}</td><td className="px-3 py-2 font-mono text-xs">{u.utm_campaign}</td></tr>)}</tbody></table></div></CardContent></Card>
            </>}
          </TabsContent>

          <TabsContent value="audit" className="space-y-4">
            <StageBar kind="audit" doc={d.audit} onRun={run} can={!!dz} why={dz ? undefined : "Design the flow first — the audit checks the site against it."} title="Audit the website against the designed flow" what="Scrapy maps the site; Selenium opens each entry page on a phone-sized screen, reads the first screen, follows the main call to action and stops at the lead form. Forms are never submitted."
              model={hasModel ? `Measured checks in code; page content read against each segment's needs by ${d.routes.audit.split("/").pop()}. A paid model call.` : noModel} />
            {au && <>
              <Card className="glow-card" style={{ "--glow": au.readiness.blockers ? "var(--c7)" : au.readiness.high ? "var(--c4)" : "var(--c5)" } as React.CSSProperties}><CardContent className="flex flex-wrap items-center gap-5 p-5">
                <div className="grid size-24 shrink-0 place-items-center rounded-full border-[6px] font-display text-3xl font-bold tabular" style={{ borderColor: au.readiness.blockers ? "var(--c7)" : au.readiness.high ? "var(--c4)" : "var(--c5)" }}>{au.readiness.score}</div>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex items-center gap-2 font-display text-lg font-bold">{au.readiness.blockers ? <ShieldAlert className="size-5 text-rose-600" /> : <CheckCircle2 className="size-5 text-emerald-600" />}{au.readiness.verdict}</p>
                  <p className="mt-1 flex flex-wrap gap-2 text-xs">{(["blocker", "high", "medium", "low"] as const).map((k) => <span key={k} className={cn("rounded-full border px-2 py-0.5 font-bold", SEV[k].tone)}>{au.readiness[k === "blocker" ? "blockers" : k]} {SEV[k].label.toLowerCase()}</span>)}</p>
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Smartphone className="size-3.5" /> {au.journeys.length} journey{au.journeys.length === 1 ? "" : "s"} walked on a {au.device} · {au.site.pages} pages mapped · read {au.read_at}</p>
                  {!au.browser.ok && <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">The browser walk did not run: {au.browser.error}</p>}
                </div>
              </CardContent></Card>
              {au.summary && <p className="rounded-2xl border bg-card p-4 text-sm leading-relaxed">{au.summary}</p>}
              <Card><CardHeader><CardTitle>Missing, and to be corrected, before the campaign starts</CardTitle><CardDescription>Most serious first. “Measured” findings are facts the browser recorded; “model reading” findings are a judgement of the page content against what the segment needs.</CardDescription></CardHeader>
                <CardContent className="space-y-2">
                  {au.findings.length === 0 && <p className="text-sm text-muted-foreground">Nothing found. The journeys meet every requirement that was checked.</p>}
                  {au.findings.map((f, k) => (
                    <div key={k} className={cn("rounded-xl border p-3", SEV[f.severity].tone.split(" ").slice(0, 2).join(" "))}>
                      <div className="flex flex-wrap items-start gap-2">
                        <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold", SEV[f.severity].tone)}>{SEV[f.severity].label}</span>
                        <Badge variant={f.kind === "missing" ? "danger" : "warning"}>{f.kind === "missing" ? "Missing" : "To correct"}</Badge>
                        <p className="min-w-0 flex-1 basis-64 text-sm font-semibold text-foreground">{f.issue}</p>
                        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{f.source === "code" ? "measured" : "model reading"}</span>
                      </div>
                      <p className="mt-1 break-words text-xs text-muted-foreground">{short(f.page)} · {f.evidence}</p>
                      <p className="mt-1.5 text-sm text-foreground"><b>Fix:</b> {f.fix}</p>
                      <p className="mt-1 text-[11px] text-muted-foreground">Affects: {f.segments.join(" · ")}</p>
                    </div>
                  ))}
                </CardContent></Card>
              <Card><CardHeader><CardTitle>Journeys as walked</CardTitle><CardDescription>Exactly what a phone visitor meets from each entry page.</CardDescription></CardHeader>
                <CardContent className="space-y-4">{au.journeys.map((j) => (
                  <div key={j.entry}>
                    <p className="text-sm font-semibold">{short(j.entry)} <span className="font-normal text-muted-foreground">— {j.segments.join(" · ")}</span></p>
                    <div className="mt-1.5 flex flex-wrap items-stretch gap-2">{j.steps.map((s, k) => (
                      <React.Fragment key={k}>
                        {k > 0 && <ArrowRight className="size-4 shrink-0 self-center text-muted-foreground" />}
                        <div className="min-w-[200px] flex-1 rounded-xl border bg-muted/30 p-3 text-xs">
                          <p className="break-words font-semibold text-foreground">{short(s.url)}</p>
                          <p className="text-muted-foreground">{s.h1[0] ?? s.title}</p>
                          <p className="mt-1 tabular text-muted-foreground">{(s.timing.load_ms / 1000).toFixed(1)} s load · {s.screens_long} screens long · tags: {s.tracking_tags.join(", ") || "none"}</p>
                          <p className="text-muted-foreground">First screen buttons: {s.cta_above_fold.join(", ") || "none"}</p>
                          {s.lead_form ? <p className="mt-1 font-semibold text-emerald-700 dark:text-emerald-300">Lead form: {s.lead_form.fields.length} fields → “{s.lead_form.submit}”</p> : s.next_click ? <p className="mt-1 text-foreground">Taps “{s.next_click.text}”</p> : null}
                        </div>
                      </React.Fragment>
                    ))}</div>
                    <p className="mt-1 text-xs">{j.reached_form ? <span className="text-emerald-700 dark:text-emerald-300">Lead form reached at step {j.steps_to_form}.</span> : <span className="text-rose-700 dark:text-rose-300">No lead form reached. {j.notes.join(" ")}</span>}</p>
                  </div>
                ))}</CardContent></Card>
            </>}
          </TabsContent>

          <TabsContent value="live" className="space-y-4">
            <StageBar kind="live" doc={d.live} onRun={run} can={!!dz} why={dz ? undefined : "Design the flow first — live intelligence compares real sessions with it."} title="Compare what visitors do with the designed flow" what={`GA4 sessions for each segment against its designed entry page: does the majority follow it, where does it deviate, and what to build now. ${d.started ? "Refreshed every two hours while the campaign runs." : `The campaign starts ${d.campaign.start_date ?? "on a date not set"}; until then this reads the last 14 days.`}`}
              model={hasModel ? `Rates computed in pandas; ideas drafted by ${d.routes.ideas.split("/").pop()}, decided by ${d.routes.live}. Two paid model calls when you press Run; the two-hourly refresh updates the numbers without a model.` : noModel} />
            {lv && !lv.has_data && <p className="rounded-2xl border bg-card p-4 text-sm">{lv.note}</p>}
            {lv?.has_data && <>
              <Card className="glow-card" style={{ "--glow": "var(--m-flow)" } as React.CSSProperties}><CardContent className="p-5">
                <p className="font-display text-lg font-bold">{lv.headline}</p>
                <p className="mt-1 text-xs text-muted-foreground">{lv.window!.from} → {lv.window!.to} · {lv.window!.basis}{lv.advice_as_of ? ` · readings and builds written ${ago(lv.advice_as_of)}` : ""}</p>
              </CardContent></Card>
              <Card><CardHeader><CardTitle>Designed flow against what is happening</CardTitle><CardDescription>The bar is the share of each segment's sessions that enter on its designed page; the line marks the majority.</CardDescription></CardHeader>
                <CardContent className="space-y-4">{lv.segments!.map((s) => {
                  const rd = lv.readings?.find((r) => r.name === s.name);
                  return (
                    <div key={s.id} className="rounded-xl border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 basis-56 font-semibold">{s.name}</p>
                        <Badge variant={s.status === "on_flow" ? "success" : s.status === "deviating" ? "warning" : "muted"}>{s.status === "on_flow" ? "Following the flow" : s.status === "deviating" ? "Deviating" : "No traffic yet"}</Badge>
                        <span className="text-xs tabular text-muted-foreground">{Math.round(s.sessions).toLocaleString("en-IN")} sessions · engagement {pc(s.engagement_rate)} · lead rate {pc(s.lead_rate)}{s.matched_by ? ` · matched by ${s.matched_by}` : ""}</span>
                      </div>
                      {s.status !== "no_traffic" && <>
                        <div className="relative mt-2 h-3 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${(s.on_flow_share ?? 0) * 100}%`, background: (s.on_flow_share ?? 0) >= 0.5 ? "var(--c5)" : "var(--c4)" }} /><div className="absolute inset-y-0 left-1/2 w-0.5 bg-foreground" title="Majority" /></div>
                        <p className="mt-1 text-xs text-muted-foreground"><b className="text-foreground">{pc(s.on_flow_share)}</b> enter on the designed page ({s.designed_entry.join(", ")}). {s.reading}</p>
                        {s.entry_pages && <p className="mt-1 flex flex-wrap gap-1.5 text-[11px]">{s.entry_pages.slice(0, 5).map((p) => <span key={p.path} className={cn("rounded-full border px-2 py-0.5 tabular", p.designed ? "border-emerald-500/40 bg-emerald-500/10" : "bg-muted")}>{p.path} {pc(p.share)} · leads {pc(p.lead_rate)}</span>)}</p>}
                        {(s.deviations ?? []).length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">{s.deviations!.map((t) => <li key={t}>{t}</li>)}</ul>}
                        {rd && (rd.reading || rd.likely_reason) && <p className="mt-2 rounded-lg bg-muted/50 p-2 text-sm">{rd.reading}{rd.likely_reason ? <> <b>Likely reason (a reading, not a fact):</b> {rd.likely_reason}</> : null}</p>}
                      </>}
                    </div>
                  );
                })}</CardContent></Card>
              {(lv.quick_builds ?? []).length > 0 && (
                <Card><CardHeader><CardTitle className="flex items-center gap-2"><Hammer className="size-5 text-[var(--m-flow)]" /> What to build now</CardTitle><CardDescription>Page-level changes, each tied to a measured fact.</CardDescription></CardHeader>
                  <CardContent className="space-y-2">{lv.quick_builds!.map((b, k) => (
                    <div key={k} className="rounded-xl border p-3">
                      <div className="flex flex-wrap items-center gap-2"><span className="grid size-6 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: "var(--m-flow)" }}>{k + 1}</span><p className="min-w-0 flex-1 basis-56 break-words text-sm font-semibold">{b.page}</p>{b.priority && <Badge variant={b.priority === "now" || b.priority === "high" ? "danger" : "info"}>{b.priority}</Badge>}<Badge variant="muted">{b.effort}</Badge></div>
                      <p className="mt-1.5 text-sm">{b.build}</p>
                      <p className="mt-1 text-xs text-muted-foreground"><b>Why:</b> {b.why}{b.expected_effect ? <> · <b>Expected:</b> {b.expected_effect}</> : null} · {b.segment}</p>
                    </div>
                  ))}</CardContent></Card>
              )}
              {(lv.watch_next ?? []).length > 0 && <Card><CardHeader><CardTitle>Watch next</CardTitle></CardHeader><CardContent><ul className="list-disc space-y-1 pl-5 text-sm">{lv.watch_next!.map((w) => <li key={w}>{w}</li>)}</ul></CardContent></Card>}
              {(lv.indistinguishable ?? []).length > 0 && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"><b>Analytics cannot tell these segments apart yet:</b> {lv.indistinguishable!.map((g) => g.join(" + ")).join("; ")}. They resolve to the same sessions because the live campaigns do not carry distinct utm_campaign names — use the tagging table in the desired flow.</p>}
              {lv.limits && <p className="text-xs text-muted-foreground">{lv.limits}</p>}
            </>}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
