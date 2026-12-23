"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowRight, BarChart3, Building2, CheckCircle2, ChevronRight, CircleDashed, Clock, Coins, Cpu, Download, FileSpreadsheet, FileText, Gauge, History, KeyRound, Loader2, Megaphone,
  MinusCircle, Package, PauseCircle, PenLine, PlayCircle, PlugZap, RotateCw, ScrollText, SearchCheck, Share2, SpellCheck, Square, Swords, Target, UserCheck, Workflow, XCircle, Zap,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, ErrorState, LoadingBlock, Skeleton } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { AgentView, hasAgentView } from "@/components/agents";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn } from "@/lib/utils";

type Status = "idle" | "queued" | "running" | "done" | "error" | "skipped" | "stopped";
type LogLine = { at: string; msg: string };
type Agent = {
  key: string; n: number; in_scope: boolean; label: string; blurb: string; engine: string; group: string; deps: string[]; kinds?: string[]; house_route: { provider: string; model: string };
  status: string; started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null;
  error: string | null; log: LogLine[]; has_output: boolean;
};
type State = {
  campaign: { id: string; name: string; brand: string; outputs_count: number; keyword_seeds?: unknown[]; is_demo?: boolean };
  kind: { key: string; label: string; unit: string; writer: string };
  run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null;
  building: boolean; running: string[]; llm: { off?: boolean; openrouter: boolean; anthropic: boolean };
  data: { ga4: number; gsc: number; docs: number; keyword_files: number; outputs: number; passed: number };
  connections: { key: string; label: string; status: string; route: string }[]; agents: Agent[];
};
type Detail = { agent: string; status: string; output: Record<string, unknown> | null; markdown: string | null; mode?: string | null; model?: string | null; provider?: string | null; finished_at?: string | null; error?: string | null; log: LogLine[] | null };
type RunOpts = { only?: string; from?: string; fresh?: boolean };

