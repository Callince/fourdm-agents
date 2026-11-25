"use client";
import * as React from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Bot, Check, ChevronDown, Circle, Cpu, Database, Loader2, MinusCircle, RotateCcw, ShieldAlert, Sparkles, Trash2, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Chart } from "@/components/ui/charts";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useApi } from "@/lib/api";
import { cn, dateShort } from "@/lib/utils";
import { Markdown } from "./markdown";
import type { Confidence, Fact, Job, Step } from "./types";

export function showValue(value: number | string, unit?: string) {
  if (typeof value === "string") return value;
  const n = value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (unit === "%") return `${n}%`;
  if (unit === "pts") return `${value > 0 ? "+" : ""}${n} pts`;
  if (unit === "x") return `${n}×`;
  if (unit === "s") return `${n}s`;
  if (unit === "₹") return `₹${n}`;
  return unit ? `${n} ${unit}` : n;
}

const CONF: Record<Confidence, { variant: "success" | "warning" | "danger"; label: string; tip: string }> = {
  high: { variant: "success", label: "High confidence", tip: "Large samples, consistent signals" },
  medium: { variant: "warning", label: "Medium confidence", tip: "Direction is reliable; exact rates may move" },
  low: { variant: "danger", label: "Low confidence", tip: "Treat as a hypothesis to test" },
};

export function ConfidenceBadge({ c }: { c: Confidence | null }) {
  if (!c) return null;
  return <Badge variant={CONF[c].variant} title={CONF[c].tip}>{CONF[c].label}</Badge>;
}

function StepIcon({ s }: { s: Step["status"] }) {
  if (s === "running") return <Loader2 className="size-4 animate-spin text-m-research" />;
  if (s === "done") return <Check className="size-4 text-emerald-600 dark:text-emerald-400" />;
  if (s === "failed") return <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />;
  if (s === "skipped") return <MinusCircle className="size-4 text-muted-foreground" />;
  return <Circle className="size-4 text-muted-foreground/50" />;
}

