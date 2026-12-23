"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Clock, Coins, Database, PauseCircle, PlayCircle, PlugZap, RotateCw, ShieldCheck, ShieldX, Square, Workflow, XCircle } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn, fmtInt } from "@/lib/utils";
import { GovernorPanel } from "@/components/builder/governor";
import { GateCard, STAGE_ICON, STATUS_LABEL, StagePane, StatusIcon, colorOf } from "@/components/builder/stage-pane";
import { gateState, secs, usd, type BuilderState, type GateState, type Stage } from "@/components/builder/types";

const GATE_DOT: Record<GateState, string> = { passed: "bg-emerald-500", flagged: "bg-amber-500", failed: "bg-destructive", overridden: "bg-amber-500", pending: "bg-muted-foreground/30" };
const RESULT_PAGES = [
  { href: "/campaigns", label: "Campaign forensics" }, { href: "/audience", label: "Audience & funnel" }, { href: "/competitors", label: "Competitors" },
  { href: "/plan", label: "Next campaign & reports" }, { href: "/dashboard", label: "Live dashboard" }, { href: "/ask", label: "Ask the data" },
];

function subline(a: Stage): string {
  if (a.status === "running") return a.log[a.log.length - 1]?.msg ?? "working…";
  if (a.status === "done") return `${secs(a.ms)}${a.cost_usd != null ? ` · $${a.cost_usd.toFixed(3)}` : ""}`;
  if (a.status === "gate_failed") return "stopped at its gate";
  if (a.status === "blocked") return "waiting on an earlier stage";
  if (a.status === "stopped") return "stopped — runs on Resume";
  if (a.status === "error") return "failed";
  return STATUS_LABEL[a.status]?.toLowerCase() ?? a.status;
}

