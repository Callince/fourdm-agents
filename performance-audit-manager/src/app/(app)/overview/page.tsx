"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Activity, AlertTriangle, ArrowRight, CheckCircle2, ClipboardList, Coins, Database, FlaskConical, Gauge, LayoutDashboard, LineChart, Loader2, PauseCircle, PlugZap, Plus, Search, ShieldX, Sparkles, Swords, Table2, Target, TerminalSquare, UserCheck, Users, Workflow,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Progress } from "@/components/ui/progress";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { DEPTHS, OBJECTIVES, VERDICTS, type Depth, type Verdict } from "@/lib/audit";
import { ago, cn, fmt, fmtInt } from "@/lib/utils";

type Audit = {
  id: string; name: string; status: string; is_demo: boolean; objective_type: string; objective: string; audit_question: string; start_date: string | null; end_date: string | null; days: number | null;
  depth: Depth; cost_cap_usd: number; competitors: number; updated_at: string; building: boolean;
  run_state: { state: string; stage: string | null; stage_code: string | null; stage_label: string | null; gate_name: string | null; reason: string | null; why: string | null; remaining: number } | null;
  stages: { done: number; failed: number; gate_failed: number; blocked: number; stopped: number; running: number };
  gates: { passed: number; flagged: number; failed: number; overridden: number };
  last_run: { started_at: string | null; finished_at: string | null; spent_usd: number | null; estimate_usd: number | null; cap_usd: number | null; partial: boolean | null; depth: string | null } | null;
  score: { value: number; objective_type: string } | null; score_ran: boolean; verdicts: (Record<Verdict, number> & { total: number }) | null; exports: number;
};
type Overview = {
  brand: { name: string; is_demo: boolean } | null; llm: { off: boolean; openrouter: boolean; anthropic: boolean };
  demo: { state: "running" | "error" | "ready" | "empty" | "none"; step: string | null; error: string | null; tenant_id: string | null; name: string | null; ad_rows: number | null; active: boolean; can_load: boolean };
  stages_total: number; data: { ad_rows: number; ga4_rows: number; gsc_rows: number; crm_leads: number };
  connections: { ready: number; total: number; list: { key: string; label: string; status: string }[]; error: string | null }; audits: Audit[];
};

const usd = (n: number | null | undefined, d = 2) => (n == null ? "—" : `$${n.toFixed(d)}`);
const day = (iso: string | null) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "not set");
const objectiveLabel = (k: string) => OBJECTIVES.find((o) => o.key === k)?.label ?? k;

function statusOf(a: Audit): { label: string; variant: "success" | "info" | "warning" | "danger" | "outline" } {
  if (a.building) return { label: "Running", variant: "info" };
  if (a.run_state?.state === "gate") return { label: `Stopped at the ${a.run_state.stage_code ?? ""} gate`.replace("  ", " "), variant: "danger" };
  if (a.run_state?.state === "stopped") return { label: "Stopped — can be resumed", variant: "warning" };
  if (a.stages.failed > 0) return { label: `${a.stages.failed} stage${a.stages.failed === 1 ? "" : "s"} failed`, variant: "danger" };
  if (a.status === "built") return { label: "Audit complete", variant: "success" };
  if (a.stages.done > 0) return { label: "Partly run", variant: "warning" };
  return { label: "Not run yet", variant: "outline" };
}

