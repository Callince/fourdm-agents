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
import { Blocks } from "@/components/agents";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn } from "@/lib/utils";

type Agent = {
  key: string; n: number; group: string; in_scope: boolean; deps: string[]; label: string; blurb: string; engine: string; house_route: { provider: string; model: string }; status: "idle" | "queued" | "running" | "done" | "error" | "skipped" | "stopped";
  started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null;
  error: string | null; log: { at: string; msg: string }[]; has_output: boolean;
};
type State = {
  campaign: { id: string; name: string; brand: string; is_group: boolean; brands: { name: string }[]; disciplines: string[]; depth: string; competitors: unknown[]; is_demo: boolean };
  budget: { usd: number; min: number; max: number; shares: Record<string, number> }; spend: { at: string | null; total_usd: number; by_agent: { agent: string; calls: number; usd: number }[] } | null;
  run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null;
  building: boolean; running: string[]; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; tools: { apify: boolean; dataforseo: boolean; off: boolean }; docs: number;
  algo: { platforms: number; pointers: number; last: string | null } | null; network?: { offline: boolean; since: string | null; pauses: number }; agents: Agent[];
  first_party?: { sources: { label: string; pulled_at: string }[]; gaps: string[]; pulling: boolean; fresh_hours: number };
};
type Detail = { status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; model: string | null; error: string | null };

const ICON: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  brand: Building2, algorithms: Cpu, audit: ShieldCheck, competitors: Swords, category: TrendingUp, s_brand: Award, s_technical: Wrench, s_seo: SearchCheck, s_social: Activity, s_content: Type,
  s_narrative: ScrollText, s_pr: Globe2, s_design: ImageIcon, s_creative: Zap, s_winner: Target, overall: ListChecks,
};
const GROUP_COLOR: Record<string, string> = { Understand: "var(--c6)", Intelligence: "var(--c3)", "Strategy builders": "var(--c1)", "Final strategy": "var(--c5)" };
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

