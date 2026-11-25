"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Activity, AlertTriangle, ArrowRight, Award, BarChart3, Bot, Building2, CheckCircle2, CircleDashed, Clock, Coins, Cpu, FileText, Globe2, History, Image as ImageIcon, KeyRound, LayoutList, Link2, ListChecks, Loader2, MapPin, MinusCircle, Network, PauseCircle, PlayCircle, Square, XCircle as CancelIcon, PlugZap, RotateCw,
  ScrollText, SearchCheck, ShieldCheck, ShoppingCart, Swords, Target, TrendingUp, Type, Workflow, Wrench, XCircle, Zap,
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
import { cn } from "@/lib/utils";

type Agent = {
  key: string; n: number; group: string; in_scope: boolean; deps: string[]; label: string; blurb: string; engine: string; house_route: { provider: string; model: string }; status: "idle" | "queued" | "running" | "done" | "error" | "skipped" | "stopped";
  started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null;
  error: string | null; log: { at: string; msg: string }[]; has_output: boolean;
};
type State = {
  campaign: { id: string; name: string; brand: string; scope: string[]; depth: string; tracked_keywords: number; competitors: unknown[]; is_demo: boolean };
  budget: { usd: number; min: number; max: number; shares: Record<string, number> }; spend: { at: string | null; total_usd: number; by_agent: { agent: string; calls: number; usd: number }[] } | null;
  run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null;
  building: boolean; running: string[]; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; data: { ga4: number; gsc: number; docs: number; items: number; crawl: number; tracked: number };
  connections: { key: string; label: string; status: string; route: string }[]; agents: Agent[];
};
type Detail = { status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; model: string | null; error: string | null };

