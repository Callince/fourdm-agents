"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowRight, BarChart3, Building2, CheckCircle2, CircleDashed, Clock, Coins, Cpu, FileText, Filter, History, Loader2, PlayCircle, PlugZap, RotateCw, ScrollText, Swords, Table2, Target, Wallet, Workflow, XCircle, Zap,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { AGENT_VIEWS } from "@/components/agents";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn, money } from "@/lib/utils";

type Agent = {
  key: string; label: string; blurb: string; engine: string; house_route: { provider: string; model: string }; status: "idle" | "queued" | "running" | "done" | "error" | "skipped";
  started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null;
  error: string | null; log: { at: string; msg: string }[]; has_output: boolean;
};
type State = {
  campaign: { id: string; name: string; brand: string; budget: { total: number; currency: string }; mediums: unknown[]; is_demo: boolean };
  building: boolean; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; data: { ads: number; ga4: number; gsc: number; docs: number; items: number };
  connections: { key: string; label: string; status: string; route: string }[]; agents: Agent[];
};
type Detail = { status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; model: string | null; error: string | null };

const ICON: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  brand: Building2, past: History, objective: Target, competitors: Swords, budget: Wallet, algorithms: Cpu, benchmarks: BarChart3, architect: Table2, firstparty: Filter,
};
const COLOR: Record<string, string> = {
  brand: "var(--c2)", past: "var(--c6)", objective: "var(--c4)", competitors: "var(--c7)", budget: "var(--c5)", algorithms: "var(--c3)", benchmarks: "var(--c8)", architect: "var(--c1)", firstparty: "var(--c6)",
};
const secs = (ms: number | null) => (ms == null ? "—" : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

function StatusIcon({ s, className }: { s: Agent["status"]; className?: string }) {
  if (s === "running") return <Loader2 className={cn("animate-spin text-primary", className)} />;
  if (s === "done") return <CheckCircle2 className={cn("text-emerald-500", className)} />;
  if (s === "error") return <XCircle className={cn("text-destructive", className)} />;
  if (s === "queued") return <Clock className={cn("text-amber-500", className)} />;
  return <CircleDashed className={cn("text-muted-foreground/60", className)} />;
}

function AgentPane({ agent, campaignId, building, onRun }: { agent: Agent; campaignId: string; building: boolean; onRun: (o: { only?: string; from?: string }) => void }) {
  // Refetch the document whenever this agent finishes a run.
  const detail = useApi<Detail>(agent.has_output || agent.status === "error" ? `/api/builder/${agent.key}?c=${campaignId}&v=${agent.finished_at ?? ""}` : null);
  const View = AGENT_VIEWS[agent.key];
  const Icon = ICON[agent.key];
  const color = COLOR[agent.key];
  const logRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (agent.status === "running" && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [agent.log.length, agent.status]);
  const [tab, setTab] = React.useState("summary");
  React.useEffect(() => { if (agent.status === "running") setTab("log"); else if (agent.status === "done") setTab("summary"); }, [agent.status, agent.key]);

  return (
    <div className="min-w-0 animate-fade-up" key={agent.key}>
      <Card className="glow-card overflow-hidden" style={{ "--glow": color } as React.CSSProperties}>
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-white shadow-lg" style={{ background: color }}><Icon className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-bold">{agent.label}</h2>
              {agent.status === "done" && <Badge variant={agent.mode === "llm" ? "success" : "warning"}>{agent.mode === "llm" ? "Model + computed figures" : "Computed figures only"}</Badge>}
              {agent.status === "running" && <Badge variant="info"><span className="pulse-dot size-1.5 rounded-full bg-current" /> Working</Badge>}
              {agent.status === "error" && <Badge variant="danger">Failed</Badge>}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{agent.blurb}</p>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><Workflow className="size-3.5" />{agent.engine}</span>
              <span className="inline-flex items-center gap-1.5"><Cpu className="size-3.5" />{agent.model ?? agent.house_route.model}</span>
              {agent.ms != null && <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5" />{secs(agent.ms)}</span>}
              {(agent.tokens_in > 0 || agent.tokens_out > 0) && <span className="inline-flex items-center gap-1.5 tabular"><Zap className="size-3.5" />{agent.tokens_in.toLocaleString("en-IN")} → {agent.tokens_out.toLocaleString("en-IN")} tokens</span>}
              {agent.cost_usd != null && <span className="inline-flex items-center gap-1.5 tabular"><Coins className="size-3.5" />${agent.cost_usd.toFixed(4)}</span>}
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" disabled={building} onClick={() => onRun({ only: agent.key })}><RotateCw /> {agent.status === "idle" ? "Run" : "Re-run"}</Button>
            <Button variant="outline" size="sm" disabled={building} onClick={() => onRun({ from: agent.key })} title="Run this agent and every agent after it"><PlayCircle /> From here</Button>
          </div>
        </CardContent>
      </Card>

      {agent.status === "error" && <ErrorState className="mt-4" error={agent.error ?? "This agent failed"} compact />}

      <Tabs value={tab} onValueChange={setTab} className="mt-4">
        <TabsList>
          <TabsTrigger value="summary"><BarChart3 /> Findings</TabsTrigger>
          <TabsTrigger value="doc"><FileText /> Document</TabsTrigger>
          <TabsTrigger value="log"><ScrollText /> Work log{agent.log.length ? ` · ${agent.log.length}` : ""}</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">
          {!agent.has_output ? (
            <EmptyState icon={Icon} title={agent.status === "running" ? "Working on it" : agent.status === "queued" ? "Queued" : "Not run yet"} body={agent.status === "running" ? "Follow progress in the work log." : "Run the builder to produce this agent's findings."} />
          ) : (
            <Async state={detail}>{(d) => (d.output ? <div className="space-y-4">{View ? <View output={d.output} campaignId={campaignId} /> : null}</div> : <EmptyState title="No findings stored" />)}</Async>
          )}
        </TabsContent>
        <TabsContent value="doc">
          {!agent.has_output ? <EmptyState icon={FileText} title="No document yet" /> : (
            <Async state={detail}>{(d) => <Card><CardContent className="p-6 sm:p-8">{d.markdown ? <Markdown>{d.markdown}</Markdown> : <p className="text-sm text-muted-foreground">This agent did not write a document.</p>}</CardContent></Card>}</Async>
          )}
        </TabsContent>
        <TabsContent value="log">
          <Card><CardContent className="p-0">
            <div ref={logRef} className="max-h-[460px] overflow-y-auto rounded-2xl bg-[#0b0b16] p-4 font-mono text-[12px] leading-relaxed text-slate-300 scrollbar-thin">
              {agent.log.length === 0 && <p className="text-slate-500">Nothing logged yet.</p>}
              {agent.log.map((l, i) => (
                <p key={i} className={cn(/fail|error|couldn't|blocked/i.test(l.msg) && "text-rose-300", /^Model |Finished/.test(l.msg) && "text-emerald-300")}>
                  <span className="mr-2 text-slate-600">{new Date(l.at).toLocaleTimeString("en-IN", { hour12: false })}</span>{l.msg}
                </p>
              ))}
              {agent.status === "running" && <p className="mt-1 text-sky-300"><span className="pulse-dot mr-2 inline-block size-1.5 rounded-full bg-sky-300" />working…</p>}
            </div>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function BuilderPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const [fast, setFast] = React.useState(false);
  const state = useApi<State>(campaignId ? `/api/builder?c=${campaignId}` : null, { poll: fast ? 1500 : 15000 });
  const [sel, setSel] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);
  const d = state.data;
  React.useEffect(() => setFast(!!d?.building), [d?.building]);
  // Follow the running agent unless the user picked one.
  const running = d?.agents.find((a) => a.status === "running")?.key ?? null;
  const [pinned, setPinned] = React.useState(false);
  React.useEffect(() => { if (running && !pinned) setSel(running); }, [running, pinned]);
  React.useEffect(() => { if (!d?.building) setPinned(false); }, [d?.building]);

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
  if (!campaign) return <><PageHeader icon={Workflow} accent="var(--m-builder)" title="Campaign builder" /><NoCampaign what="the campaign builder" /></>;

  return (
    <div>
      <PageHeader icon={Workflow} accent="var(--m-builder)" title="Campaign builder"
        description="Nine agents study the brand, its history, the objective, competitors, budget, platforms and costs — then build the plan. Step 3 of 3."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          <Button variant="brand" onClick={() => run()} loading={starting || !!d?.building} disabled={!d}>{d?.building ? "Building…" : d?.agents.some((a) => a.status === "done") ? <><RotateCw /> Rebuild everything</> : <><PlayCircle /> Build the campaign</>}</Button>
        </>} />

      <Async state={state}>{(s) => {
        const active = s.agents.find((a) => a.key === sel) ?? s.agents.find((a) => a.status === "running") ?? s.agents.find((a) => a.has_output) ?? s.agents[0];
        const done = s.agents.filter((a) => a.status === "done").length;
        const cost = s.agents.reduce((t, a) => t + (a.cost_usd ?? 0), 0);
        const ms = s.agents.reduce((t, a) => t + (a.ms ?? 0), 0);
        const ready = s.connections.filter((c) => c.status === "ready").length;
        const noKeys = !s.llm.openrouter && !s.llm.anthropic;
        return (
          <div className="space-y-5">
            {(s.llm.off || noKeys || (!s.llm.openrouter && s.llm.anthropic)) && (
              <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p>
                  {s.llm.off ? <><b>Model calls are switched off.</b> Every agent writes its document from the computed figures alone.</> : noKeys
                    ? <><b>No model key is configured.</b> The agents will still crawl, compute and plan, but their documents are written from the figures alone and the plan is a baseline. Add an OpenRouter or Anthropic key in <Link className="font-semibold underline" href="/settings">Settings</Link>.</>
                    : <><b>No OpenRouter key.</b> The agents meant for OpenRouter models run on the Anthropic model instead — it works, but costs more. Add an OpenRouter key in <Link className="font-semibold underline" href="/settings">Settings</Link>.</>}
                </p>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { icon: Workflow, color: "var(--m-builder)", label: "Agents finished", value: `${done} of ${s.agents.length}`, sub: s.building ? "running now" : done === s.agents.length ? "complete" : "not run" },
                { icon: PlugZap, color: "var(--m-connect)", label: "Accounts ready", value: s.campaign.is_demo ? "Demo data" : `${ready} of ${Math.max(4, s.connections.length)}`, sub: `${s.data.ads.toLocaleString("en-IN")} ad rows · ${s.data.ga4.toLocaleString("en-IN")} GA4 · ${s.data.gsc.toLocaleString("en-IN")} GSC` },
                { icon: Clock, color: "var(--c3)", label: "Build time", value: ms ? secs(ms) : "—", sub: "sum of agent runtimes" },
                { icon: Coins, color: "var(--c4)", label: "Model cost", value: cost ? `$${cost.toFixed(3)}` : "—", sub: cost ? "as reported by the providers" : "no model calls yet" },
              ].map((k) => (
                <Card key={k.label}><CardContent className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
                </CardContent></Card>
              ))}
            </div>

            {!s.campaign.is_demo && ready === 0 && s.data.ads === 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm">
                <PlugZap className="size-5 text-[var(--m-connect)]" />
                <p className="min-w-0 flex-1"><b>No accounts are connected yet.</b> The builder still runs, but the past-campaign, benchmark and funnel agents will have nothing of the brand's own to read, and will say so.</p>
                <Button asChild variant="outline" size="sm"><Link href={`/connect?c=${s.campaign.id}`}>Connect accounts</Link></Button>
              </div>
            )}

            <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
              <nav aria-label="Agents" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:flex-col lg:self-start lg:overflow-visible lg:pb-0">
                {s.agents.map((a, i) => {
                  const Icon = ICON[a.key];
                  const on = a.key === active.key;
                  return (
                    <button key={a.key} onClick={() => { setSel(a.key); setPinned(true); }} aria-current={on}
                      className={cn("relative flex min-w-[210px] items-center gap-3 rounded-2xl border bg-card p-3 text-left transition lg:min-w-0", on ? "shadow-md" : "hover:bg-muted/60")}
                      style={on ? { borderColor: COLOR[a.key], boxShadow: `0 0 0 1px ${COLOR[a.key]}, 0 8px 24px -12px ${COLOR[a.key]}` } : undefined}>
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${COLOR[a.key]} ${on ? 100 : 15}%, transparent)`, color: on ? "white" : COLOR[a.key] }}><Icon className="size-[18px]" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Agent {i + 1}</span>
                        <span className="block truncate text-sm font-semibold">{a.label}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{a.status === "done" ? `${secs(a.ms)}${a.cost_usd != null ? ` · $${a.cost_usd.toFixed(3)}` : ""}` : a.status === "running" ? (a.log[a.log.length - 1]?.msg ?? "working…") : a.status === "error" ? "failed" : a.status}</span>
                      </span>
                      <StatusIcon s={a.status} className="size-5 shrink-0" />
                    </button>
                  );
                })}
                {s.data.items > 0 && (
                  <Button asChild variant="brand" className="mt-1 shrink-0"><Link href={`/plan?c=${s.campaign.id}`}><Table2 /> Open the media plan <ArrowRight /></Link></Button>
                )}
              </nav>
              <AgentPane agent={active} campaignId={s.campaign.id} building={s.building} onRun={run} />
            </div>
            <p className="text-xs text-muted-foreground">Budget in the brief: {money(s.campaign.budget?.total, s.campaign.budget?.currency)} · {s.campaign.mediums.length} mediums selected · {s.data.docs} supporting document{s.data.docs === 1 ? "" : "s"}.</p>
          </div>
        );
      }}</Async>
    </div>
  );
}
