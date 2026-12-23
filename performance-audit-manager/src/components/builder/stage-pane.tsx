"use client";
import * as React from "react";
import {
  BarChart3, Ban, Boxes, CheckCircle2, CircleDashed, ClipboardList, Clock, Coins, Cpu, Database, FileCheck2, FileText, Gauge, Globe2, Loader2, Microscope, PauseCircle, PlayCircle, RotateCw, ScrollText,
  ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX, Swords, Target, Users, Workflow, XCircle, Zap,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, ErrorState } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { AGENT_VIEWS } from "@/components/agents";
import { useApi } from "@/lib/api";
import { cn, dateTime } from "@/lib/utils";
import { countTokens, fillTokens, type CellsIn } from "./tokens";
import { GATE_BADGE, GATE_LABEL, gateState, secs, type Gate, type GateState, type Stage, type StageDetail, type StageStatus } from "./types";

type IconT = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
export const STAGE_ICON: Record<string, IconT> = {
  brief: ClipboardList, algorithms: Cpu, ingest: Database, market: Globe2, features: Boxes, indices: Gauge, forensics: Microscope, audience: Users, competitors: Swords, strategy: Target, report: FileCheck2,
};
export const GROUP_COLOR: Record<string, string> = { Understand: "var(--c6)", Data: "var(--c2)", Measure: "var(--c3)", Judge: "var(--c1)", "Plan & report": "var(--c5)" };
export const colorOf = (a: { group: string }) => GROUP_COLOR[a.group] ?? "var(--c1)";

export const STATUS_LABEL: Record<StageStatus, string> = {
  idle: "Not run", queued: "Queued", running: "Running", done: "Done", error: "Failed", stopped: "Stopped", gate_failed: "Gate failed", blocked: "Blocked", skipped: "Skipped",
};

export function StatusIcon({ s, className }: { s: StageStatus; className?: string }) {
  if (s === "running") return <Loader2 className={cn("animate-spin text-primary", className)} />;
  if (s === "done") return <CheckCircle2 className={cn("text-emerald-500", className)} />;
  if (s === "error") return <XCircle className={cn("text-destructive", className)} />;
  if (s === "gate_failed") return <ShieldX className={cn("text-destructive", className)} />;
  if (s === "blocked") return <Ban className={cn("text-amber-500", className)} />;
  if (s === "queued") return <Clock className={cn("text-amber-500", className)} />;
  if (s === "stopped") return <PauseCircle className={cn("text-amber-500", className)} />;
  return <CircleDashed className={cn("text-muted-foreground/60", className)} />;
}

const GATE_ICON: Record<GateState, IconT> = { passed: ShieldCheck, flagged: ShieldAlert, failed: ShieldX, overridden: ShieldAlert, pending: ShieldQuestion };
const GATE_TONE: Record<GateState, string> = {
  passed: "border-emerald-500/30 bg-emerald-500/5", flagged: "border-amber-500/40 bg-amber-500/10", failed: "border-destructive/40 bg-destructive/5", overridden: "border-amber-500/40 bg-amber-500/10", pending: "bg-muted/40",
};
const GATE_ICON_TONE: Record<GateState, string> = { passed: "text-emerald-500", flagged: "text-amber-500", failed: "text-destructive", overridden: "text-amber-500", pending: "text-muted-foreground" };
const show = (v: unknown) => (v == null || v === "" ? null : typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000)) : String(v));