function Verdicts({ v, compact }: { v: Audit["verdicts"]; compact?: boolean }) {
  if (!v) return null;
  return (
    <div className={cn("flex flex-wrap", compact ? "gap-1.5" : "gap-2")}>
      {(Object.keys(VERDICTS) as Verdict[]).map((k) => (
        <span key={k} className={cn("inline-flex items-center gap-1.5 rounded-lg border bg-card font-semibold tabular", compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1.5 text-xs")} title={VERDICTS[k].what}>
          <span className="size-2 rounded-full" style={{ background: VERDICTS[k].color }} />{v[k]} {VERDICTS[k].label.toLowerCase()}
        </span>
      ))}
    </div>
  );
}

function DemoCard({ o, onLoad, onOpen, busy }: { o: Overview; onLoad: () => void; onOpen: () => void; busy: boolean }) {
  const d = o.demo;
  if (d.active && d.state === "ready") return null;
  if (d.state === "running")
    return <div className="flex items-center gap-3 rounded-2xl border bg-secondary/60 p-4 text-sm" aria-live="polite"><Loader2 className="size-5 shrink-0 animate-spin text-primary" /><p><b>Loading the demo brand</b>{d.step ? ` — ${d.step}` : ""}. Synthetic data, flowing through the real pipeline.</p></div>;
  if (d.state === "error")
    return <ErrorState compact error={`The demo brand could not be loaded: ${d.error}`} onRetry={d.can_load ? onLoad : undefined} />;
  if (d.state === "ready")
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm">
        <FlaskConical className="size-5 shrink-0 text-[var(--c4)]" />
        <p className="min-w-0 flex-1"><b>The demo brand{d.name ? `, ${d.name},` : ""} is loaded</b> — <span className="tabular">{fmtInt(d.ad_rows)}</span> synthetic ad rows. Open it to see every page with data.</p>
        <Button variant="outline" size="sm" onClick={onOpen} loading={busy}>Open the demo brand <ArrowRight /></Button>
      </div>
    );
  // "none" (no demo brand yet) or "empty" (the brand exists but holds no data)
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed bg-card p-4 text-sm">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--c4) 15%, transparent)" }}><FlaskConical className="size-5 text-[var(--c4)]" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{d.state === "empty" ? "The demo brand exists but holds no data" : "See a finished audit before you start one"}</p>
        <p className="text-xs text-muted-foreground">The demo brand is a synthetic electric-scooter brand with twelve ad campaigns, GA4, Search Console, a lead sheet and five competitors. It is always labelled as demo data and never calls a paid service.{!d.can_load ? " Only an agency admin can load it." : ""}</p>
      </div>
      <Button variant="outline" onClick={onLoad} loading={busy} disabled={!d.can_load}><FlaskConical /> Load the demo brand</Button>
    </div>
  );
}