export default function BuilderPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const [fast, setFast] = React.useState(false);
  const state = useApi<BuilderState>(campaignId ? `/api/builder?c=${campaignId}` : null, { poll: fast ? 1500 : 15000 });
  const [sel, setSel] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);
  const [acting, setActing] = React.useState<string | null>(null);
  const [confirmOverride, setConfirmOverride] = React.useState(false);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const d = state.data;
  React.useEffect(() => setFast(!!d?.building), [d?.building]);
  // Follow the running stage unless the user picked one.
  const running = d?.agents.find((a) => a.status === "running")?.key ?? null;
  const [pinned, setPinned] = React.useState(false);
  React.useEffect(() => { if (running && !pinned) setSel(running); }, [running, pinned]);
  React.useEffect(() => { if (!d?.building) setPinned(false); }, [d?.building]);
  // A run that stopped at a gate: bring that stage forward.
  const gateStage = !d?.building && d?.run_state?.state === "gate" ? d.run_state.stage ?? null : null;
  React.useEffect(() => { if (gateStage) setSel(gateStage); }, [gateStage]);

  async function control(action: "stop" | "resume" | "cancel" | "override") {
    if (!campaignId) return;
    setActing(action);
    try {
      const r = await api.post<{ ok: boolean; message: string }>("/api/builder/control", { campaignId, action });
      if (r.ok) toast.success(r.message); else toast.error(r.message);
      setFast(true);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setActing(null);
      setConfirmOverride(false);
      setConfirmCancel(false);
    }
  }
  async function run(o: { only?: string; from?: string } = {}) {
    if (!campaignId) return;
    setStarting(true);
    try {
      await api.post("/api/builder", { campaignId, ...o });
      setFast(true);
      setPinned(!!o.only);
      if (o.only || o.from) setSel(o.only ?? o.from ?? null);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setStarting(false);
    }
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Workflow} accent="var(--m-builder)" title="Run the audit" /><NoCampaign what="the audit run" /></>;

  const waiting = !d?.building && (d?.run_state?.state === "stopped" || d?.run_state?.state === "gate");
  const anyDone = !!d?.agents.some((a) => a.status === "done");

  return (
    <div>
      <PageHeader icon={Workflow} accent="var(--m-builder)" title="Run the audit"
        description="A fixed pipeline of eleven stages, S0 to S10, always in the same order. Stages that do not read each other run side by side, and each one ends with a gate: a hard gate that fails stops the run with a named reason instead of carrying a bad number forward. Step 3 of 3."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          {d?.building && <Button variant="outline" onClick={() => control("stop")} loading={acting === "stop"}><Square /> Stop</Button>}
          {!d?.building && d?.run_state?.state === "stopped" && <Button variant="brand" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>}
          {(d?.building || waiting) && <Button variant="destructive" onClick={() => setConfirmCancel(true)} loading={acting === "cancel"}><XCircle /> Cancel run</Button>}
          {!waiting && <Button variant="brand" onClick={() => run()} loading={starting || !!d?.building} disabled={!d}>{d?.building ? "Running…" : anyDone ? <><RotateCw /> Run the whole audit again</> : <><PlayCircle /> Run the audit</>}</Button>}
        </>} />

      <Async state={state} loading={<LoadingBlock rows={8} />}>{(s) => {
        const active = s.agents.find((a) => a.key === sel) ?? s.agents.find((a) => a.status === "running") ?? s.agents.find((a) => a.status === "gate_failed") ?? s.agents.find((a) => a.has_output) ?? s.agents[0];
        const done = s.agents.filter((a) => a.status === "done").length;
        const gates = s.agents.reduce((m, a) => { const g = gateState(a.gate_result); m[g] = (m[g] ?? 0) + 1; return m; }, {} as Partial<Record<GateState, number>>);
        const ms = s.agents.reduce((t, a) => t + (a.ms ?? 0), 0);
        const stageCost = s.agents.reduce((t, a) => t + (a.cost_usd ?? 0), 0);
        const ready = s.connections.filter((c) => c.status === "ready").length;
        const noKeys = !s.llm.openrouter && !s.llm.anthropic;
        const codeOf = Object.fromEntries(s.agents.map((a) => [a.key, a.code]));
        const rs = s.run_state;
        const gStage = rs?.state === "gate" ? s.agents.find((a) => a.key === rs.stage) ?? null : null;
        const gGate = rs?.gate ?? gStage?.gate_result ?? null;
        const reportDone = s.agents.find((a) => a.key === "report")?.status === "done";
        const left = rs?.remaining?.length ?? 0;
        const spentShown = s.building ? s.live?.ledger?.spent ?? null : s.last_run?.finished_at ? s.last_run.spent_usd ?? null : null;

        return (
          <div className="space-y-5">
            {(s.llm.off || noKeys) && (
              <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p>
                  {s.llm.off ? <><b>Model calls are switched off.</b> Every stage still computes its figures; documents are written from the computed numbers alone.</>
                    : <><b>No model key is configured.</b> Every index, verdict and the plan are still computed, but the summary, the why and the plan are written from templates. Add an Anthropic or OpenRouter key in <Link className="font-semibold underline" href="/settings">Settings</Link>.</>}
                </p>
              </div>
            )}

            {!s.building && rs?.state === "gate" && (
              <div role="alert" className="overflow-hidden rounded-2xl border-2 border-destructive/50 bg-destructive/5 shadow-lg shadow-destructive/10">
                <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-start">
                  <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-destructive text-white"><ShieldX className="size-6" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-destructive">The run stopped at a gate</p>
                    <h2 className="mt-0.5 font-display text-lg font-bold sm:text-xl">{gStage ? `${gStage.code} · ${gStage.label}` : rs.stage ?? "A stage"}</h2>
                    <p className="mt-1 text-sm"><b>Gate:</b> {gGate?.name ?? gStage?.gate ?? "not recorded"}</p>
                    <p className="mt-1 text-sm leading-relaxed"><b>Reason:</b> {gGate?.reason || gStage?.error || "The gate did not record a reason — open the stage's work log."}</p>
                    <p className="mt-2 text-xs text-muted-foreground">{left} later stage{left === 1 ? " is" : "s are"} blocked until this is settled. Everything that already finished is kept. Fix the cause (the brief, a connection, the data) and run again — or override the gate and carry the result forward as it is.</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col">
                    <Button variant="brand" onClick={() => control("resume")} loading={acting === "resume"}><RotateCw /> Fix and run again</Button>
                    <Button variant="outline" className="border-destructive/50 text-destructive hover:bg-destructive/10" onClick={() => setConfirmOverride(true)} disabled={!!acting}><ShieldX /> Override and continue</Button>
                  </div>
                </div>
              </div>
            )}

            {!s.building && rs?.state === "stopped" && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <PauseCircle className="size-5 shrink-0 text-amber-500" />
                <p className="min-w-0 flex-1"><b>{rs.reason === "error" ? `This run stopped because ${s.agents.find((x) => x.key === rs.stage)?.code ?? "a stage"} failed.` : `This run is stopped${rs.reason === "restart" ? " (the server was restarted while it was running)" : ""}.`}</b> {left} stage{left === 1 ? "" : "s"} still to run{rs.reason === "error" ? ", starting with the one that failed — open it below to read why" : ""}. Everything already finished is kept. Resume carries on from here; Cancel run drops what is left.</p>
                <Button variant="brand" size="sm" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmCancel(true)}>Cancel run</Button>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { icon: Workflow, color: "var(--m-builder)", label: "Stages finished", value: `${done} of ${s.agents.length}`, sub: s.building ? `${s.running.length} running now` : done === s.agents.length ? "complete" : done ? "partly run" : "not run" },
                { icon: ShieldCheck, color: gates.failed ? "var(--c7)" : "var(--c5)", label: "Gates", value: `${gates.passed ?? 0} passed`, sub: [gates.flagged ? `${gates.flagged} flagged` : "", gates.failed ? `${gates.failed} failed` : "", gates.overridden ? `${gates.overridden} overridden` : "", gates.pending ? `${gates.pending} not checked` : ""].filter(Boolean).join(" · ") || "every gate passed" },
                { icon: Clock, color: "var(--c3)", label: "Stage time", value: ms ? secs(ms) : "—", sub: ms ? "sum of stage run times" : "nothing has run" },
                { icon: Coins, color: "var(--c4)", label: s.building ? "Spent so far" : "Last run cost", value: spentShown != null ? usd(spentShown, 3) : "—", sub: spentShown != null ? `cap ${usd(s.budget.usd)}${s.last_run?.partial && !s.building ? " · partial" : ""}${stageCost ? ` · stages report ${usd(stageCost, 3)}` : ""}` : "no run has finished" },
              ].map((k) => (
                <Card key={k.label}><CardContent className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
                </CardContent></Card>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-card p-4 text-sm">
              <Database className="size-5 shrink-0 text-[var(--m-connect)]" />
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                <b className="text-foreground">{s.campaign.is_demo ? "Demo data" : `${ready} of ${s.connections.length} accounts ready`}</b> · <span className="tabular">{fmtInt(s.data.ads)}</span> ad rows · <span className="tabular">{fmtInt(s.data.ga4)}</span> GA4 rows · <span className="tabular">{fmtInt(s.data.gsc)}</span> Search Console rows · <span className="tabular">{fmtInt(s.data.leads)}</span> CRM leads · {s.data.docs} brief document{s.data.docs === 1 ? "" : "s"}
                {s.data.cells > 0 && <> · <span className="tabular">{fmtInt(s.data.cells)}</span> figures in the numbers register</>}
              </p>
              <Button asChild variant="outline" size="sm"><Link href={`/connect?c=${s.campaign.id}`}><PlugZap /> Connect accounts</Link></Button>
            </div>
            {!s.campaign.is_demo && s.data.ads === 0 && (
              <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p><b>No ad-account rows have been pulled for this brand.</b> The ingest stage (S2) has a hard gate — at least one paid platform must have spend inside the audit window — so a run will stop there until an ad account is connected and pulled.</p>
              </div>
            )}

            <GovernorPanel s={s} onChanged={state.reload} />

            <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
              <nav aria-label="Stages" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:flex-col lg:gap-1 lg:self-start lg:overflow-y-auto lg:overflow-x-visible lg:pb-0 lg:pr-1 scrollbar-thin">
                {s.agents.map((a, i) => {
                  const Icon = STAGE_ICON[a.key] ?? Workflow;
                  const on = a.key === active.key;
                  const c = colorOf(a);
                  const head = i === 0 || s.agents[i - 1].group !== a.group;
                  const g = gateState(a.gate_result);
                  return (
                    <React.Fragment key={a.key}>
                      {head && <p className="hidden px-1 pt-2 text-[10px] font-bold uppercase tracking-wider lg:block" style={{ color: c }}>{a.group}</p>}
                      <button onClick={() => { setSel(a.key); setPinned(true); }} aria-current={on}
                        className={cn("relative flex min-w-[220px] items-center gap-2.5 rounded-xl border bg-card px-2.5 py-2 text-left transition lg:min-w-0", on ? "shadow-md" : "hover:bg-muted/60", (a.status === "idle" || a.status === "blocked") && !on && "opacity-75")}
                        style={on ? { borderColor: c, boxShadow: `0 0 0 1px ${c}, 0 8px 24px -12px ${c}` } : undefined}>
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${c} ${on ? 100 : 15}%, transparent)`, color: on ? "white" : c }}><Icon className="size-4" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold"><span className="mr-1.5 font-mono text-[11px] text-muted-foreground">{a.code}</span>{a.label}</span>
                          <span className="flex items-center gap-1.5 truncate text-[11px] text-muted-foreground"><span className={cn("size-1.5 shrink-0 rounded-full", GATE_DOT[g])} title={`Gate: ${g}`} /><span className="truncate">{subline(a)}</span></span>
                        </span>
                        <StatusIcon s={a.status} className="size-[18px] shrink-0" />
                      </button>
                    </React.Fragment>
                  );
                })}
                {reportDone && <Button asChild variant="brand" className="mt-2 shrink-0"><Link href={`/plan?c=${s.campaign.id}`}>Open the plan & reports <ArrowRight /></Link></Button>}
              </nav>
              <StagePane agent={active} campaignId={s.campaign.id} building={s.building} onRun={run} codeOf={codeOf} />
            </div>

            {done > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-muted-foreground">Read the results:</span>
                {RESULT_PAGES.map((p) => <Link key={p.href} href={`${p.href}?c=${s.campaign.id}`} className="rounded-lg border bg-card px-2.5 py-1 font-semibold hover:bg-muted">{p.label}</Link>)}
              </div>
            )}
            <p className="text-xs text-muted-foreground">{s.campaign.competitors?.length ?? 0} competitor{(s.campaign.competitors?.length ?? 0) === 1 ? "" : "s"} in the brief · {s.data.docs} brief document{s.data.docs === 1 ? "" : "s"}. The app only recommends — it never changes an ad account, a website, an audience or a budget.</p>

            <Dialog open={confirmOverride} onOpenChange={setConfirmOverride}>
              <DialogContent title="Override this gate and continue?" description={gStage ? `${gStage.code} · ${gStage.label}` : undefined}>
                <div className="space-y-4">
                  {gStage && <GateCard name={gStage.gate} gate={gGate} status={gStage.status} />}
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                    <p className="font-semibold">The override is printed in the report.</p>
                    <p className="mt-1 text-[13px] text-muted-foreground">It is recorded with your name and the time, and the report lists this gate as overridden. The {left} stage{left === 1 ? "" : "s"} left will run on a result that failed its check — the numbers they produce carry that forward. If the cause can be fixed, fix it and run again instead.</p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => setConfirmOverride(false)}>Go back</Button>
                    <Button variant="destructive" onClick={() => control("override")} loading={acting === "override"}><ShieldX /> Override and continue</Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>

            <Dialog open={confirmCancel} onOpenChange={setConfirmCancel}>
              <DialogContent title="Cancel the whole run?">
                <div className="space-y-4">
                  <p className="text-sm text-muted-foreground">Stages that have not finished go back to their previous result, or to “not run” if they never finished. Stages that already finished in this run keep their new result. What has been spent stays spent.</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => setConfirmCancel(false)}>Keep the run</Button>
                    <Button variant="destructive" onClick={() => control("cancel")} loading={acting === "cancel"}><XCircle /> Cancel run</Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        );
      }}</Async>
    </div>
  );
}
