"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CalendarRange, CheckCircle2, ChevronDown, CircleDashed, ClipboardCheck, Clock, Download, FileSpreadsheet, FileText, Gauge, Layers, ListChecks, Loader2, PlayCircle, Presentation, Search, ShieldCheck, Table2, Users, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";
import { CapBar, download, hrs, mon, OWNER, Tile, WS } from "./parts";

type Item = {
  id: string; sort: number; workstream: string; agent: string; action_id: string; title: string; detail: string; how_to: string; cluster: string; keywords: string[]; page: string; owner: string; effort_hours: number | null;
  impact: { metric: string; value: number | null; low?: number | null; high?: number | null; basis: string } | null; priority: number; start_month: string | null; end_month: string | null; depends_on: string; journey_stage: string; kpi: string; kpi_target: string;
  fits_capacity: boolean; status: "todo" | "doing" | "done" | "dropped"; done_at: string | null; evidence: { id?: string; kind?: string; ref?: string; note?: string }[];
};
type Month = { month: string; items: number; active_items: number; effort_hours: number; capacity_hours: number | null; dev_hours: number; content_items: number; content_capacity: number | null; by_owner: Record<string, number> };
type Plan = {
  campaign: { id: string; name: string; brand: string; status: string; is_demo: boolean; platform: { content_per_month?: number | null; dev_hours_per_month?: number | null } };
  built_at: string | null; mode: string | null; model: string | null; months_assumed: boolean; month_list: string[]; items: Item[]; months: Month[];
  workstreams: { workstream: string; label: string; items: number; effort_hours: number; kpi: string; extra_items: number }[];
  capacity: { content_per_month: number | null; dev_hours_per_month: number | null; fits: boolean; fit_plan_items: number; objective_plan_items: number; extra_items: number; extra_dev_hours: number; extra_content_items: number; would_need: { dev_hours_per_month: number; content_per_month: number }; not_given: string[] };
  progress: { total: number; done: number; doing: number; todo: number; hours_total: number; hours_done: number };
  strategy: string; measurement: { workstream: string; label: string; metric: string; shows_by: string; where: string; lag_months: number }[]; risks: string[]; merged: number;
  audit: { reports: number; passed: number; corrected: number; flagged: number } | null;
  reports: { key: string; label: string; group: string; ready: boolean; why: string | null }[];
};
type Changes = { total: number; by_owner: { owner: string; label: string; changes: number; hours: number | null }[]; by_kind: { kind: string; changes: number }[]; missing: string[]; sample: { owner: string; page: string; kind: string; what: string; current: string; new_value: string }[] };

const STATUS: Record<string, { label: string; icon: React.ComponentType<{ className?: string }>; cls: string }> = {
  todo: { label: "To do", icon: CircleDashed, cls: "text-muted-foreground" }, doing: { label: "Doing", icon: PlayCircle, cls: "text-sky-600 dark:text-sky-300" }, done: { label: "Done", icon: CheckCircle2, cls: "text-emerald-600 dark:text-emerald-300" },
};
const PRI: Record<number, "danger" | "warning" | "info" | "muted"> = { 1: "danger", 2: "warning", 3: "info", 4: "muted" };