function AgentPane({ agent, campaignId, building, paused, onRun }: { agent: Agent; campaignId: string; building: boolean; paused?: boolean; onRun: (o: { only?: string; from?: string }) => void }) {
  // Refetch the document whenever this agent finishes a run.
  const detail = useApi<Detail>(agent.has_output || agent.status === "error" ? `/api/builder/${agent.key}?c=${campaignId}&v=${agent.finished_at ?? ""}` : null);
  const Icon = ICON[agent.key] ?? Workflow;
  const color = colorOf(agent);
  const logRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (agent.status === "running" && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [agent.log.length, agent.status]);
  const [tab, setTab] = React.useState("summary");
  React.useEffect(() => { if (agent.status === "running") setTab("log"); else if (agent.status === "done") setTab("summary"); }, [agent.status, agent.key]);

  return (
    <div className="min-w-0 animate-fade-up" key={agent.key}>
      <Card className="glow-card overflow-hidden" style={{ "--glow": color } as React.CSSProperties}>
        <CardContent className="flex flex-wrap items-start gap-4 p-5">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-white shadow-lg" style={{ background: color }}><Icon className="size-6" /></span>
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-bold"><span className="mr-2 text-muted-foreground tabular">{agent.n}</span>{agent.label}</h2>
              {agent.status === "done" && <Badge variant={agent.mode === "llm" ? "success" : "warning"}>{agent.mode === "llm" ? "Written by the model on computed data" : "Computed data only"}</Badge>}
              {agent.status === "running" && <Badge variant="info"><span className="pulse-dot size-1.5 rounded-full bg-current" /> {paused ? "Paused — waiting for the network" : "Working"}</Badge>}
              {agent.status === "error" && <Badge variant="danger">Failed</Badge>}
              {agent.status === "skipped" && <Badge variant="muted">Not selected in the brief</Badge>}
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
            <EmptyState icon={Icon} title={agent.status === "running" ? "Working on it" : agent.status === "queued" ? "Queued" : agent.status === "skipped" ? "Skipped — not selected in the brief" : "Not run yet"} body={agent.status === "running" ? "Follow progress in the work log." : agent.status === "skipped" ? "Tick this strategy builder in the brief to include it." : "Run the builder to produce this agent's findings."} />
          ) : (
            <Async state={detail}>{(d) => (d.output ? <div className="space-y-4"><Blocks blocks={d.output.display} /></div> : <EmptyState title="No findings stored" />)}</Async>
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
                <p key={i} className={cn(/^Paused|network is back/.test(l.msg) ? "text-sky-300" : /fail|error|couldn't|blocked/i.test(l.msg) && "text-rose-300", /^Model |Finished/.test(l.msg) && "text-emerald-300")}>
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
      toast.success(`Paid-data limit set to $${usd.toFixed(2)} per run`);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setSavingLimit(false);
    }
  }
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
  if (!campaign) return <><PageHeader icon={Workflow} accent="var(--m-builder)" title="Strategy builder" /><NoCampaign what="the strategy builder" /></>;

  return (
    <div>
      <PageHeader icon={Workflow} accent="var(--m-builder)" title="Strategy builder"
        description="Sixteen agents read each brand across its digital ecosystem, audit it, track its competitors and its category, apply the platform algorithms, then write ten strategies and one consolidated strategy. Agents that do not read each other run side by side. Step 2 of 3."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          {d?.building && <Button variant="outline" onClick={() => control("stop")} loading={acting === "stop"}><Square /> Stop</Button>}
          {!d?.building && d?.run_state?.state === "stopped" && <Button variant="brand" onClick={() => control("resume")} loading={acting === "resume"}><PlayCircle /> Resume</Button>}
          {(d?.building || d?.run_state?.state === "stopped") && <Button variant="destructive" onClick={() => control("cancel")} loading={acting === "cancel"}><CancelIcon /> Cancel run</Button>}
          {!(d?.run_state?.state === "stopped" && !d?.building) && <Button variant="brand" onClick={() => run()} loading={starting || !!d?.building} disabled={!d}>{d?.building ? "Building…" : d?.agents.some((a) => a.status === "done") ? <><RotateCw /> Rebuild everything</> : <><PlayCircle /> Build the strategy</>}</Button>}
        </>} />

      <Async state={state}>{(s) => {
        const active = s.agents.find((a) => a.key === sel) ?? s.agents.find((a) => a.status === "running") ?? s.agents.find((a) => a.has_output) ?? s.agents[0];
        const done = s.agents.filter((a) => a.status === "done").length;
        const inScope = s.agents.filter((a) => a.in_scope).length;
        const skipped = s.agents.length - inScope;
        const cost = s.agents.reduce((t, a) => t + (a.cost_usd ?? 0), 0);
        const ms = s.agents.reduce((t, a) => t + (a.ms ?? 0), 0);
        const noKeys = !s.llm.openrouter && !s.llm.anthropic;
        return (
          <div className="space-y-5">
            {(s.llm.off || noKeys || (!s.llm.openrouter && s.llm.anthropic)) && (
              <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
                <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-500" />
                <p>
                  {s.llm.off ? <><b>Model calls are switched off.</b> The research agents still read and compute; no strategy is written.</> : noKeys
                    ? <><b>No model key is configured.</b> The research agents will still read every brand and compute its numbers, but no strategy can be written without a model. Add an Anthropic or OpenRouter key in <Link className="font-semibold underline" href="/settings">Settings</Link>.</>
                    : <><b>No OpenRouter key.</b> The agents meant for OpenRouter models run on the Anthropic model instead — it works, but costs more. Add an OpenRouter key in <Link className="font-semibold underline" href="/settings">Settings</Link>.</>}
                </p>
              </div>
            )}

            {s.network?.offline && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-sky-500/40 bg-sky-500/10 p-4 text-sm" role="status">
                <PauseCircle className="size-5 shrink-0 text-sky-500" />
                <p className="min-w-0 flex-1"><b>Paused — waiting for the network.</b> The connection dropped{s.network.since ? ` at ${new Date(s.network.since).toLocaleTimeString("en-IN", { hour12: false })}` : ""}. Nothing has failed and nothing is lost: every agent is holding at the step it was on and carries on by itself the moment the network returns.</p>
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
                { icon: PlugZap, color: "var(--m-connect)", label: "Data tools", value: s.tools.off ? "Switched off" : s.tools.apify ? (s.tools.dataforseo ? "Apify + DataForSEO" : "Apify") : s.tools.dataforseo ? "DataForSEO only" : "None connected", sub: s.algo ? `${s.algo.pointers.toLocaleString("en-IN")} algorithm pointers on ${s.algo.platforms} platforms in the database` : "algorithm knowledge not loaded yet" },
                { icon: Clock, color: "var(--c3)", label: "Build time", value: ms ? secs(ms) : "—", sub: "sum of agent runtimes" },
                { icon: Coins, color: "var(--c4)", label: "Model cost", value: cost ? `$${cost.toFixed(3)}` : "—", sub: cost ? `as reported by the providers${s.spend ? ` · plus $${s.spend.total_usd.toFixed(2)} of paid data` : ""}` : "no model calls yet" },
              ].map((k) => (
                <Card key={k.label}><CardContent className="flex items-center gap-3 p-4">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${k.color} 15%, transparent)` }}><k.icon className="size-5" style={{ color: k.color }} /></span>
                  <div className="min-w-0"><p className="text-xs text-muted-foreground">{k.label}</p><p className="font-display text-lg font-bold tabular">{k.value}</p><p className="truncate text-[11px] text-muted-foreground">{k.sub}</p></div>
                </CardContent></Card>
              ))}
            </div>

            {!s.tools.apify && !s.tools.off && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm">
                <PlugZap className="size-5 text-[var(--m-connect)]" />
                <p className="min-w-0 flex-1"><b>No Apify token is saved.</b> The builder still reads every website itself, but social profiles, ad libraries, marketplaces and reviews are read through the platform-specific Apify crawlers — without a token those parts are empty, and the documents say so.</p>
                <Button asChild variant="outline" size="sm"><Link href="/settings">Add the token</Link></Button>
              </div>
            )}
            {s.first_party && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-4 text-sm" style={{ borderLeft: "5px solid var(--m-connect)" }}>
                <PlugZap className="size-5 shrink-0 text-[var(--m-connect)]" />
                <div className="min-w-0 flex-1">
                  {s.first_party.pulling ? <p><b>Pulling the brand&apos;s first-party data</b> — the agents start as soon as it is in.</p>
                    : s.first_party.sources.length ? <p><b>First-party data in this run:</b> {s.first_party.sources.map((x) => `${x.label} (pulled ${new Date(x.pulled_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })})`).join(" · ")}. Every strategy builder reads it; a run pulls again first when it is older than {s.first_party.fresh_hours} hours.</p>
                    : <p><b>No first-party data.</b> Connect the brand&apos;s GA4, Search Console and ad accounts so the strategies are grounded in its own measured numbers — the run pulls them before the first agent starts.</p>}
                  {s.first_party.gaps.length > 0 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{s.first_party.gaps.join(" · ")}</p>}
                </div>
                <Button asChild variant="outline" size="sm"><Link href={`/connect?c=${s.campaign.id}`}>{s.first_party.sources.length ? "Manage" : "Connect accounts"}</Link></Button>
              </div>
            )}
            <div className="rounded-2xl border bg-card p-4 text-sm" style={{ borderLeft: "5px solid var(--c5)" }}>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-semibold"><Coins className="size-5 text-[var(--c5)]" /> Paid-data limit for one run <Badge variant="success">hard limit</Badge></p>
                  <p className="mt-1 text-xs text-muted-foreground">Covers the Apify crawlers and DataForSEO together. A run stops calling them the moment this amount is reached; each agent can use only its share ({Object.entries(s.budget.shares).map(([a, v]) => `${a.replace("s_", "")} ${Math.round(v * 100)}%`).join(" · ")}). Every answer is stored for seven days, so a re-run does not pay again. Reading websites and the news feed is free.</p>
                </div>
                <label className="flex flex-col gap-1 text-xs font-semibold">Limit per run, USD
                  <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" className="h-10 w-28 rounded-xl border bg-background px-3 text-sm tabular" aria-label="Paid-data limit per run in US dollars" />
                </label>
                <Button variant="outline" onClick={saveLimit} loading={savingLimit} disabled={Number(limit) === s.budget.usd}>Save limit</Button>
              </div>
              {s.spend ? (
                <p className="mt-2 text-xs text-muted-foreground"><b className="text-foreground">Last run used about ${s.spend.total_usd.toFixed(2)}</b> of paid data{s.spend.by_agent.length ? ` — ${s.spend.by_agent.map((x) => `${x.agent} $${x.usd.toFixed(2)} (${x.calls} calls)`).join(" · ")}` : ""}. Crawler figures are priced from each crawler's published rate; DataForSEO figures are what it reported charging.</p>
              ) : <p className="mt-2 text-xs text-muted-foreground">No paid-data spend has been recorded for this brief yet.</p>}
            </div>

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
                          <span className="block truncate text-[11px] text-muted-foreground">{a.status === "done" ? `${secs(a.ms)}${a.cost_usd != null ? ` · $${a.cost_usd.toFixed(3)}` : ""}` : a.status === "running" ? (s.network?.offline ? "paused — waiting for the network" : a.log[a.log.length - 1]?.msg ?? "working…") : a.status === "error" ? "failed" : a.status === "skipped" ? "not selected" : a.status === "stopped" ? "stopped — runs on Resume" : a.status}</span>
                        </span>
                        <StatusIcon s={a.status} className="size-[18px] shrink-0" />
                      </button>
                    </React.Fragment>
                  );
                })}
                {s.agents.some((x) => x.key === "overall" && x.status === "done") && (
                  <Button asChild variant="brand" className="mt-2 shrink-0"><Link href={`/strategy?c=${s.campaign.id}`}><ListChecks /> Open the strategy <ArrowRight /></Link></Button>
                )}
              </nav>
              <AgentPane agent={active} campaignId={s.campaign.id} building={s.building} paused={s.network?.offline} onRun={run} />
            </div>
            <p className="text-xs text-muted-foreground">{s.campaign.brands.length} brand{s.campaign.brands.length === 1 ? "" : "s"}{s.campaign.is_group ? " in one group" : ""} · {s.campaign.competitors.length} competitors · {s.campaign.disciplines.length} strategy builders selected · {s.campaign.depth} depth · {s.docs} supporting document{s.docs === 1 ? "" : "s"}. Websites are read at visitor pace with robots.txt obeyed. The app only recommends — people carry the strategy out.</p>
          </div>
        );
      }}</Async>
    </div>
  );
}