const ICON: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  brand: Building2, past: History, objective: Target, competitors: Swords, algorithms: Cpu, keywords: KeyRound, analyser: SearchCheck, backlinks: Link2, ai: Bot, local: MapPin, sales: ShoppingCart,
  onpage: Type, technical: Wrench, architecture: Network, serp: LayoutList, eeat: Award, media: ImageIcon, international: Globe2, forecast: TrendingUp, architect: ListChecks, tracking: Activity, auditor: ShieldCheck,
};
const GROUP_COLOR: Record<string, string> = { Understand: "var(--c6)", Strategy: "var(--c1)", Channels: "var(--c2)", Site: "var(--c3)", "Plan & track": "var(--c5)" };
const colorOf = (a: { group: string }) => GROUP_COLOR[a.group] ?? "var(--c1)";
const secs = (ms: number | null) => (ms == null ? "—" : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

function StatusIcon({ s, className }: { s: Agent["status"]; className?: string }) {
  if (s === "running") return <Loader2 className={cn("animate-spin text-primary", className)} />;
  if (s === "done") return <CheckCircle2 className={cn("text-emerald-500", className)} />;
  if (s === "error") return <XCircle className={cn("text-destructive", className)} />;
  if (s === "queued") return <Clock className={cn("text-amber-500", className)} />;
  if (s === "skipped") return <MinusCircle className={cn("text-muted-foreground/60", className)} />;
  if (s === "stopped") return <PauseCircle className={cn("text-amber-500", className)} />;
  return <CircleDashed className={cn("text-muted-foreground/60", className)} />;
}

function AgentPane({ agent, campaignId, building, onRun }: { agent: Agent; campaignId: string; building: boolean; onRun: (o: { only?: string; from?: string }) => void }) {
  // Refetch the document whenever this agent finishes a run.
  const detail = useApi<Detail>(agent.has_output || agent.status === "error" ? `/api/builder/${agent.key}?c=${campaignId}&v=${agent.finished_at ?? ""}` : null);
  const View = AGENT_VIEWS[agent.key];
  const Icon = ICON[agent.key];
  const color = colorOf(agent);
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
              <h2 className="font-display text-xl font-bold"><span className="mr-2 text-muted-foreground tabular">{agent.n}</span>{agent.label}</h2>
              {agent.status === "done" && <Badge variant={agent.mode === "llm" ? "success" : "warning"}>{agent.mode === "llm" ? "Model + computed figures" : "Computed figures only"}</Badge>}
              {agent.status === "running" && <Badge variant="info"><span className="pulse-dot size-1.5 rounded-full bg-current" /> Working</Badge>}
              {agent.status === "error" && <Badge variant="danger">Failed</Badge>}
              {agent.status === "skipped" && <Badge variant="muted">Outside the brief's scope</Badge>}
              {agent.status === "stopped" && <Badge variant="warning">Stopped — runs again on Resume</Badge>}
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
            <Button variant="outline" size="sm" disabled={building} onClick={() => onRun({ from: agent.key })} title="Run this agent and every agent that reads it"><PlayCircle /> And all that read it</Button>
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
            <EmptyState icon={Icon} title={agent.status === "running" ? "Working on it" : agent.status === "queued" ? "Queued" : agent.status === "skipped" ? "Skipped — outside the scope" : "Not run yet"} body={agent.status === "running" ? "Follow progress in the work log." : agent.status === "skipped" ? "Tick this area under SEO scope in the brief to include it." : "Run the builder to produce this agent's findings."} />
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
  const [limit, setLimit] = React.useState("");
  const [savingLimit, setSavingLimit] = React.useState(false);
  React.useEffect(() => { if (d?.budget) setLimit(String(d.budget.usd)); }, [d?.budget?.usd]); // eslint-disable-line react-hooks/exhaustive-deps
  async function saveLimit() {
    if (!campaignId) return;
    const usd = Number(limit);
    if (!isFinite(usd)) return toast.error("Enter the limit as a number of dollars");
    setSavingLimit(true);
    try {
      await api.put("/api/builder/budget", { campaignId, usd });
      toast.success(`DataForSEO limit set to $${usd.toFixed(2)} per run`);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSavingLimit(false);
    }
  }
  const [est, setEst] = React.useState<{ total_usd: number | null; lines: { provider: string; what: string; units: number; usd: number | null }[]; basis: string } | null>(null);
  React.useEffect(() => { if (campaignId) api.get<typeof est>(`/api/builder/estimate?c=${campaignId}`).then(setEst).catch(() => setEst(null)); }, [campaignId]);
  const [pinned, setPinned] = React.useState(false);
  React.useEffect(() => { if (running && !pinned) setSel(running); }, [running, pinned]);
  React.useEffect(() => { if (!d?.building) setPinned(false); }, [d?.building]);

  const [acting, setActing] = React.useState<string | null>(null);
  async function control(action: "stop" | "resume" | "cancel") {
    if (!campaignId) return;
    if (action === "cancel" && !window.confirm("Cancel the whole run? Agents that have not finished go back to their previous result, or to 'not run'.")) return;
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
  if (!campaign) return <><PageHeader icon={Workflow} accent="var(--m-builder)" title="Campaign builder" /><NoCampaign what="the campaign builder" /></>;

  return (
    <div>
      <PageHeader icon={Workflow} accent="var(--m-builder)" title="Campaign builder"
        description="Twenty-two agents study the brand, its organic history, competitors, the search engines, keywords, links, AI visibility, locations, content and the site itself — then build the SEO campaign. Agents that do not read each other run side by side. Step 3 of 3."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          {d?.building && <Button variant="outline" onClick={() => control("stop")} loading={acting === "stop"}><Square /> Stop</Button>}
          {!d?.building && d?.run_state?.state === "stopped" && <Button variant="brand" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>}
          {(d?.building || d?.run_state?.state === "stopped") && <Button variant="destructive" onClick={() => control("cancel")} loading={acting === "cancel"}><CancelIcon /> Cancel run</Button>}
          {!(d?.run_state?.state === "stopped" && !d?.building) && <Button variant="brand" onClick={() => run()} loading={starting || !!d?.building} disabled={!d}>{d?.building ? "Building…" : d?.agents.some((a) => a.status === "done") ? <><RotateCw /> Rebuild everything</> : <><PlayCircle /> Build the campaign</>}</Button>}
        </>} />

      <Async state={state}>{(s) => {
        const active = s.agents.find((a) => a.key === sel) ?? s.agents.find((a) => a.status === "running") ?? s.agents.find((a) => a.has_output) ?? s.agents[0];
        const done = s.agents.filter((a) => a.status === "done").length;
        const inScope = s.agents.filter((a) => a.in_scope).length;
        const skipped = s.agents.length - inScope;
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

            {!s.building && s.run_state?.state === "stopped" && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
                <PauseCircle className="size-5 shrink-0 text-amber-500" />
                <p className="min-w-0 flex-1"><b>This run is stopped{s.run_state.reason === "restart" ? " (the server was restarted while it was running)" : ""}.</b> {s.run_state.remaining?.length ?? 0} agent{(s.run_state.remaining?.length ?? 0) === 1 ? "" : "s"} still to run. Everything already finished is kept. Resume carries on from here; Cancel run drops what is left.</p>
                <Button variant="brand" size="sm" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>
                <Button variant="outline" size="sm" onClick={() => control("cancel")} loading={acting === "cancel"}>Cancel run</Button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { icon: Workflow, color: "var(--m-builder)", label: "Agents finished", value: `${done} of ${inScope}`, sub: s.building ? `${s.running.length} running now` : done >= inScope ? "complete" : skipped ? `${skipped} outside the scope` : "not run" },
                { icon: PlugZap, color: "var(--m-connect)", label: "Accounts ready", value: s.campaign.is_demo ? "Demo data" : `${ready} of ${s.connections.length}`, sub: `${s.data.gsc.toLocaleString("en-IN")} Search Console rows · ${s.data.ga4.toLocaleString("en-IN")} GA4 · ${s.data.crawl.toLocaleString("en-IN")} pages crawled` },
                { icon: Clock, color: "var(--c3)", label: "Build time", value: ms ? secs(ms) : "—", sub: "sum of agent runtimes" },
                { icon: Coins, color: "var(--c4)", label: "Model cost", value: cost ? `$${cost.toFixed(3)}` : "—", sub: cost ? "as reported by the providers" : "no model calls yet" },
              ].map((k) => (
                <Card key={k.label}><CardContent className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
                </CardContent></Card>
              ))}
            </div>

            {!s.campaign.is_demo && s.data.gsc === 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm">
                <PlugZap className="size-5 text-[var(--m-connect)]" />
                <p className="min-w-0 flex-1"><b>No Search Console data has been pulled yet.</b> The builder still runs, but the past-performance, keyword and SEO to Sales agents will have nothing of the brand's own to read, and will say so.</p>
                <Button asChild variant="outline" size="sm"><Link href={`/connect?c=${s.campaign.id}`}>Connect accounts</Link></Button>
              </div>
            )}
            {!s.campaign.is_demo && (
              <div className="rounded-2xl border bg-card p-4 text-sm" style={{ borderLeft: "5px solid var(--c5)" }}>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold"><Coins className="size-5 text-[var(--c5)]" /> DataForSEO spend limit for one run <Badge variant="success">hard limit</Badge></p>
                    <p className="mt-1 text-xs text-muted-foreground">A run stops calling DataForSEO the moment this amount is reached; each agent can use only its share of it ({Object.entries(s.budget.shares).map(([a, v]) => `${a} ${Math.round(v * 100)}%`).join(" · ")}). Stored results are reused free of charge, so a second run carries on where the first stopped.</p>
                  </div>
                  <label className="flex flex-col gap-1 text-xs font-semibold">Limit per run, USD
                    <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" className="h-10 w-28 rounded-xl border bg-background px-3 text-sm tabular" aria-label="DataForSEO limit per run in US dollars" />
                  </label>
                  <Button variant="outline" onClick={saveLimit} loading={savingLimit} disabled={Number(limit) === s.budget.usd}>Save limit</Button>
                </div>
                {s.spend ? (
                  <p className="mt-2 text-xs text-muted-foreground"><b className="text-foreground">Last run spent ${s.spend.total_usd.toFixed(2)}</b> on DataForSEO{s.spend.by_agent.length ? ` — ${s.spend.by_agent.map((x) => `${x.agent} $${x.usd.toFixed(2)} (${x.calls} calls)`).join(" · ")}` : ""}. Figures are what DataForSEO reported charging.</p>
                ) : <p className="mt-2 text-xs text-muted-foreground">No DataForSEO spend has been recorded for this campaign yet.</p>}
              </div>
            )}
            {est && !s.campaign.is_demo && (
              <div className="rounded-2xl border bg-card p-4 text-sm">
                <p className="flex flex-wrap items-center gap-2"><Coins className="size-5 text-[var(--c4)]" /><b>Estimated tool cost of a full build{est.total_usd != null ? `: about $${est.total_usd.toFixed(2)}` : ""}</b><Badge variant="muted">{s.campaign.depth} depth · {s.campaign.tracked_keywords.toLocaleString("en-IN")} tracked keywords</Badge></p>
                {est.lines.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{est.lines.map((l) => `${l.provider}: ${l.what}${l.usd != null ? ` ≈ $${l.usd.toFixed(2)}` : ""}`).join(" · ")}</p>}
                <p className="mt-1 text-xs text-muted-foreground">{est.basis} Every pull is stored and never repeated for the same request.</p>
                <p className="mt-1 text-xs font-semibold">That figure is what an unlimited build would use. DataForSEO is held to the limit above, so a run spends at most that on DataForSEO and pulls less where it has to. Ahrefs is switched off.</p>
              </div>
            )}

            <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
              <nav aria-label="Agents" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:flex-col lg:gap-1 lg:self-start lg:overflow-y-auto lg:overflow-x-visible lg:pb-0 lg:pr-1 scrollbar-thin">
                {s.agents.map((a, i) => {
                  const Icon = ICON[a.key] ?? Workflow;
                  const on = a.key === active.key;
                  const c = colorOf(a);
                  const head = i === 0 || s.agents[i - 1].group !== a.group;
                  return (
                    <React.Fragment key={a.key}>
                      {head && <p className="hidden px-1 pt-2 text-[10px] font-bold uppercase tracking-wider lg:block" style={{ color: c }}>{a.group}</p>}
                      <button onClick={() => { setSel(a.key); setPinned(true); }} aria-current={on}
                        className={cn("relative flex min-w-[200px] items-center gap-2.5 rounded-xl border bg-card px-2.5 py-2 text-left transition lg:min-w-0", on ? "shadow-md" : "hover:bg-muted/60", a.status === "skipped" && !on && "opacity-55")}
                        style={on ? { borderColor: c, boxShadow: `0 0 0 1px ${c}, 0 8px 24px -12px ${c}` } : undefined}>
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${c} ${on ? 100 : 15}%, transparent)`, color: on ? "white" : c }}><Icon className="size-4" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold"><span className="mr-1 text-muted-foreground tabular">{a.n}</span>{a.label}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">{a.status === "done" ? `${secs(a.ms)}${a.cost_usd != null ? ` · $${a.cost_usd.toFixed(3)}` : ""}` : a.status === "running" ? (a.log[a.log.length - 1]?.msg ?? "working…") : a.status === "error" ? "failed" : a.status === "skipped" ? "outside the scope" : a.status === "stopped" ? "stopped — runs on Resume" : a.status}</span>
                        </span>
                        <StatusIcon s={a.status} className="size-[18px] shrink-0" />
                      </button>
                    </React.Fragment>
                  );
                })}
                {s.data.items > 0 && (
                  <Button asChild variant="brand" className="mt-2 shrink-0"><Link href={`/plan?c=${s.campaign.id}`}><ListChecks /> Open the work plan <ArrowRight /></Link></Button>
                )}
              </nav>
              <AgentPane agent={active} campaignId={s.campaign.id} building={s.building} onRun={run} />
            </div>
            <p className="text-xs text-muted-foreground">{s.campaign.scope.length} scope items selected · {s.campaign.competitors.length} competitors · {s.data.tracked.toLocaleString("en-IN")} of {s.campaign.tracked_keywords.toLocaleString("en-IN")} keywords tracked · {s.data.docs} supporting document{s.data.docs === 1 ? "" : "s"}. The app only recommends — every change is delivered as a change document for your team.</p>
          </div>
        );
      }}</Async>
    </div>
  );
}