function Row({ i, busy, onStatus }: { i: Item; busy: boolean; onStatus: (s: Item["status"]) => void }) {
  const [open, setOpen] = React.useState(false);
  const ws = WS[i.workstream] ?? { label: i.workstream, color: "var(--c1)" };
  return (
    <div className={cn("overflow-hidden rounded-2xl border bg-card", i.status === "done" && "opacity-75")} style={{ borderLeft: `5px solid ${ws.color}` }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 sm:p-4">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 basis-64 cursor-pointer items-start gap-3 text-left">
          <ChevronDown className={cn("mt-1 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
          <span className="min-w-0">
            <span className={cn("block font-semibold leading-snug", i.status === "done" && "line-through decoration-muted-foreground/60")}>{i.title}</span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">{ws.label} · {OWNER[i.owner] ?? i.owner} · {i.page || "site-wide / template"}</span>
          </span>
        </button>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant={PRI[i.priority] ?? "muted"}>P{i.priority}</Badge>
          <Badge variant="outline"><Clock /> {hrs(i.effort_hours)}</Badge>
          <Badge variant="muted">{mon(i.start_month)}{i.end_month && i.end_month !== i.start_month ? ` → ${mon(i.end_month)}` : ""}</Badge>
        </span>
        <span className="inline-flex rounded-xl bg-muted p-0.5" role="group" aria-label={`Status of ${i.title}`}>
          {(["todo", "doing", "done"] as const).map((s) => {
            const S = STATUS[s];
            return (
              <button key={s} disabled={busy} onClick={() => i.status !== s && onStatus(s)} aria-pressed={i.status === s}
                className={cn("inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition-colors disabled:opacity-50", i.status === s ? cn("bg-card shadow-sm", S.cls) : "text-muted-foreground hover:text-foreground")}>
                <S.icon className="size-3.5" /> {S.label}
              </button>
            );
          })}
        </span>
      </div>
      {open && (
        <div className="grid gap-4 border-t bg-muted/30 p-4 text-sm lg:grid-cols-2">
          <div className="space-y-3">
            <div><p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Why</p><p className="mt-1">{i.detail || "—"}</p></div>
            <div><p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">How to do it — for the person making the change</p><p className="mt-1 whitespace-pre-wrap break-words rounded-xl border bg-card p-3 text-[13px] leading-relaxed">{i.how_to || "The agent gave no step-by-step. See its report."}</p></div>
          </div>
          <dl className="grid grid-cols-2 content-start gap-x-4 gap-y-3 text-[13px]">
            {[
              ["KPI", i.kpi], ["Target", i.kpi_target], ["Search-journey stage", i.journey_stage], ["Depends on", i.depends_on || "nothing"], ["Cluster", i.cluster || "—"], ["Source", `${i.agent} ${i.action_id}`],
              ["Keywords", i.keywords.length ? i.keywords.slice(0, 8).join(", ") + (i.keywords.length > 8 ? ` +${i.keywords.length - 8}` : "") : "—"], ["Impact basis", i.impact?.basis ?? "not quantified"],
            ].map(([k, v]) => (<div key={k} className="min-w-0"><dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{k}</dt><dd className="mt-0.5 break-words">{v}</dd></div>))}
            <div className="col-span-2 min-w-0"><dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Evidence</dt>
              <dd className="mt-0.5 space-y-1">{i.evidence.length ? i.evidence.slice(0, 4).map((e, n) => <p key={n} className="break-words text-xs"><span className="font-mono text-[11px] text-muted-foreground">{e.id}</span> {e.ref}{e.note ? ` — ${e.note}` : ""}</p>) : <p className="text-xs text-muted-foreground">No evidence row is attached to this item.</p>}</dd></div>
          </dl>
        </div>
      )}
    </div>
  );
}

const REPORT_ICON: Record<string, React.ComponentType<{ className?: string }>> = { docx: FileText, pdf: FileText, pptx: Presentation, xlsx: FileSpreadsheet };

function Downloads({ plan, withC }: { plan: Plan; withC: (u: string) => string }) {
  const changes = useApi<Changes>(withC("/api/plan/changes"));
  const [busy, setBusy] = React.useState<string | null>(null);
  const get = (key: string) => download(withC(`/api/reports?kind=${encodeURIComponent(key)}`), (b) => setBusy(b ? key : null));
  const btn = (r: Plan["reports"][number], variant: "brand" | "outline" = "outline") => {
    const Icon = REPORT_ICON[r.key.split(".").pop() ?? ""] ?? Download;
    return (
      <Button key={r.key} variant={variant} size="sm" disabled={!r.ready || busy !== null} title={r.why ?? "Generated now from what is stored"} onClick={() => get(r.key)}>
        {busy === r.key ? <Loader2 className="animate-spin" /> : <Icon />} {r.label}
      </Button>
    );
  };
  const group = (g: string) => plan.reports.filter((r) => r.group === g);
  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <Card className="lg:col-span-3" style={{ borderTop: "4px solid var(--m-plan)" }}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ClipboardCheck className="size-5" style={{ color: "var(--m-plan)" }} /> Change document</CardTitle>
          <CardDescription>Everything a person must change by hand — grouped by owner, then by page or template, each with the current value, the new value, why, effort and priority. This app only recommends: it has changed nothing on the site.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">{group("Change document").map((r) => btn(r, "brand"))}</div>
          <Async state={changes} loading={<LoadingBlock rows={2} />}>{(c) => c.total === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No change has been recommended yet. {c.missing[0] ?? "Run the campaign builder first."}</p>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {c.by_owner.map((o) => (
                  <div key={o.owner} className="rounded-xl border p-3">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Users className="size-3.5" /> {o.label}</p>
                    <p className="mt-1 font-display text-xl font-bold tabular">{o.changes}<span className="ml-1 text-xs font-medium text-muted-foreground">change{o.changes === 1 ? "" : "s"}{o.hours != null ? ` · ${hrs(o.hours)}` : ""}</span></p>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">{c.by_kind.map((k) => <Badge key={k.kind} variant="outline">{k.kind} · {k.changes}</Badge>)}</div>
              {c.missing.map((m) => <p key={m} className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {m}</p>)}
            </>
          )}</Async>
        </CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Download className="size-5 text-primary" /> Reports</CardTitle>
          <CardDescription>Generated at the moment you download, from the agents&apos; stored documents and computed tables.{plan.audit ? ` Audit: ${plan.audit.passed} passed, ${plan.audit.corrected} corrected, ${plan.audit.flagged} flagged — flags are printed in the report.` : " The auditor has not run yet, so the reports are unaudited."}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Strategy and presentation</p><div className="flex flex-wrap gap-2">{group("Strategy").map((r) => btn(r))}</div></div>
          <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Workbooks</p><div className="flex flex-wrap gap-2">{group("Workbooks").map((r) => btn(r))}</div></div>
          {plan.reports.some((r) => !r.ready) && <p className="text-xs text-muted-foreground">Greyed-out downloads need an agent that has not finished — hover one to see which.</p>}
          <p className="text-xs text-muted-foreground">Need something narrower — only the wins, only what to do next? <Link href={withC("/reports")} className="font-medium text-primary underline underline-offset-2">Write a custom report</Link>.</p>
        </CardContent>
      </Card>
    </div>
  );
}

export default function PlanPage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const state = useApi<Plan>(campaign ? withC("/api/plan") : null);
  const [f, setF] = React.useState({ ws: "", owner: "", month: "", status: "", q: "" });
  const [busy, setBusy] = React.useState<string | null>(null);

  if (loading) return <><PageHeader icon={ListChecks} accent="var(--m-plan)" title="Work plan & reports" /><LoadingBlock rows={5} /></>;
  if (!campaign) return <><PageHeader icon={ListChecks} accent="var(--m-plan)" title="Work plan & reports" /><NoCampaign what="the work plan" /></>;

  const setStatus = async (i: Item, status: Item["status"]) => {
    setBusy(i.id);
    try {
      const r = await api.patch<Item>(withC(`/api/plan/items/${i.id}`), { status });
      if (state.data) state.setData({ ...state.data, items: state.data.items.map((x) => (x.id === i.id ? { ...x, status: r.status, done_at: r.done_at } : x)) });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader icon={ListChecks} accent="var(--m-plan)" title="Work plan & reports"
        description="The month-wise SEO work plan, sized to your team's capacity, and every download. Marking an item done records progress — it changes nothing on the website."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      <Async state={state}>{(p) => {
        if (!p.items.length)
          return (
            <div className="space-y-6">
              <EmptyState icon={Workflow} title={p.built_at ? "The plan has no items" : "No work plan yet"} body={p.built_at ? "The campaign architect ran, but no upstream agent returned an action to sequence. Check the agents' reports in the builder." : "The plan is written by the SEO campaign architect, the 20th agent. Run the campaign builder through to it."}
                action={<Button asChild variant="brand"><Link href={withC("/builder")}><Workflow /> Open the campaign builder</Link></Button>} />
              <Downloads plan={p} withC={withC} />
            </div>
          );
        const fit = p.items.filter((i) => i.fits_capacity && i.status !== "dropped"), extra = p.items.filter((i) => !i.fits_capacity && i.status !== "dropped");
        const match = (i: Item) => (!f.ws || i.workstream === f.ws) && (!f.owner || i.owner === f.owner) && (!f.status || i.status === f.status) && (!f.q || `${i.title} ${i.page} ${i.cluster} ${i.keywords.join(" ")}`.toLowerCase().includes(f.q.toLowerCase()))
          && (!f.month || (i.start_month != null && i.start_month <= f.month && (i.end_month ?? i.start_month) >= f.month));
        const shown = fit.filter(match);
        const owners = [...new Set(p.items.map((i) => i.owner))];
        const pctDone = p.progress.total ? (p.progress.done / p.progress.total) * 100 : 0;
        const filtered = Object.values(f).some(Boolean);
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <Tile icon={ListChecks} label="In the plan" value={p.capacity.fit_plan_items} sub={`${hrs(p.progress.hours_total)} across ${p.month_list.length} months`} />
              <Tile icon={CheckCircle2} label="Done" value={`${p.progress.done} / ${p.progress.total}`} sub={<span className="block pt-1"><Progress value={pctDone} color="var(--m-plan)" /></span>} color="var(--c5)" />
              <Tile icon={PlayCircle} label="In progress" value={p.progress.doing} sub={`${p.progress.todo} still to do`} color="var(--c6)" />
              <Tile icon={AlertTriangle} label="Beyond capacity" value={p.capacity.extra_items} sub={p.capacity.extra_items ? "needed for the objective" : "everything fits"} color={p.capacity.extra_items ? "var(--c7)" : "var(--c5)"} />
              <Tile icon={ShieldCheck} label="Audit" value={p.audit ? `${p.audit.passed}/${p.audit.reports}` : "—"} sub={p.audit ? `${p.audit.flagged} report(s) flagged` : "auditor has not run"} color="var(--c1)" className="col-span-2 lg:col-span-1" />
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Gauge className="size-5" style={{ color: "var(--m-plan)" }} /> Capacity by month</CardTitle>
                <CardDescription>
                  The brief gives {p.capacity.dev_hours_per_month ?? "no figure for"} developer hours and {p.capacity.content_per_month ?? "no figure for"} content pieces a month.{" "}
                  {p.capacity.fits ? "Every item fits." : `${p.capacity.extra_items} item(s) do not fit; fitting everything would need about ${p.capacity.would_need.dev_hours_per_month} developer hours and ${p.capacity.would_need.content_per_month} content pieces a month.`}
                  {p.months_assumed ? " The brief has no period — six months from today is assumed." : ""}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {p.months.map((m) => (
                    <button key={m.month} onClick={() => setF({ ...f, month: f.month === m.month ? "" : m.month })} aria-pressed={f.month === m.month}
                      className={cn("cursor-pointer rounded-2xl border p-4 text-left transition-colors hover:bg-muted/50", f.month === m.month && "border-primary bg-primary/5")}>
                      <div className="mb-3 flex items-baseline justify-between"><span className="font-display text-base font-bold">{mon(m.month)}</span><span className="text-xs text-muted-foreground tabular">{m.items} starting · {hrs(m.effort_hours)}</span></div>
                      <div className="space-y-2.5">
                        <CapBar used={m.dev_hours} cap={m.capacity_hours} unit="developer h" color="var(--c6)" />
                        <CapBar used={m.content_items} cap={m.content_capacity} unit="content pieces" color="var(--c1)" />
                      </div>
                      <p className="mt-2.5 text-[11px] text-muted-foreground tabular">SEO {hrs(m.by_owner.seo)} · PR {hrs(m.by_owner.pr)} · Design {hrs(m.by_owner.designer)} <span className="opacity-70">(no capacity given — spread evenly)</span></p>
                    </button>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Downloads plan={p} withC={withC} />

            <Tabs defaultValue="plan">
              <TabsList>
                <TabsTrigger value="plan"><CalendarRange /> Work plan <Badge variant="muted">{fit.length}</Badge></TabsTrigger>
                <TabsTrigger value="extra"><AlertTriangle /> Beyond capacity <Badge variant={extra.length ? "danger" : "muted"}>{extra.length}</Badge></TabsTrigger>
                <TabsTrigger value="how"><Layers /> Workstreams, measurement & risks</TabsTrigger>
              </TabsList>

              <TabsContent value="plan" className="space-y-4">
                <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
                  <Select aria-label="Workstream" value={f.ws} onChange={(e) => setF({ ...f, ws: e.target.value })}><option value="">All workstreams</option>{p.workstreams.map((w) => <option key={w.workstream} value={w.workstream}>{w.label}</option>)}</Select>
                  <Select aria-label="Owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">All owners</option>{owners.map((o) => <option key={o} value={o}>{OWNER[o] ?? o}</option>)}</Select>
                  <Select aria-label="Month" value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })}><option value="">All months</option>{p.month_list.map((m) => <option key={m} value={m}>{mon(m)}</option>)}</Select>
                  <Select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Any status</option><option value="todo">To do</option><option value="doing">Doing</option><option value="done">Done</option></Select>
                  <div className="relative col-span-2 md:col-span-1"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Search the plan" placeholder="Search…" className="pl-9" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
                </div>
                <p className="text-xs text-muted-foreground">{shown.length} of {fit.length} item(s){filtered && <> · <button className="cursor-pointer font-semibold text-primary hover:underline" onClick={() => setF({ ws: "", owner: "", month: "", status: "", q: "" })}>clear filters</button></>} · built {p.built_at ? ago(p.built_at) : "—"}{p.mode === "rules" ? " · wording from the computed plan (no model)" : p.model ? ` · wording by ${p.model}` : ""} · sequence, sums and capacity are computed in code</p>
                {!shown.length ? <EmptyState icon={Search} title="Nothing matches these filters" body="Clear a filter to see more of the plan." /> : (
                  (f.month ? [f.month] : p.month_list).map((m) => {
                    const xs = shown.filter((i) => (f.month ? true : i.start_month === m));
                    if (!xs.length) return null;
                    return (
                      <section key={m} className="space-y-2">
                        <h3 className="sticky top-0 z-10 -mx-1 flex items-baseline gap-2 bg-background/90 px-1 py-1.5 font-display text-lg font-bold backdrop-blur">{mon(m)} <span className="text-xs font-medium text-muted-foreground">{xs.length} item(s){f.month ? " active this month" : " starting"} · {hrs(xs.reduce((s, i) => s + (i.effort_hours ?? 0), 0))}</span></h3>
                        {xs.map((i) => <Row key={i.id} i={i} busy={busy === i.id} onStatus={(s) => setStatus(i, s)} />)}
                      </section>
                    );
                  })
                )}
              </TabsContent>

              <TabsContent value="extra" className="space-y-3">
                {extra.length ? (
                  <>
                    <div className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
                      <p className="font-semibold">The objective needs more than the team can do in the period.</p>
                      <p className="mt-1 text-muted-foreground">These {extra.length} item(s) — {hrs(p.capacity.extra_dev_hours)} of developer time and {p.capacity.extra_content_items} content piece(s) — are part of the plan that meets the objective but do not fit {p.capacity.dev_hours_per_month ?? "the unstated"} developer hours and {p.capacity.content_per_month ?? "the unstated"} content pieces a month. Add capacity (about {p.capacity.would_need.dev_hours_per_month} h and {p.capacity.would_need.content_per_month} pieces a month fits everything), extend the period, or accept the smaller plan — then update the brief and re-run the architect.</p>
                    </div>
                    {extra.map((i) => <Row key={i.id} i={i} busy={busy === i.id} onStatus={(s) => setStatus(i, s)} />)}
                  </>
                ) : <EmptyState icon={CheckCircle2} title="Everything fits the capacity in the brief" body="The plan that fits and the plan that meets the objective are the same plan." />}
              </TabsContent>

              <TabsContent value="how" className="space-y-4">
                {p.strategy && <Card><CardHeader><CardTitle>How the plan is sequenced</CardTitle></CardHeader><CardContent><p className="whitespace-pre-wrap text-sm leading-relaxed">{p.strategy}</p></CardContent></Card>}
                <Card>
                  <CardHeader><CardTitle className="flex items-center gap-2"><Table2 className="size-5 text-primary" /> Workstreams and the measurement plan</CardTitle><CardDescription>Which metric proves each workstream is working, and when it should start to show. The months use assumed lags between the work and the metric moving — checkpoints, not promises.</CardDescription></CardHeader>
                  <CardContent className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-sm">
                      <thead><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="py-2 pr-3">Workstream</th><th className="px-3 text-right">Items</th><th className="px-3 text-right">Hours</th><th className="px-3">Metric</th><th className="px-3">Shows by</th></tr></thead>
                      <tbody>
                        {p.workstreams.map((w) => {
                          const m = p.measurement.find((x) => x.workstream === w.workstream);
                          return (
                            <tr key={w.workstream} className="border-b last:border-0">
                              <td className="py-2.5 pr-3 font-semibold"><span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: WS[w.workstream]?.color }} />{w.label}{w.extra_items ? <Badge variant="warning" className="ml-2">+{w.extra_items} beyond capacity</Badge> : null}</td>
                              <td className="px-3 text-right tabular">{w.items}</td><td className="px-3 text-right tabular">{hrs(w.effort_hours)}</td><td className="px-3 text-muted-foreground">{m?.metric ?? w.kpi}</td><td className="px-3 whitespace-nowrap">{m ? mon(m.shows_by) : "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle className="flex items-center gap-2"><AlertTriangle className="size-5 text-amber-500" /> Risks and guardrails</CardTitle></CardHeader>
                  <CardContent>{p.risks.length ? <ul className="space-y-2.5 text-sm">{p.risks.map((r, n) => <li key={n} className="flex gap-2.5"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />{r}</li>)}</ul> : <p className="text-sm text-muted-foreground">The architect listed no risks.</p>}</CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </div>
        );
      }}</Async>
    </>
  );
}