/** The check a stage ends with: its name, how it stands, the reason, and every individual check it made. */
export function GateCard({ name, gate, status }: { name: string; gate: Gate | null; status: StageStatus }) {
  const st = gateState(gate);
  const Icon = GATE_ICON[st];
  const checks = Array.isArray(gate?.checks) ? gate!.checks.filter((c) => c && typeof c === "object") : [];
  const failed = checks.filter((c) => !c.passed).length;
  return (
    <div className={cn("rounded-2xl border p-4", GATE_TONE[st])}>
      <div className="flex items-start gap-3">
        <Icon className={cn("mt-0.5 size-5 shrink-0", GATE_ICON_TONE[st])} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Gate</span>
            <span>{gate?.name || name}</span>
            <Badge variant={GATE_BADGE[st]}>{st === "pending" && status === "running" ? "Checked when the stage ends" : GATE_LABEL[st]}</Badge>
            {gate && <Badge variant="outline">{gate.hard ? "hard — stops the run" : "soft — travels into the report"}</Badge>}
          </p>
          {st === "pending" && <p className="mt-1 text-xs text-muted-foreground">{status === "running" || status === "queued" ? "The stage has not reached its gate yet." : status === "blocked" ? "This stage did not start, so its gate was not checked." : "Run the stage to check this gate."}</p>}
          {gate?.reason && <p className={cn("mt-1 text-[13px] leading-relaxed", st === "failed" ? "text-destructive" : st === "passed" ? "text-muted-foreground" : "text-amber-800 dark:text-amber-200")}>{gate.reason}</p>}
          {st === "overridden" && <p className="mt-1 text-xs text-muted-foreground">Overridden{gate?.overridden_by ? ` by ${gate.overridden_by}` : ""}{gate?.overridden_at ? ` on ${dateTime(gate.overridden_at)}` : ""}. The run carried on past a failed gate, and the report prints this.</p>}
        </div>
      </div>
      {gate && checks.length === 0 && <p className="mt-3 text-xs text-muted-foreground">This gate recorded no individual checks.</p>}
      {checks.length > 0 && (
        <div className="mt-3 overflow-hidden rounded-xl border bg-card">
          <p className="border-b bg-muted/50 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground tabular">{checks.length} check{checks.length === 1 ? "" : "s"} · {failed ? `${failed} did not pass` : "all passed"}</p>
          <ul className="max-h-72 divide-y overflow-y-auto scrollbar-thin">
            {checks.map((c, i) => {
              const v = show(c.value), l = show(c.limit);
              return (
                <li key={i} className="flex items-start gap-2.5 px-3 py-2 text-[13px]">
                  {c.passed ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : <XCircle className={cn("mt-0.5 size-4 shrink-0", gate?.hard ? "text-destructive" : "text-amber-500")} />}
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{c.check}</span>
                    {c.note && <span className="block text-xs text-muted-foreground">{c.note}</span>}
                  </span>
                  {(v != null || l != null) && <span className="shrink-0 text-right text-xs tabular text-muted-foreground">{v != null && <span className="font-semibold text-foreground">{v}</span>}{l != null && <span>{v != null ? " · " : ""}limit {l}</span>}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** One stage: what it is, how it stands, its gate, its visual view, its document and its live work log. */
export function StagePane({ agent, campaignId, building, onRun, codeOf = {} }: { agent: Stage; campaignId: string; building: boolean; onRun: (o: { only?: string; from?: string }) => void; codeOf?: Record<string, string> }) {
  // Refetch the document whenever this stage finishes a run.
  const wantsDetail = agent.has_output || agent.status === "error" || agent.status === "gate_failed";
  const detail = useApi<StageDetail>(wantsDetail && agent.status !== "running" ? `/api/builder/${agent.key}?c=${campaignId}&v=${encodeURIComponent(agent.finished_at ?? agent.status)}` : null);
  const View = AGENT_VIEWS[agent.key];
  const Icon = STAGE_ICON[agent.key] ?? Workflow;
  const color = colorOf(agent);
  const logRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (agent.status === "running" && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [agent.log.length, agent.status]);
  const [tab, setTab] = React.useState("summary");
  React.useEffect(() => { if (agent.status === "running") setTab("log"); else if (agent.status === "done" || agent.status === "gate_failed") setTab("summary"); }, [agent.status, agent.key]);
  const gs = gateState(agent.gate_result);
  const model = agent.model ?? agent.house_route?.model ?? null;
  const notRun = !agent.has_output;
  const emptyTitle = agent.status === "running" ? "Working on it" : agent.status === "queued" ? "Queued" : agent.status === "blocked" ? "Blocked — waiting on an earlier stage" : agent.status === "stopped" ? "Stopped before it finished" : agent.status === "error" ? "This stage failed" : "Not run yet";
  const emptyBody = agent.status === "running" ? "Follow progress in the work log." : agent.status === "blocked" ? (agent.error ?? "A stage this one reads did not pass its gate or did not finish.") : agent.status === "stopped" ? "Resume runs it again from the start." : agent.status === "error" ? "The reason is shown above and in the work log." : "Run the audit to produce this stage's findings.";

  return (
    <div className="min-w-0 animate-fade-up space-y-4" key={agent.key}>
      <Card className="glow-card overflow-hidden" style={{ "--glow": color } as React.CSSProperties}>
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-white shadow-lg" style={{ background: color }}><Icon className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold text-white" style={{ background: color }}>{agent.code}</span>
              <h2 className="font-display text-xl font-bold">{agent.label}</h2>
              {agent.status === "done" && <Badge variant={agent.mode === "llm" ? "success" : "info"}>{agent.mode === "llm" ? "Model + computed figures" : "Computed figures only"}</Badge>}
              {agent.status === "running" && <Badge variant="info"><span className="pulse-dot size-1.5 rounded-full bg-current" /> Running</Badge>}
              {agent.status === "queued" && <Badge variant="warning">Queued</Badge>}
              {agent.status === "error" && <Badge variant="danger">Failed</Badge>}
              {agent.status === "gate_failed" && <Badge variant="danger">Stopped at its gate</Badge>}
              {agent.status === "blocked" && <Badge variant="warning">Blocked</Badge>}
              {agent.status === "stopped" && <Badge variant="warning">Stopped — runs again on Resume</Badge>}
              {agent.status === "idle" && <Badge variant="muted">Not run</Badge>}
              {gs !== "pending" && <Badge variant={GATE_BADGE[gs]}>{GATE_LABEL[gs]}</Badge>}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{agent.blurb}</p>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><Workflow className="size-3.5 shrink-0" />{agent.engine}</span>
              {model && <span className="inline-flex items-center gap-1.5"><Cpu className="size-3.5" />{model}{!agent.model ? " (routed)" : ""}</span>}
              <span className="inline-flex items-center gap-1.5 tabular"><Clock className="size-3.5" />{agent.ms != null ? secs(agent.ms) : "no run time yet"}</span>
              <span className="inline-flex items-center gap-1.5 tabular"><Zap className="size-3.5" />{agent.tokens_in > 0 || agent.tokens_out > 0 ? `${agent.tokens_in.toLocaleString("en-IN")} → ${agent.tokens_out.toLocaleString("en-IN")} tokens` : "no model tokens"}</span>
              <span className="inline-flex items-center gap-1.5 tabular"><Coins className="size-3.5" />{agent.cost_usd != null ? `$${agent.cost_usd.toFixed(4)}` : "no paid calls"}</span>
            </div>
            {agent.deps.length > 0 && <p className="mt-2 text-[11px] text-muted-foreground">Reads the results of {agent.deps.map((d) => codeOf[d] ?? d).join(", ")}</p>}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2 sm:flex-col">
            <Button variant="outline" size="sm" disabled={building} onClick={() => onRun({ only: agent.key })} title="Run only this stage"><RotateCw /> {agent.status === "idle" ? "Run this stage" : "Re-run this stage"}</Button>
            <Button variant="outline" size="sm" disabled={building} onClick={() => onRun({ from: agent.key })} title="Run this stage and every stage that reads it"><PlayCircle /> Run from here</Button>
          </div>
        </CardContent>
      </Card>

      {agent.status === "error" && <ErrorState error={agent.error ?? "This stage failed"} compact />}
      {agent.status === "blocked" && agent.error && <div className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"><Ban className="mt-0.5 size-5 shrink-0 text-amber-500" /><p>{agent.error}</p></div>}

      <GateCard name={agent.gate} gate={agent.gate_result} status={agent.status} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="summary"><BarChart3 /> Findings</TabsTrigger>
          <TabsTrigger value="doc"><FileText /> Document</TabsTrigger>
          <TabsTrigger value="log"><ScrollText /> Work log{agent.log.length ? ` · ${agent.log.length}` : ""}</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">
          {notRun ? <EmptyState icon={Icon} title={emptyTitle} body={emptyBody} /> : agent.status === "running" ? <EmptyState icon={Icon} title="Running again" body="The earlier findings are replaced when this run finishes. Follow progress in the work log." /> : (
            <Async state={detail}>{(d) => (d.output && View ? <div className="space-y-4"><View output={d.output} campaignId={campaignId} /></div> : <EmptyState icon={Icon} title="No findings stored" body="The stage finished without a structured result. Its document and work log may say why." />)}</Async>
          )}
        </TabsContent>
        <TabsContent value="doc">
          {notRun ? <EmptyState icon={FileText} title="No document yet" body={emptyBody} /> : agent.status === "running" ? <EmptyState icon={FileText} title="Being rewritten" body="The document is replaced when this run finishes." /> : (
            <Async state={detail}>{(d) => {
              if (!d.markdown) return <EmptyState icon={FileText} title="This stage did not write a document" />;
              const filled = fillTokens(d.markdown, d.cells as CellsIn);
              const open = filled.filled === 0 ? countTokens(filled.text) : 0;
              return (
                <Card><CardContent className="p-5 sm:p-8">
                  <Markdown>{filled.text}</Markdown>
                  {(open > 0 || filled.missing.length > 0) && (
                    <p className="mt-5 border-t pt-3 text-xs text-muted-foreground">
                      {open > 0 ? `${open} figure placeholder${open === 1 ? "" : "s"} in double braces ${open === 1 ? "has" : "have"} not been filled from the numbers register yet.` : `${filled.missing.length} figure${filled.missing.length === 1 ? "" : "s"} could not be found in the numbers register.`}
                    </p>
                  )}
                </CardContent></Card>
              );
            }}</Async>
          )}
        </TabsContent>
        <TabsContent value="log">
          <Card><CardContent className="p-0">
            <div ref={logRef} className="max-h-[460px] overflow-y-auto rounded-2xl bg-[#0b0b16] p-4 font-mono text-[12px] leading-relaxed text-slate-300 scrollbar-thin" aria-live="polite">
              {agent.log.length === 0 && <p className="text-slate-500">Nothing logged yet.</p>}
              {agent.log.map((l, i) => (
                <p key={i} className={cn("break-words", /fail|error|couldn't|blocked|refused/i.test(l.msg) && "text-rose-300", /^Gate flag|cap of|cap is reached/i.test(l.msg) && "text-amber-300", /^Model |^Finished|^Gate passed/.test(l.msg) && "text-emerald-300")}>
                  <span className="mr-2 text-slate-600">{new Date(l.at).toLocaleTimeString("en-IN", { hour12: false })}</span>{l.msg}
                </p>
              ))}
              {agent.status === "running" && <p className="mt-1 text-sky-300"><span className="pulse-dot mr-2 inline-block size-1.5 rounded-full bg-sky-300" />working…</p>}
            </div>
          </CardContent></Card>
          {agent.log.length >= 40 && <p className="mt-2 text-[11px] text-muted-foreground">Showing the latest 40 lines.</p>}
        </TabsContent>
      </Tabs>
    </div>
  );
}