/** The four stages, in the order the chain runs (mirrors AGENT_META.group on the server). */
const GROUPS: { name: string; color: string; what: string }[] = [
  { name: "Understand", color: "var(--c6)", what: "The brand, its past content, the objective and what the algorithms reward" },
  { name: "Plan", color: "var(--c1)", what: "Keywords, competitors, SEO requirements and products for each output" },
  { name: "Write", color: "var(--c2)", what: "The writing agent for this kind of content writes every output" },
  { name: "Refine & gate", color: "var(--c5)", what: "The AI check gate, grammar and the final score" },
];
const ICON: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  brand: Building2, past: History, objective: Target, algorithms: Cpu, keywords: KeyRound, competitors: Swords, seo: SearchCheck, products: Package,
  writer: PenLine, social: Share2, copywriter: Megaphone, humanpro: UserCheck, grammar: SpellCheck, score: Gauge,
};
const nf = (v: number) => v.toLocaleString("en-IN");
const secs = (ms: number | null) => (ms == null ? "—" : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const plural = (n: number, one: string, many = `${one}s`) => `${nf(n)} ${n === 1 ? one : many}`;
/** An agent that does not apply to this kind of content shows as skipped, whatever an older run left behind. */
const statusOf = (a: Agent): Status => (!a.in_scope ? "skipped" : (["idle", "queued", "running", "done", "error", "skipped", "stopped"] as Status[]).includes(a.status as Status) ? (a.status as Status) : "idle");

function StatusBadge({ s }: { s: Status }) {
  if (s === "running") return <Badge variant="info"><Loader2 className="animate-spin" /> Running</Badge>;
  if (s === "done") return <Badge variant="success"><CheckCircle2 /> Done</Badge>;
  if (s === "error") return <Badge variant="danger"><XCircle /> Failed</Badge>;
  if (s === "queued") return <Badge variant="warning"><Clock /> Queued</Badge>;
  if (s === "skipped") return <Badge variant="muted"><MinusCircle /> Not needed for this kind of content</Badge>;
  if (s === "stopped") return <Badge variant="warning"><PauseCircle /> Stopped</Badge>;
  return <Badge variant="outline"><CircleDashed /> Not run</Badge>;
}

function WorkLog({ log, running, className }: { log: LogLine[]; running: boolean; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (running && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [log.length, running]);
  return (
    <div ref={ref} className={cn("overflow-y-auto rounded-xl bg-[#0b0b16] p-3 font-mono text-[12px] leading-relaxed text-slate-300 scrollbar-thin", className)} aria-live={running ? "polite" : undefined}>
      {log.length === 0 && <p className="text-slate-500">Nothing logged yet.</p>}
      {log.map((l, i) => {
        const t = new Date(l.at);
        return (
          <p key={i} className={cn("break-words", /fail|error|couldn't|could not|blocked/i.test(l.msg) && "text-rose-300", /^Model |Finished|passed/.test(l.msg) && "text-emerald-300")}>
            {!Number.isNaN(t.getTime()) && <span className="mr-2 text-slate-600">{t.toLocaleTimeString("en-IN", { hour12: false })}</span>}{l.msg}
          </p>
        );
      })}
      {running && <p className="mt-1 text-sky-300"><span className="pulse-dot mr-2 inline-block size-1.5 rounded-full bg-sky-300" />working…</p>}
    </div>
  );
}

function AgentCard({ agent, color, busy, onRun, onOpen, onControl, acting }: { agent: Agent; color: string; busy: boolean; onRun: (o: RunOpts) => void; onOpen: () => void; onControl: (action: "stop" | "resume" | "cancel", agent: string, label: string) => void; acting: string | null }) {
  const s = statusOf(agent);
  const Icon = ICON[agent.key] ?? Workflow;
  const canOpen = agent.has_output || s === "error";
  const ran = s === "done" || s === "error";
  const off = busy || !agent.in_scope;
  return (
    <Card className={cn("glow-card flex min-w-0 flex-col", s === "skipped" && "opacity-60", s === "running" && "ring-1 ring-primary/40")} style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <span className="relative grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}>
            <Icon className="size-5" />
            <span className="absolute -left-1.5 -top-1.5 grid size-5 place-items-center rounded-full border bg-card text-[10px] font-bold text-foreground tabular">{agent.n}</span>
          </span>
          <div className="min-w-0 flex-1">
            {canOpen ? (
              <button type="button" onClick={onOpen} className="group flex max-w-full cursor-pointer items-center gap-1 text-left font-display text-[15px] font-bold leading-tight hover:underline" title="Open this agent's result">
                <span className="min-w-0 break-words">{agent.label}</span><ChevronRight className="size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" />
              </button>
            ) : <h3 className="break-words font-display text-[15px] font-bold leading-tight">{agent.label}</h3>}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <StatusBadge s={s} />
              {s === "done" && agent.mode && <Badge variant={agent.mode === "llm" ? "brand" : "muted"}>{agent.mode === "llm" ? "model + code" : "code only"}</Badge>}
            </div>
          </div>
        </div>

        <p className="text-sm leading-relaxed text-muted-foreground">{agent.blurb}</p>

        <div className="space-y-1 text-xs text-muted-foreground">
          <p className="flex items-start gap-1.5"><Workflow className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{agent.engine}</span></p>
          <p className="flex items-start gap-1.5"><Cpu className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-all">House model: {agent.house_route.model} <span className="opacity-70">({agent.house_route.provider})</span></span></p>
        </div>

        {ran && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            {agent.model && <span className="inline-flex min-w-0 items-center gap-1.5"><Cpu className="size-3.5 shrink-0" /><span className="break-all">Used {agent.model}</span></span>}
            {(agent.tokens_in > 0 || agent.tokens_out > 0) && <span className="inline-flex items-center gap-1.5 tabular"><Zap className="size-3.5" />{nf(agent.tokens_in)} in → {nf(agent.tokens_out)} out</span>}
            {agent.cost_usd != null && <span className="inline-flex items-center gap-1.5 tabular"><Coins className="size-3.5" />${agent.cost_usd.toFixed(4)}</span>}
            {agent.ms != null && <span className="inline-flex items-center gap-1.5 tabular"><Clock className="size-3.5" />{secs(agent.ms)}</span>}
            {!agent.model && !agent.tokens_in && !agent.tokens_out && agent.cost_usd == null && agent.ms == null && <span>No model was called.</span>}
          </div>
        )}

        {s === "error" && <p role="alert" className="break-words rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive">{agent.error ?? "This agent failed. Open it to read the work log."}</p>}
        {s === "stopped" && <p className="text-xs text-muted-foreground">Stopped. Resume runs it again; Cancel puts it back to its last finished result.</p>}
        {s === "running" && <WorkLog log={agent.log.slice(-8)} running className="h-36" />}

        <div className="mt-auto flex flex-wrap gap-2 pt-1">
          <Button variant="outline" size="sm" disabled={off} onClick={() => onRun({ only: agent.key })} title={agent.in_scope ? "Run only this agent, on what the agents before it already found" : "Not needed for this kind of content"}><RotateCw /> Run this agent</Button>
          <Button variant="outline" size="sm" disabled={off} onClick={() => onRun({ from: agent.key })} title={agent.in_scope ? "Run this agent again, then every agent that reads it" : "Not needed for this kind of content"}><PlayCircle /> Run from here</Button>
          {canOpen && <Button variant="ghost" size="sm" className="ml-auto" onClick={onOpen}>{agent.has_output ? "Open result" : "Open log"} <ArrowRight /></Button>}
        </div>
        <div className="flex flex-wrap gap-2 border-t pt-3" role="group" aria-label={`Control ${agent.label}`}>
          <Button variant="outline" size="sm" disabled={!agent.in_scope || !(s === "running" || s === "queued")} loading={acting === `stop:${agent.key}`} onClick={() => onControl("stop", agent.key, agent.label)}
            title={s === "running" ? "End this agent now. Agents that need it wait; the others carry on." : s === "queued" ? "Hold this agent so it does not start. Agents that need it wait." : "Only an agent that is running or queued can be stopped"}><Square /> Stop</Button>
          <Button variant="outline" size="sm" disabled={!agent.in_scope || s !== "stopped"} loading={acting === `resume:${agent.key}`} onClick={() => onControl("resume", agent.key, agent.label)}
            title={s === "stopped" ? "Run this agent again, with the agents that were waiting for it" : "Only a stopped agent can be resumed"}><PlayCircle /> Resume</Button>
          <Button variant="outline" size="sm" className="text-destructive" disabled={!agent.in_scope || !(s === "running" || s === "queued" || s === "stopped")} loading={acting === `cancel:${agent.key}`} onClick={() => onControl("cancel", agent.key, agent.label)}
            title={s === "running" || s === "queued" || s === "stopped" ? "Take this agent out of the run. It goes back to its last finished result, or to not run." : "Only an agent that is running, queued or stopped can be cancelled"}><XCircle /> Cancel</Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** One agent's result: its structured findings, the report it wrote and its full work log. */
function AgentResult({ agent, campaignId }: { agent: Agent; campaignId: string }) {
  const s = statusOf(agent);
  // Fetch again whenever the agent finishes a run.
  const detail = useApi<Detail>(`/api/builder/${agent.key}?c=${campaignId}&v=${encodeURIComponent(agent.finished_at ?? "")}`);
  const [tab, setTab] = React.useState(s === "running" || s === "error" ? "log" : "findings");
  const Icon = ICON[agent.key] ?? Workflow;
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge s={s} />
        {s === "done" && agent.mode && <Badge variant={agent.mode === "llm" ? "brand" : "muted"}>{agent.mode === "llm" ? "model + code" : "code only"}</Badge>}
        {agent.model && <Badge variant="outline"><Cpu /> {agent.model}</Badge>}
        {agent.ms != null && <Badge variant="outline"><Clock /> {secs(agent.ms)}</Badge>}
        {agent.cost_usd != null && <Badge variant="outline"><Coins /> ${agent.cost_usd.toFixed(4)}</Badge>}
      </div>
      {s === "error" && <ErrorState className="mb-4" compact error={agent.error ?? "This agent failed."} />}
      {s === "running" && agent.has_output && <p className="mb-4 rounded-xl border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">This agent is running again. What you see under Findings and Report is from its previous run.</p>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="findings"><BarChart3 /> Findings</TabsTrigger>
          <TabsTrigger value="report"><FileText /> Report</TabsTrigger>
          <TabsTrigger value="log"><ScrollText /> Work log</TabsTrigger>
        </TabsList>
        <TabsContent value="findings">
          <Async state={detail} loading={<div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /></div>}>
            {(d) => hasAgentView(agent.key, d.output)
              ? <AgentView agent={agent.key} output={d.output} campaignId={campaignId} />
              : <EmptyState icon={Icon} title={s === "running" ? "Working on it" : d.markdown ? "No structured findings for this run" : "No findings yet"} body={s === "running" ? "Follow progress in the work log." : d.markdown ? "What the agent wrote is under Report." : s === "error" ? "The agent failed before it stored anything. The work log shows how far it got." : "Run this agent to produce its findings."} />}
          </Async>
        </TabsContent>
        <TabsContent value="report">
          <Async state={detail} loading={<LoadingBlock rows={6} />}>
            {(d) => d.markdown ? <div className="rounded-2xl border p-5 sm:p-7"><Markdown>{d.markdown}</Markdown></div> : <EmptyState icon={FileText} title="No report yet" body="The agent writes its report when it finishes." />}
          </Async>
        </TabsContent>
        <TabsContent value="log">
          <Async state={detail} loading={<Skeleton className="h-64" />}>
            {(d) => <WorkLog log={s === "running" ? agent.log : Array.isArray(d.log) && d.log.length ? d.log : agent.log} running={s === "running"} className="max-h-[55dvh] min-h-40" />}
          </Async>
          {s === "running" && <p className="mt-2 text-xs text-muted-foreground">Showing the latest lines while the agent works. The full log is here once it finishes.</p>}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <Card className="min-w-0"><CardContent className="flex items-center gap-3 p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 15%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="truncate font-display text-lg font-bold tabular">{value}</p><p className="text-[11px] leading-snug text-muted-foreground">{sub}</p></div>
    </CardContent></Card>
  );
}

function BuilderPage() {
  const { campaign, campaignId, campaigns, loading, error, reload, withC } = useCampaign();
  // Poll quickly while the builder runs, and for a few seconds after a start/stop request until the server reports it.
  const [kick, setKick] = React.useState(false);
  const [pollMs, setPollMs] = React.useState(20000);
  const state = useApi<State>(campaignId ? `/api/builder?c=${campaignId}` : null, { poll: pollMs });
  const d = state.data;
  const building = !!d?.building;
  const want = building || kick ? 2000 : 20000;
  if (want !== pollMs) setPollMs(want);
  const kickTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const setFast = React.useCallback((on: true) => {
    if (!on) return;
    setKick(true);
    if (kickTimer.current) clearTimeout(kickTimer.current);
    kickTimer.current = setTimeout(() => setKick(false), 12000);
  }, []);
  React.useEffect(() => () => { if (kickTimer.current) clearTimeout(kickTimer.current); }, []);
  const [open, setOpen] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);
  const [acting, setActing] = React.useState<string | null>(null);

  const fail = (e: unknown) => { const x = e as ApiClientError; toast.error(x.message || "The request failed", { description: x.hint }); };

  async function run(o: RunOpts = {}) {
    if (!campaignId || starting) return;
    setStarting(true);
    try {
      await api.post("/api/builder", { campaignId, ...o });
      const a = d?.agents.find((x) => x.key === (o.only ?? o.from));
      toast.success(o.fresh ? "Running every agent afresh" : o.only ? `Running ${a?.label ?? "the agent"}` : o.from ? `Running from ${a?.label ?? "that agent"} onwards` : "The builder has started");
      setFast(true);
      state.reload();
    } catch (e) {
      const x = e as ApiClientError;
      if (x.status === 409) { toast.info(x.message || "The builder is already running for this brief", { description: x.hint }); setFast(true); state.reload(); }
      else fail(e);
    } finally {
      setStarting(false);
    }
  }
  async function control(action: "stop" | "resume" | "cancel", agent?: string, label?: string) {
    if (!campaignId || acting) return;
    if (action === "cancel" && !window.confirm(agent ? `Cancel ${label}? It goes back to its last finished result, or to not run. The other agents are not touched.` : "Cancel the whole run? Agents that have already finished keep their results. The agents still to run are dropped.")) return;
    setActing(agent ? `${action}:${agent}` : action);
    try {
      const r = await api.post<{ ok: boolean; message: string }>("/api/builder/control", agent ? { campaignId, action, agent } : { campaignId, action });
      if (r.ok) toast.success(r.message); else toast.info(r.message);
      setFast(true);
      state.reload();
    } catch (e) {
      fail(e);
    } finally {
      setActing(null);
    }
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Workflow} accent="var(--m-builder)" title="Content builder" /><NoCampaign what="the content builder" /></>;

  const stopped = !building && d?.run_state?.state === "stopped";
  const left = d?.run_state?.remaining?.length ?? 0;
  const anyDone = !!d?.agents.some((a) => a.status === "done");
  const opened = d?.agents.find((a) => a.key === open) ?? null;

  return (
    <div>
      <PageHeader icon={Workflow} accent="var(--m-builder)" title="Content builder"
        description="Fourteen agents study the brand and its category, plan each output, write it, then pass every output through the AI check gate, the grammar check and the final score."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          {building && <Button variant="outline" onClick={() => control("stop")} loading={acting === "stop"}><Square /> Stop</Button>}
          {stopped && <Button variant="brand" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume ({plural(left, "agent")} left)</Button>}
          {(building || stopped) && <Button variant="destructive" onClick={() => control("cancel")} loading={acting === "cancel"}><XCircle /> Cancel run</Button>}
          {!stopped && !building && anyDone && <Button variant="outline" onClick={() => run({ fresh: true })} disabled={!d || starting} title="Run every agent again from scratch, including research steps whose inputs have not changed">Refresh everything</Button>}
          {!stopped && <Button variant="brand" onClick={() => run()} loading={starting || building} disabled={!d}>{building ? "Running…" : <><PlayCircle /> {anyDone ? "Run all agents again" : "Run all agents"}</>}</Button>}
        </>} />

      <Async state={state} loading={<div className="space-y-5"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[84px] rounded-2xl" />)}</div><div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}</div></div>}>{(s) => {
        const inScope = s.agents.filter((a) => a.in_scope);
        const done = inScope.filter((a) => a.status === "done").length;
        const cost = s.agents.reduce((t, a) => t + (a.cost_usd ?? 0), 0);
        const ms = s.agents.reduce((t, a) => t + (a.ms ?? 0), 0);
        const noKeys = !s.llm.openrouter && !s.llm.anthropic;
        const score = s.agents.find((a) => a.key === "score");
        const wanted = s.campaign.outputs_count ?? 0;
        const seeds = Array.isArray(s.campaign.keyword_seeds) ? s.campaign.keyword_seeds.length : 0;
        const busy = s.building || starting;
        return (
          <div className="space-y-5">
            {noKeys ? (
              <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p className="min-w-0 flex-1"><b>No model key is saved.</b> The research agents will report measurements only and the writing agents cannot run. Add an Anthropic or OpenRouter key in <Link className="font-semibold underline" href="/settings">Settings → Keys</Link>.</p>
                <Button asChild variant="outline" size="sm"><Link href="/settings"><KeyRound /> Add a key</Link></Button>
              </div>
            ) : s.llm.off ? (
              <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p><b>Model calls are switched off on this server.</b> The research agents will report measurements only and the writing agents cannot run.</p>
              </div>
            ) : null}

            {stopped && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <PauseCircle className="size-5 shrink-0 text-amber-500" />
                <p className="min-w-0 flex-1"><b>This run is stopped{s.run_state?.reason === "restart" ? " (the server was restarted while it was running)" : ""}.</b> {plural(left, "agent")} still to run. Everything already finished is kept. Resume carries on from here; Cancel run drops what is left.</p>
                <Button variant="brand" size="sm" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>
                <Button variant="outline" size="sm" onClick={() => control("cancel")} loading={acting === "cancel"}>Cancel run</Button>
              </div>
            )}

            {score?.status === "done" && !s.building && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm">
                <Gauge className="size-5 shrink-0 text-emerald-500" />
                <p className="min-w-0 flex-1"><b>The outputs are scored.</b> {s.data.passed} of {plural(s.data.outputs, "output")} passed the final gate. Read each one with its score, or download them.</p>
                <Button asChild variant="brand" size="sm"><Link href={withC("/score")}><Gauge /> Content score <ArrowRight /></Link></Button>
                <Button asChild variant="outline" size="sm"><Link href={withC("/downloads")}><Download /> Downloads</Link></Button>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <Tile icon={PenLine} color="var(--m-builder)" label="Content wanted" value={s.kind.label} sub={`${nf(wanted)} × ${s.kind.unit}`} />
              <Tile icon={Gauge} color="var(--c5)" label="Outputs written / passed" value={`${nf(s.data.outputs)} / ${nf(s.data.passed)}`} sub={s.data.outputs ? `of ${nf(wanted)} wanted · passed means through the final gate` : "nothing written yet"} />
              <Tile icon={FileSpreadsheet} color="var(--c1)" label="Keyword files" value={nf(s.data.keyword_files)} sub={`${seeds ? `${plural(seeds, "keyword")} typed in the brief` : "no keyword typed in the brief"} · ${plural(s.data.docs, "brief or brand document")}`} />
              <Tile icon={PlugZap} color="var(--m-connect)" label="Search Console / GA4 rows" value={`${s.data.gsc ? nf(s.data.gsc) : "—"} / ${s.data.ga4 ? nf(s.data.ga4) : "—"}`}
                sub={s.data.gsc && s.data.ga4 ? "read by the past-content and keyword agents" : <>{!s.data.gsc && !s.data.ga4 ? "Not connected" : !s.data.gsc ? "Search Console not connected" : "GA4 not connected"} — optional. <Link className="font-semibold underline" href={withC("/connect")}>Connect</Link></>} />
              <Tile icon={KeyRound} color={noKeys ? "var(--c7)" : "var(--c3)"} label="Model keys" value={noKeys ? "None saved" : [s.llm.anthropic && "Anthropic", s.llm.openrouter && "OpenRouter"].filter(Boolean).join(" + ")}
                sub={noKeys ? <Link className="font-semibold underline" href="/settings">Add one in Settings → Keys</Link> : <>{!s.llm.anthropic ? "No Anthropic key saved" : !s.llm.openrouter ? "No OpenRouter key saved" : "Both keys saved"} · <Link className="underline" href="/settings">Settings</Link></>} />
            </div>

            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><Workflow className="size-3.5" />{done} of {plural(inScope.length, "agent")} finished{s.agents.length > inScope.length ? ` · ${s.agents.length - inScope.length} not needed for ${s.kind.label.toLowerCase()}` : ""}</span>
              {s.building && <span className="inline-flex items-center gap-1.5 text-foreground"><Loader2 className="size-3.5 animate-spin text-primary" />{s.running.length ? `Running now: ${s.running.map((k) => s.agents.find((a) => a.key === k)?.label ?? k).join(", ")}` : "Starting…"}</span>}
              {ms > 0 && <span className="inline-flex items-center gap-1.5 tabular"><Clock className="size-3.5" />{secs(ms)} of agent time</span>}
              {cost > 0 && <span className="inline-flex items-center gap-1.5 tabular"><Coins className="size-3.5" />${cost.toFixed(3)} model cost, as the providers reported it</span>}
            </p>

            {s.agents.length === 0 ? <EmptyState icon={Workflow} title="No agents to show" body="The server returned no agents for this brief." /> : GROUPS.map((g, gi) => {
              const list = s.agents.filter((a) => a.group === g.name);
              if (!list.length) return null;
              return (
                <section key={g.name} aria-label={g.name} className="animate-fade-up">
                  <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold text-white tabular" style={{ background: g.color }}>{gi + 1}</span>
                    <h2 className="font-display text-lg font-bold" style={{ color: g.color }}>{g.name}</h2>
                    <p className="min-w-0 text-sm text-muted-foreground">{g.what}</p>
                    {gi < GROUPS.length - 1 && <ArrowRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden />}
                  </div>
                  <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {list.map((a) => <AgentCard key={a.key} agent={a} color={g.color} busy={busy} onRun={run} onOpen={() => setOpen(a.key)} onControl={control} acting={acting} />)}
                  </div>
                </section>
              );
            })}
            {/* An agent in a group this page does not know still gets a card. */}
            {s.agents.some((a) => !GROUPS.some((g) => g.name === a.group)) && (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {s.agents.filter((a) => !GROUPS.some((g) => g.name === a.group)).map((a) => <AgentCard key={a.key} agent={a} color="var(--c8)" busy={busy} onRun={run} onOpen={() => setOpen(a.key)} onControl={control} acting={acting} />)}
              </div>
            )}

            <p className="text-xs text-muted-foreground">Stop, Resume and Cancel on a card act on that agent alone; the buttons at the top act on the whole run. Run this agent re-runs one agent on what the agents before it already found. Run from here re-runs it and every agent that reads it. Scores are computed in code; no model gives or adjusts a score.</p>
          </div>
        );
      }}</Async>

      {opened && campaignId && (
        <Dialog open onOpenChange={(v) => { if (!v) setOpen(null); }}>
          <DialogContent wide className="max-w-6xl" title={`${opened.n}. ${opened.label}`} description={opened.blurb}>
            <AgentResult key={opened.key} agent={opened} campaignId={campaignId} />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

export default function Page() {
  return <React.Suspense fallback={<LoadingBlock rows={6} />}><BuilderPage /></React.Suspense>;
}