function Steps({ steps, compact }: { steps: Step[]; compact?: boolean }) {
  return (
    <ol className={cn("space-y-2", compact && "space-y-1.5")}>
      {steps.map((s) => (
        <li key={s.key} className="flex items-start gap-2.5 text-sm">
          <span className="mt-0.5"><StepIcon s={s.status} /></span>
          <div className="min-w-0 flex-1">
            <span className={cn("font-medium", s.status === "pending" && "text-muted-foreground")}>{s.label}</span>
            {s.ms != null && <span className="ml-2 text-xs tabular text-muted-foreground">{s.ms < 1000 ? `${s.ms}ms` : `${(s.ms / 1000).toFixed(1)}s`}</span>}
            {s.detail && <p className="mt-0.5 break-words text-xs text-muted-foreground">{s.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Bubble({ who, children }: { who: "user" | "analyst"; children: React.ReactNode }) {
  return (
    <div className={cn("flex gap-3", who === "user" && "flex-row-reverse")}>
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", who === "user" ? "bg-secondary text-secondary-foreground" : "bg-m-research/15 text-m-research")}>
        {who === "user" ? <User className="size-4" /> : <Sparkles className="size-4" />}
      </span>
      <div className={cn("min-w-0", who === "user" ? "max-w-[85%]" : "flex-1")}>{children}</div>
    </div>
  );
}

export function JobView({ id, onRerun, onDelete }: { id: string; onRerun: (job: Job) => void; onDelete: (id: string) => void }) {
  const [running, setRunning] = React.useState(true);
  const state = useApi<Job>(`/api/research/${id}`, { poll: running ? 1200 : undefined });
  const job = state.data;
  const nowRunning = !job || job.status === "queued" || job.status === "running";
  if (nowRunning !== running && !(state.error && !job)) setRunning(nowRunning);
  const [active, setActive] = React.useState<string | null>(null);
  const [factsOpen, setFactsOpen] = React.useState(false);
  const [howOpen, setHowOpen] = React.useState(false);

  React.useEffect(() => {
    if (!active) return;
    const el = document.getElementById(`fact-${id}-${active}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [active, id, factsOpen]);

  if (state.error && !job) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!job) return <div className="space-y-3"><Skeleton className="ml-auto h-12 w-2/3" /><Skeleton className="h-40" /></div>;

  const facts = (Array.isArray(job.facts) ? job.facts : []) as Fact[];
  const known = new Set(facts.map((f) => f.id));
  const unverified = job.citations?.filter((c) => c.type === "unverified") ?? [];
  const unknownRefs = job.citations?.filter((c) => c.type === "unknown_ref") ?? [];
  const range = `${dateShort(job.params.from)} – ${dateShort(job.params.to)}`;
  const cite = (fid: string) => {
    setActive(fid);
    setFactsOpen(true);
  };
  const elapsed = job.duration_ms != null ? `${(job.duration_ms / 1000).toFixed(1)}s` : null;

  return (
    <div className="space-y-6">
      <Bubble who="user">
        <div className="rounded-2xl rounded-tr-md bg-secondary px-4 py-3 text-secondary-foreground">
          <p className="font-medium">{job.question ?? job.title}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] opacity-80">
            <span>{job.assessment === "deep_research" ? "Deep Research" : job.title}</span>
            <span>· {range}</span>
            {job.params.compareFrom && <span>· vs previous period</span>}
            {job.params.focus && <span>· focus {job.params.focus.city ?? job.params.focus.region}</span>}
            {job.override && <span>· {job.override.provider}/{job.override.model}</span>}
          </div>
        </div>
      </Bubble>

      <Bubble who="analyst">
        {running ? (
          <Card className="p-5">
            <p className="mb-4 flex items-center gap-2 font-display font-semibold"><Loader2 className="size-4 animate-spin text-m-research" /> Working on it…</p>
            <Steps steps={job.steps} />
            <div className="mt-5 space-y-2"><Skeleton className="h-3 w-11/12" /><Skeleton className="h-3 w-4/5" /><Skeleton className="h-3 w-2/3" /></div>
          </Card>
        ) : job.status === "failed" ? (
          <div className="space-y-3">
            <ErrorState error={{ name: "Error", message: job.error ?? "This research run failed", hint: "Nothing was charged for the model if the failure happened before narration. Run it again, or pick a narrower date range." } as Error & { hint: string }} />
            <Steps steps={job.steps} compact />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => onRerun(job)}><RotateCcw /> Run again</Button>
              <Button size="sm" variant="ghost" onClick={() => onDelete(job.id)}><Trash2 /> Delete</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <ConfidenceBadge c={job.confidence} />
              {job.narrated_by === "llm" ? (
                <span className="inline-flex items-center gap-1"><Bot className="size-3.5" /> Narrated by {job.provider}/{job.model}{job.cost_usd != null ? ` · $${job.cost_usd.toFixed(4)}` : ""}{elapsed ? ` · ${elapsed}` : ""}</span>
              ) : (
                <span className="inline-flex items-center gap-1"><Cpu className="size-3.5" /> Rule-based summary — add an API key in Settings → Credentials for AI narration{elapsed ? ` · ${elapsed}` : ""}</span>
              )}
              {job.parts?.length > 1 && <span>· {job.parts.map((p) => p.name).join(" + ")}</span>}
            </div>

            {job.error && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{job.error}. The summary below is rule-based from the same facts.</span>
              </div>
            )}
            {(unverified.length > 0 || unknownRefs.length > 0) && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                <p className="flex items-center gap-2 font-semibold"><ShieldAlert className="size-4 text-amber-600 dark:text-amber-400" /> {unverified.length} number{unverified.length === 1 ? "" : "s"} in this text {unverified.length === 1 ? "doesn't" : "don't"} match any computed fact{unknownRefs.length ? ` · ${unknownRefs.length} citation${unknownRefs.length > 1 ? "s" : ""} to missing facts` : ""}</p>
                <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">
                  {unverified.slice(0, 6).map((u, i) => u.type === "unverified" && <li key={i}><b className="text-foreground">{u.text}</b> — “…{u.snippet}…”</li>)}
                </ul>
                <p className="mt-1.5 text-xs text-muted-foreground">Treat these as the model&apos;s own arithmetic or wording, not measured values.</p>
              </div>
            )}

            {job.kpis?.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {job.kpis.map((k, i) => (
                  <button key={i} type="button" onClick={() => k.factId && cite(k.factId)} className="rounded-xl border bg-card px-3 py-2 text-left transition hover:border-m-research/40">
                    <p className="text-[11px] font-semibold text-muted-foreground">{k.label}</p>
                    <p className="flex items-baseline gap-1.5 font-display text-lg font-bold tabular">
                      {showValue(k.value, k.unit)}
                      {k.delta != null && (
                        <span className={cn("inline-flex items-center text-xs font-bold", k.delta >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
                          {k.delta >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
                          {Math.abs(k.delta)}{k.deltaUnit === "pts" ? " pts" : "%"}
                        </span>
                      )}
                    </p>
                  </button>
                ))}
              </div>
            )}

            <Card className="p-5 sm:p-6">
              <Markdown text={job.narrative ?? ""} onCite={cite} activeFact={active} knownFacts={known} />
            </Card>

            {job.charts?.length > 0 && (
              <div className="grid gap-4 md:grid-cols-2">
                {job.charts.map((c, i) => (
                  <Card key={i} className={cn("p-4", (c.type === "table" || c.type === "heatmap") && "md:col-span-2")}>
                    <p className="font-display text-sm font-semibold">{c.title}</p>
                    {c.subtitle && <p className="text-xs text-muted-foreground">{c.subtitle}</p>}
                    <Chart spec={c} className="mt-3" />
                  </Card>
                ))}
              </div>
            )}

            {job.caveats?.length > 0 && (
              <Card className="p-4">
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><AlertTriangle className="size-4 text-amber-500" /> Caveats</p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{job.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>
              </Card>
            )}

            <Card className="overflow-hidden">
              <button type="button" onClick={() => setFactsOpen((o) => !o)} className="flex w-full items-center gap-2 p-4 text-left text-sm font-semibold">
                <Database className="size-4 text-m-research" /> Facts table <span className="font-normal text-muted-foreground">· {facts.length} computed values the narrative may cite</span>
                <ChevronDown className={cn("ml-auto size-4 transition-transform", factsOpen && "rotate-180")} />
              </button>
              {factsOpen && (
                <div className="max-h-[420px] overflow-auto border-t scrollbar-thin">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead className="sticky top-0 bg-card">
                      <tr className="border-b text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                        <th className="px-3 py-2">Id</th><th className="px-3 py-2">Fact</th><th className="px-3 py-2 text-right">Value</th><th className="px-3 py-2">Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {facts.map((f) => (
                        <tr key={f.id} id={`fact-${id}-${f.id}`} className={cn("border-b last:border-0 transition-colors", active === f.id && "bg-m-research/12")}>
                          <td className="px-3 py-1.5 font-mono text-xs font-semibold text-m-research">{f.id}</td>
                          <td className="px-3 py-1.5">{f.label}</td>
                          <td className="px-3 py-1.5 text-right font-semibold tabular">{showValue(f.value, f.unit)}</td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">{f.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setHowOpen((o) => !o)}><ChevronDown className={cn("transition-transform", howOpen && "rotate-180")} /> How this was produced</Button>
              <Button size="sm" variant="ghost" onClick={() => onRerun(job)}><RotateCcw /> Run again</Button>
              <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => onDelete(job.id)}><Trash2 /> Delete</Button>
            </div>
            {howOpen && (
              <Card className="p-4">
                <Steps steps={job.steps} compact />
                <p className="mt-3 text-xs text-muted-foreground">
                  Every number was computed in SQL from the rollup tables; the model saw only the facts table and was told to quote, not compute. {job.verification?.checked != null && `${job.verification.checked} numbers in the text were checked against the facts.`}
                  {job.tokens_in != null && ` Tokens: ${job.tokens_in} in / ${job.tokens_out} out.`}
                </p>
              </Card>
            )}
          </div>
        )}
      </Bubble>
    </div>
  );
}