export default function OverviewPage() {
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Overview>("/api/overview", { poll: poll || undefined });
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setPoll(state.data?.demo?.state === "running" || state.data?.audits.some((c) => c.building) ? 3000 : 0), [state.data]);

  async function loadDemo() {
    setBusy(true);
    try {
      await api.post("/api/overview/demo");
      toast.success("Loading the demo brand", { description: "This takes a minute or two. The page follows the progress." });
      setPoll(3000);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  }
  async function openDemo() {
    const id = state.data?.demo.tenant_id;
    if (!id) return;
    setBusy(true);
    try {
      await api.post("/api/me/tenant", { tenantId: id });
      window.location.assign("/overview");
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
      setBusy(false);
    }
  }

  return (
    <Async state={state} loading={<LoadingBlock rows={8} />}>{(o) => {
      const c = o.audits[0] ?? null;
      const q = c ? `?c=${c.id}` : "";
      const total = o.stages_total;
      const hasData = o.data.ad_rows > 0;
      const connected = o.connections.ready > 0 || !!o.brand?.is_demo;
      const ran = !!c && c.stages.done > 0;
      const steps = [
        { n: 1, href: `/brief${q}`, icon: ClipboardList, color: "var(--m-brief)", title: "Audit brief", body: "The brand, the window being audited, the objective and promised KPIs, planned spend, competitors and run depth.", done: !!c,
          state: c ? `${objectiveLabel(c.objective_type)} · ${c.days != null && c.days > 0 ? `${c.days}-day window` : "no window set"} · ${c.competitors} competitor${c.competitors === 1 ? "" : "s"}` : "Not started" },
        { n: 2, href: `/connect${q}`, icon: PlugZap, color: "var(--m-connect)", title: "Connect accounts", body: "Meta Ads, Google Ads, GA4, Search Console, organic social and the CRM, through Windsor.ai.", done: connected,
          state: o.brand?.is_demo ? "Demo data loaded" : o.connections.error ? "Connection status unavailable" : o.connections.total ? `${o.connections.ready} of ${o.connections.total} ready` : "Nothing connected" },
        { n: 3, href: `/builder${q}`, icon: Workflow, color: "var(--m-builder)", title: "Run the audit", body: "Eleven stages, S0 to S10, each ending in a gate — under a hard cost cap.", done: c?.status === "built",
          state: !c ? "Waiting for a brief" : c.building ? "Running now" : c.run_state?.state === "gate" ? `Stopped at the ${c.run_state.stage_code ?? "a"} gate` : `${c.stages.done} of ${total} stages done` },
      ];
      const next = steps.find((s) => !s.done) ?? steps[2];
      const st = c ? statusOf(c) : null;
      const results = [
        { href: "/campaigns", icon: Table2, color: "var(--m-keywords)", label: "Campaign forensics", sub: "Scale, fix or stop for every campaign, with the CPA split into CPM, CTR and conversion-rate effects.", ready: !!c?.verdicts },
        { href: "/audience", icon: Users, color: "var(--m-live)", label: "Audience & funnel", sub: "Intent tiers, the funnel with its drop-offs, path flows and the segments to build next.", ready: ran },
        { href: "/competitors", icon: Swords, color: "var(--m-aiq)", label: "Competitors", sub: "Activity, themes, share of voice and spend ranges — each with its measured accuracy.", ready: ran },
        { href: "/plan", icon: Target, color: "var(--m-plan)", label: "Next campaign & reports", sub: c?.exports ? `${c.exports} report file${c.exports === 1 ? "" : "s"} ready to download.` : "The KPI tree, budget split, test plan — and the report, deck and workbook.", ready: c?.status === "built" || !!c?.exports },
        { href: "/dashboard", icon: Activity, color: "var(--m-live)", label: "Live dashboard", sub: "The audit's figures as charts you can filter.", ready: ran },
        { href: "/ask", icon: TerminalSquare, color: "var(--m-aiq)", label: "Ask the data", sub: "Ask a question in words; the answer is computed from the stored rows.", ready: hasData },
      ];

      return (
        <div className="space-y-6">
          <section className="hero-gradient relative overflow-hidden rounded-3xl p-6 text-white shadow-xl shadow-violet-500/20 sm:p-9 animate-fade-up">
            <div className="pointer-events-none absolute -right-16 -top-24 size-80 rounded-full bg-white/15 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 left-1/3 size-72 rounded-full bg-amber-300/25 blur-3xl" />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="min-w-0 max-w-2xl">
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-white/75"><LayoutDashboard className="size-4" /> {o.brand?.name ?? "New workspace"}{o.brand?.is_demo ? " · demo brand" : ""}</p>
                <h1 className="mt-2 font-display text-3xl font-bold leading-tight sm:text-[40px]">{c ? c.name : "Audit a brand's performance marketing, end to end"}</h1>
                <p className="mt-2 text-white/85">{c ? c.audit_question || c.objective || "No audit question or objective written yet." : "Write the brief, connect the ad accounts and analytics, and a fixed eleven-stage pipeline scores every campaign, reads the funnel, models competitors and writes the next campaign plan — every number computed, every figure traced."}</p>
                {c && (
                  <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-white/85">
                    <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{day(c.start_date)} → {day(c.end_date)}</span>
                    <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{objectiveLabel(c.objective_type)}</span>
                    <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{DEPTHS[c.depth]?.label ?? c.depth} · cap {usd(c.cost_cap_usd)}</span>
                    {st && <span className="rounded-full bg-white/25 px-2.5 py-1 font-semibold">{st.label}</span>}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button asChild size="lg" className="bg-white text-violet-700 shadow-lg hover:bg-white/90"><Link href={next.href}>{next.done ? "Open the audit run" : `Step ${next.n}: ${next.title}`} <ArrowRight /></Link></Button>
                <Button asChild size="lg" variant="outline" className="border-white/40 bg-white/10 text-white hover:bg-white/20"><Link href="/brief?new=1"><Plus /> New audit brief</Link></Button>
              </div>
            </div>
          </section>

          <DemoCard o={o} onLoad={loadDemo} onOpen={openDemo} busy={busy} />

          {c?.run_state?.state === "gate" && !c.building && (
            <div role="alert" className="flex flex-wrap items-start gap-3 rounded-2xl border-2 border-destructive/50 bg-destructive/5 p-4 text-sm">
              <ShieldX className="mt-0.5 size-5 shrink-0 text-destructive" />
              <p className="min-w-0 flex-1"><b>The run stopped at the {c.run_state.stage_code} gate{c.run_state.stage_label ? ` (${c.run_state.stage_label})` : ""}.</b> {c.run_state.reason ?? c.run_state.gate_name ?? "Open the run to see the reason."} {c.run_state.remaining} later stage{c.run_state.remaining === 1 ? " is" : "s are"} waiting.</p>
              <Button asChild size="sm" variant="outline"><Link href={`/builder${q}`}>Open the run <ArrowRight /></Link></Button>
            </div>
          )}
          {c?.run_state?.state === "stopped" && !c.building && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
              <PauseCircle className="size-5 shrink-0 text-amber-500" />
              <p className="min-w-0 flex-1"><b>The run is stopped</b> with {c.run_state.remaining} stage{c.run_state.remaining === 1 ? "" : "s"} left. Everything finished so far is kept.</p>
              <Button asChild size="sm" variant="outline"><Link href={`/builder${q}`}>Resume it <ArrowRight /></Link></Button>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            {steps.map((s) => (
              <Link key={s.n} href={s.href} className="group">
                <Card className={cn("glow-card h-full transition hover:-translate-y-0.5 hover:shadow-lg", s === next && !s.done && "ring-2 ring-offset-2 ring-offset-background")} style={{ "--glow": s.color, "--tw-ring-color": s.color } as React.CSSProperties}>
                  <CardContent className="flex h-full flex-col gap-3 p-5">
                    <div className="flex items-center justify-between">
                      <span className="grid size-11 place-items-center rounded-2xl text-white shadow-md" style={{ background: s.color }}><s.icon className="size-5" /></span>
                      {s.done ? <CheckCircle2 className="size-6 text-emerald-500" /> : <span className="font-display text-3xl font-bold text-muted-foreground/30">{s.n}</span>}
                    </div>
                    <div><p className="font-display text-lg font-bold">{s.title}</p><p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p></div>
                    <p className="mt-auto flex items-center justify-between gap-2 text-xs font-semibold" style={{ color: s.color }}><span className="min-w-0 truncate">{s.state}</span><ArrowRight className="size-4 shrink-0 transition group-hover:translate-x-1" /></p>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>

          {c && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
              <Card className="glow-card" style={{ "--glow": "var(--m-overview)" } as React.CSSProperties}>
                <CardContent className="p-5">
                  <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Gauge className="size-4 text-[var(--m-overview)]" /> Performance Audit Score</p>
                  {c.score ? (
                    <>
                      <p className="mt-2 font-display text-5xl font-bold tabular">{fmt(c.score.value, 1)}<span className="ml-1 text-xl font-semibold text-muted-foreground">/ 100</span></p>
                      <Progress className="mt-3 h-2.5" value={c.score.value} color="var(--m-overview)" />
                      <p className="mt-2 text-xs text-muted-foreground">Weighted for a {objectiveLabel(c.score.objective_type).toLowerCase()} objective, from the measurement indices (S5). Each index is benchmarked against the brand's own history and the category — open the forensics page for both.</p>
                    </>
                  ) : (
                    <>
                      <p className="mt-2 font-display text-3xl font-bold text-muted-foreground/50">Not scored yet</p>
                      <p className="mt-2 text-xs text-muted-foreground">{c.score_ran ? "The measurement-indices stage (S5) finished without a headline score — its document says which pillars had no data." : c.building ? "The score appears when the measurement-indices stage (S5) finishes." : "The score is computed by the measurement-indices stage (S5). Run the audit to produce it."}</p>
                    </>
                  )}
                  <Button asChild size="sm" variant="outline" className="mt-4"><Link href={`/builder${q}`}>{c.score ? "See how it was computed" : "Open the audit run"} <ArrowRight /></Link></Button>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="space-y-4 p-5">
                  <div>
                    <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Table2 className="size-4 text-[var(--m-keywords)]" /> Campaign verdicts</p>
                    {c.verdicts ? (
                      <><p className="mt-2 text-sm"><b className="font-display text-2xl tabular">{c.verdicts.total}</b> <span className="text-muted-foreground">campaign{c.verdicts.total === 1 ? "" : "s"} judged</span></p><div className="mt-2"><Verdicts v={c.verdicts} /></div></>
                    ) : <p className="mt-2 text-sm text-muted-foreground">No verdicts yet — they come from the campaign-forensics stage (S6).</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-t pt-4 text-sm">
                    <div><p className="text-xs text-muted-foreground">Stages done</p><p className="font-display text-lg font-bold tabular">{c.stages.done} <span className="text-sm font-medium text-muted-foreground">of {total}</span></p><p className="text-[11px] text-muted-foreground">{[c.gates.flagged ? `${c.gates.flagged} gate${c.gates.flagged === 1 ? "" : "s"} flagged` : "", c.gates.overridden ? `${c.gates.overridden} overridden` : "", c.gates.failed ? `${c.gates.failed} failed` : ""].filter(Boolean).join(" · ") || (c.stages.done ? "no gate flags" : "nothing has run")}</p></div>
                    <div><p className="text-xs text-muted-foreground">Last run cost</p><p className="font-display text-lg font-bold tabular">{usd(c.last_run?.spent_usd ?? null, 3)}</p><p className="text-[11px] text-muted-foreground">{c.last_run?.finished_at ? `${ago(c.last_run.finished_at)}${c.last_run.partial ? " · partial, the cap stopped paid steps" : ""}` : c.building ? "running now" : "no run has finished"}</p></div>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          <section>
            <h2 className="mb-3 font-display text-lg font-bold">The brand's data</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {[
                { icon: PlugZap, color: "var(--m-connect)", label: "Connections ready", value: o.brand?.is_demo ? "Demo data" : o.connections.error ? "Unavailable" : `${o.connections.ready} of ${o.connections.total}`, sub: o.connections.error ? o.connections.error : o.connections.list.filter((x) => x.status === "ready").map((x) => x.label).join(", ") || "none ready yet" },
                { icon: Database, color: "var(--c1)", label: "Ad rows", value: fmtInt(o.data.ad_rows), sub: "ad_rows — daily, per ad" },
                { icon: LineChart, color: "var(--c2)", label: "GA4 rows", value: fmtInt(o.data.ga4_rows), sub: "ga4_rows — sessions by source and page" },
                { icon: Search, color: "var(--c3)", label: "Search Console rows", value: fmtInt(o.data.gsc_rows), sub: "gsc_rows — queries and pages" },
                { icon: UserCheck, color: "var(--c5)", label: "CRM leads", value: fmtInt(o.data.crm_leads), sub: "crm_leads — from the CRM or the lead sheet" },
              ].map((k) => (
                <Link key={k.label} href={`/connect${q}`}><Card className="h-full transition hover:shadow-md"><CardContent className="flex items-start gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="truncate font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground" title={k.sub}>{k.sub}</p></div>
                </CardContent></Card></Link>
              ))}
            </div>
            {o.brand && !o.brand.is_demo && !hasData && <p className="mt-2 flex items-start gap-2 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" />No ad-account rows are stored for this brand yet. The audit cannot pass its ingest gate until an ad account is connected and pulled.</p>}
          </section>

          <section>
            <h2 className="mb-1 font-display text-lg font-bold">Read the results</h2>
            <p className="mb-3 text-sm text-muted-foreground">{ran ? "What the audit found, page by page." : "These pages fill in as the audit's stages finish."}</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {results.map((k) => (
                <Link key={k.href} href={`${k.href}${q}`} className="group"><Card className="h-full transition hover:shadow-md"><CardContent className="flex items-start gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-display font-bold">{k.label}{k.ready ? <Badge variant="success">ready</Badge> : <Badge variant="muted">{c ? "after the run" : "needs a brief"}</Badge>}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{k.sub}</p>
                  </div>
                  <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-1" />
                </CardContent></Card></Link>
              ))}
            </div>
          </section>

          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold">Audits for this brand</h2>
              {o.audits.length > 0 && <Button asChild size="sm" variant="outline"><Link href="/brief?new=1"><Plus /> New audit brief</Link></Button>}
            </div>
            {o.audits.length === 0 ? (
              <EmptyState icon={ClipboardList} title={o.brand ? "No audit for this brand yet" : "No brand in this workspace yet"}
                body={o.brand ? "Write the audit brief to start: the window, the objective, the promised KPIs and the competitors." : "Writing the first audit brief creates the brand. Or load the demo brand above to look around first."}
                action={<Button asChild variant="brand"><Link href="/brief?new=1"><Plus /> Write the audit brief</Link></Button>} />
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {o.audits.map((x) => {
                  const s = statusOf(x);
                  return (
                    <Card key={x.id}><CardContent className="space-y-3 p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-display font-bold">{x.name}</p>
                          <p className="text-xs text-muted-foreground">{day(x.start_date)} → {day(x.end_date)}{x.days != null && x.days > 0 ? ` · ${x.days} days` : ""} · {objectiveLabel(x.objective_type)}</p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">{x.is_demo && <Badge variant="muted">Demo</Badge>}<Badge variant={s.variant}>{x.building && <span className="pulse-dot size-1.5 rounded-full bg-current" />}{s.label}</Badge></div>
                      </div>
                      <div className="grid grid-cols-3 gap-2 rounded-xl bg-muted/50 p-3 text-center">
                        <div><p className="text-[11px] text-muted-foreground">Audit score</p><p className="font-display text-lg font-bold tabular">{x.score ? fmt(x.score.value, 1) : "—"}</p></div>
                        <div><p className="text-[11px] text-muted-foreground">Depth · cap</p><p className="font-display text-sm font-bold leading-7 tabular">{DEPTHS[x.depth]?.label ?? x.depth} · {usd(x.cost_cap_usd)}</p></div>
                        <div><p className="text-[11px] text-muted-foreground">Last run cost</p><p className="font-display text-lg font-bold tabular">{usd(x.last_run?.spent_usd ?? null, 3)}</p></div>
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between gap-2 text-xs text-muted-foreground"><span>Pipeline</span><span className="tabular">{x.stages.done}/{total} stages{x.stages.failed ? ` · ${x.stages.failed} failed` : ""}{x.stages.blocked ? ` · ${x.stages.blocked} blocked` : ""}{x.last_run?.partial ? " · partial" : ""}</span></div>
                        <Progress value={(x.stages.done / Math.max(1, total)) * 100} color={x.run_state?.state === "gate" ? "var(--c7)" : "var(--m-builder)"} />
                      </div>
                      {x.verdicts ? <Verdicts v={x.verdicts} compact /> : <p className="text-xs text-muted-foreground">No campaign verdicts yet.</p>}
                      {x.run_state?.state === "gate" && !x.building && <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"><b>{x.run_state.stage_code} gate:</b> {x.run_state.reason ?? x.run_state.gate_name ?? "it did not pass"}</p>}
                      <div className="flex flex-wrap gap-2">
                        <Button asChild size="sm" variant="outline"><Link href={`/brief?c=${x.id}`}>Brief</Link></Button>
                        <Button asChild size="sm" variant={x.status === "built" ? "outline" : "default"}><Link href={`/builder?c=${x.id}`}>{x.building ? "Watch the run" : x.stages.done ? "The run" : "Run the audit"}</Link></Button>
                        <Button asChild size="sm" variant="outline"><Link href={`/campaigns?c=${x.id}`}>Forensics</Link></Button>
                        <Button asChild size="sm" variant={x.exports ? "default" : "outline"}><Link href={`/plan?c=${x.id}`}>Plan & reports{x.exports ? ` · ${x.exports}` : ""}</Link></Button>
                        <Button asChild size="sm" variant="outline"><Link href={`/dashboard?c=${x.id}`}>Dashboard</Link></Button>
                      </div>
                    </CardContent></Card>
                  );
                })}
              </div>
            )}
          </section>

          {o.brand && !o.llm.off && !o.llm.openrouter && !o.llm.anthropic && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Sparkles className="size-4 shrink-0" /> No model key yet — every figure is still computed; add a key in <Link href="/settings" className="font-semibold text-primary underline">Settings</Link> so the summary, the why and the plan are written by a model rather than from templates.</p>}
          {o.llm.off && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Coins className="size-4 shrink-0" /> Model calls are switched off on this server — documents are written from the computed numbers alone.</p>}
        </div>
      );
    }}</Async>
  );
}
