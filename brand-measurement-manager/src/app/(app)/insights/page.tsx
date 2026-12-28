"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDot, Clock, History, Lightbulb, ListChecks, Loader2, MessagesSquare, Play, ShieldCheck, Sparkles, Target, TrendingUp, Users2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/form";
import { Async, EmptyState, NothingYet } from "@/components/ui/states";
import { useIsClient } from "@/components/shell/app-shell";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure } from "@/lib/period";
import type { CouncilFinding, CouncilRun, CouncilSection, Fact, Period } from "@/lib/measure";
import { ago, cn, ink, money, num } from "@/lib/utils";

/** A fact in the app's number style where its unit is certain; otherwise the text the server wrote.
 *  ponytail: currency facts carry no currency code and percentage facts mix fractions and whole percents, so both keep `display`. */
const factText = (f: Fact) =>
  f.value == null || !isFinite(f.value) ? f.display
  : f.unit === "count" || f.unit === "people" ? num(f.value, "int", { short: true })
  : f.unit === "x" ? num(f.value, "x")
  : f.display;

const A = "var(--m-settings)";
type Seat = { seat: string; provider: string; model: string };
type Job = { id: string; status: "running" | "done" | "failed"; log: string[]; error: string | null; started_at: string; result: { run_id: string; gaps: string[]; areas: { key: string; label: string; facts: number; ok: boolean; error?: string }[] } | null };
type HistoryRow = { id: string; section: string; from: string; to: string; question: string; mode: "council" | "rules"; cost_usd: number | null; created_at: string; headline: string | null; analysts: number };
type State = {
  campaign: { id: string; name: string; brand: string; is_demo: boolean }; period: Period; section: CouncilSection;
  sections: { key: CouncilSection; label: string }[];
  bench: { mode: "all_labs" | "anthropic_only"; keys: { openrouter: boolean; anthropic: boolean; off: boolean }; seats: Seat[] };
  can_run: boolean; can_configure: boolean; run: CouncilRun | null; job: Job | null; history: HistoryRow[];
};

const KIND: Record<CouncilFinding["kind"], { label: string; icon: React.ComponentType<{ className?: string }>; variant: "success" | "danger" | "info" | "muted" }> = {
  win: { label: "Win", icon: TrendingUp, variant: "success" },
  risk: { label: "Risk", icon: AlertTriangle, variant: "danger" },
  opportunity: { label: "Opportunity", icon: Target, variant: "info" },
  learning: { label: "Learning", icon: Lightbulb, variant: "muted" },
};
const HORIZON = { now: "Do now", next: "Do next", later: "Later" } as const;
const lab = (model: string, provider: string) => {
  const m = model.toLowerCase();
  return m.includes("claude") ? "Anthropic" : m.includes("gpt") || m.includes("openai") ? "OpenAI" : m.includes("gemini") || m.includes("google") ? "Google" : m.includes("deepseek") ? "DeepSeek" : m.includes("qwen") ? "Alibaba" : provider;
};
const shortModel = (model: string) => model.split("/").pop() ?? model;

/** Very small markdown: paragraphs, bullet lists and **bold** — the chair writes nothing else. */
function Prose({ text }: { text: string }) {
  const bold = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : <React.Fragment key={i}>{p}</React.Fragment>));
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.every((l) => /^[-*•]\s+/.test(l))) return <ul key={i} className="list-disc space-y-1 pl-5">{lines.map((l, j) => <li key={j}>{bold(l.replace(/^[-*•]\s+/, ""))}</li>)}</ul>;
        if (/^#{1,4}\s+/.test(lines[0] ?? "")) return <div key={i}><p className="font-display text-base font-bold">{lines[0].replace(/^#{1,4}\s+/, "")}</p>{lines.length > 1 && <p className="mt-1">{bold(lines.slice(1).join(" "))}</p>}</div>;
        return <p key={i}>{bold(lines.join(" "))}</p>;
      })}
    </div>
  );
}

function FindingCard({ f, facts }: { f: CouncilFinding; facts: Map<string, Fact> }) {
  const k = KIND[f.kind] ?? KIND.learning;
  const [open, setOpen] = React.useState(false);
  const ev = f.evidence.map((id) => facts.get(id)).filter(Boolean) as Fact[];
  return (
    <Card className="overflow-hidden">
      <CardContent className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={k.variant}><k.icon /> {k.label}</Badge>
          <Badge variant="outline"><Clock /> {HORIZON[f.horizon] ?? "Do next"}</Badge>
          <Badge variant={f.confidence === "high" ? "success" : f.confidence === "low" ? "warning" : "muted"}>{f.confidence} confidence</Badge>
          {f.of > 0 && <Badge variant="default"><Users2 /> {f.agree} of {f.of} analysts</Badge>}
        </div>
        <h3 className="mt-3 font-display text-lg font-bold leading-snug">{f.title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{f.body}</p>
        {f.action && (
          <div className="mt-3 rounded-xl border-l-4 bg-muted/50 px-3 py-2 text-sm" style={{ borderColor: A }}>
            <span className="font-semibold">Recommended: </span>{f.action}
          </div>
        )}
        {f.dissent && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300"><span className="font-semibold">A different view: </span>{f.dissent}</p>}
        {ev.length > 0 && (
          <>
            <button onClick={() => setOpen((o) => !o)} className="mt-3 flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground" aria-expanded={open}>
              <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} /> {ev.length} {ev.length === 1 ? "figure" : "figures"} behind this
            </button>
            {open && (
              <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
                {ev.map((e) => (
                  <li key={e.id} className="flex items-baseline justify-between gap-3 rounded-lg border px-2.5 py-1.5 text-xs">
                    <span className="text-muted-foreground">{e.label}{e.basis && e.basis !== "observed" ? ` (${e.basis})` : ""}</span>
                    <span className="tabular font-semibold whitespace-nowrap">{factText(e)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RunView({ run }: { run: CouncilRun }) {
  const facts = React.useMemo(() => new Map(run.facts.map((f) => [f.id, f])), [run.facts]);
  const [showFacts, setShowFacts] = React.useState(false);
  const s = run.synthesis;
  const analysts = run.panel.filter((p) => p.seat !== "Chair" && p.seat !== "Verifier");
  const answered = analysts.filter((p) => p.ok).length;
  const groups = React.useMemo(() => {
    const g = new Map<string, Fact[]>();
    for (const f of run.facts) { const k = f.group || "Facts"; g.set(k, [...(g.get(k) ?? []), f]); }
    return [...g.entries()];
  }, [run.facts]);
  if (!s) return <EmptyState icon={MessagesSquare} title="This read produced no findings" body="The council could not agree on anything the facts support. Try a longer period." />;
  return (
    <div className="space-y-5">
      <Card className="overflow-hidden border-0 text-white shadow-lg" style={{ background: `linear-gradient(135deg, ${A}, var(--m-overview))` }}>
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-white/85">
            <Sparkles className="size-4" />
            {run.mode === "council" ? `${answered} of ${analysts.length} analysts answered` : "Read by rules — no model was reachable"}
            <span>·</span><span>{periodLabel({ from: run.from, to: run.to })}</span>
            <span>·</span><span>{ago(run.created_at)}</span>
            {run.cost_usd != null && run.cost_usd > 0 && <><span>·</span><span className="tabular">{money(run.cost_usd, "USD")} model cost</span></>}
          </div>
          {run.question && <p className="mt-3 text-sm italic text-white/85">“{run.question}”</p>}
          <h2 className="mt-2 font-display text-2xl font-bold leading-tight sm:text-[28px]">{s.headline}</h2>
        </CardContent>
      </Card>

      {s.summary_md && <Card><CardContent className="p-5"><Prose text={s.summary_md} /></CardContent></Card>}

      <div className="grid gap-4 lg:grid-cols-2">
        {s.findings.map((f, i) => <FindingCard key={i} f={f} facts={facts} />)}
      </div>

      {(s.decisions.length > 0 || s.watchouts.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {s.decisions.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2 text-base"><ListChecks className="size-4" style={{ color: A }} /> Decisions for the team</CardTitle></CardHeader>
              <CardContent><ol className="list-decimal space-y-2 pl-5 text-sm">{s.decisions.map((d, i) => <li key={i}>{d}</li>)}</ol></CardContent>
            </Card>
          )}
          {s.watchouts.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2 text-base"><AlertTriangle className="size-4 text-amber-500" /> Read with care</CardTitle></CardHeader>
              <CardContent><ul className="list-disc space-y-2 pl-5 text-sm">{s.watchouts.map((d, i) => <li key={i}>{d}</li>)}</ul></CardContent>
            </Card>
          )}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><Users2 className="size-4" style={{ color: A }} /> Who sat on this read</CardTitle>
          <CardDescription>Each analyst read the same facts on its own, as a different specialist. The chair merged the reads and counted agreement.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {run.panel.map((p, i) => (
              <div key={i} className="flex items-start gap-2.5 rounded-xl border p-3">
                {p.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />}
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{p.seat}</p>
                  <p className="truncate text-xs text-muted-foreground">{lab(p.model, p.provider)} · {shortModel(p.model)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{p.ok ? `${p.findings} ${p.findings === 1 ? "point" : "points"} · ${(p.ms / 1000).toFixed(1)} s` : p.error || "Did not answer"}</p>
                </div>
              </div>
            ))}
          </div>
          {run.verification && (
            <div className="flex items-start gap-2.5 rounded-xl bg-muted/50 p-3 text-sm">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              <div>
                <p><span className="font-semibold">{run.verification.checked} findings checked against the facts</span>{run.verification.by ? ` by ${lab(run.verification.by.model, run.verification.by.provider)} (${shortModel(run.verification.by.model)})` : " by the number guard"}; {run.verification.rejected.length} removed.</p>
                {run.verification.rejected.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">{run.verification.rejected.slice(0, 6).map((r, i) => <li key={i}>{r.finding}: {r.reason}</li>)}</ul>}
              </div>
            </div>
          )}
          <button onClick={() => setShowFacts((o) => !o)} className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground" aria-expanded={showFacts}>
            <ChevronDown className={cn("size-3.5 transition-transform", showFacts && "rotate-180")} /> The {run.facts.length} facts the council was given
          </button>
          {showFacts && (
            <div className="grid gap-4 md:grid-cols-2">
              {groups.map(([g, fs]) => (
                <div key={g}>
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{g}</p>
                  <ul className="divide-y rounded-xl border">
                    {fs.map((f) => (
                      <li key={f.id} className="flex items-baseline justify-between gap-3 px-3 py-1.5 text-xs">
                        <span className="text-muted-foreground">{f.label}{f.basis && f.basis !== "observed" ? <Badge variant="warning" className="ml-1.5">{f.basis}</Badge> : null}</span>
                        <span className="tabular font-semibold whitespace-nowrap">{factText(f)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function InsightsPage() {
  const client = useIsClient();
  const m = useMeasure();
  const [section, setSection] = React.useState<CouncilSection>("overview");
  const [question, setQuestion] = React.useState("");
  const [asked, setAsked] = React.useState("");
  const [past, setPast] = React.useState<CouncilRun | null>(null);
  const [starting, setStarting] = React.useState(false);
  const effective: CouncilSection = asked ? "custom" : section;
  const url = m.withP(`/api/measure/council?section=${effective}${asked ? `&q=${encodeURIComponent(asked)}` : ""}`);
  const [polling, setPolling] = React.useState(false);
  const state = useApi<State>(url, { poll: polling ? 2500 : undefined });
  const running = state.data?.job?.status === "running";
  React.useEffect(() => { setPolling(!!running); }, [running]);
  const failed = state.data?.job?.status === "failed" && (!state.data.run || state.data.job.started_at > state.data.run.created_at);

  const convene = async (q = "") => {
    if (!url) return;
    setStarting(true); setPast(null);
    try {
      const text = q.trim();
      setAsked(text);
      await api.post(m.withP("/api/measure/council")!, { section: text ? "custom" : section, question: text || undefined });
      setPolling(true); state.reload();
    } catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
    finally { setStarting(false); }
  };
  const openPast = async (id: string) => {
    try { setPast(await api.get<CouncilRun>(`/api/measure/council/${id}`)); window.scrollTo({ top: 0, behavior: "smooth" }); }
    catch (e) { toast.error((e as Error).message); }
  };
  const setMode = async (mode: "all_labs" | "anthropic_only") => {
    try { await api.patch("/api/measure/council", { mode }); toast.success(mode === "all_labs" ? "The council now uses every lab" : "The council now uses Anthropic models only"); state.reload(); }
    catch (e) { const err = e as ApiClientError; toast.error(err.message, { description: err.hint }); }
  };

  return (
    <>
      <PageHeader title="Insight council" icon={MessagesSquare} accent={A} actions={<MeasureBar m={m} compare={false} />}
        description="Several models from different labs read the same measured facts, each as a different specialist. A chair merges what they found, counts who agrees, and a separate check removes anything the numbers do not support." />
      {!m.loading && !m.campaign ? <NoCampaign what="the insight council" /> : (
        <Async state={state}>
          {(d) => {
            const run = past ?? d.run;
            const noKeys = d.bench.seats.length === 0;
            return (
              <div className="space-y-5">
                <Card>
                  <CardContent className="space-y-4 p-4 sm:p-5">
                    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="What to read">
                      {d.sections.map((s) => (
                        <button key={s.key} role="tab" aria-selected={!asked && section === s.key} onClick={() => { setSection(s.key); setAsked(""); setPast(null); }}
                          className={cn("rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors", !asked && section === s.key ? "ink-bg border-transparent text-white" : "bg-card text-muted-foreground hover:bg-muted")}
                          style={!asked && section === s.key ? ink(A) : undefined}>{s.label}</button>
                      ))}
                    </div>
                    {/* A client reads past reads: the section tabs only, no question box, no buttons. */}
                    {!client && <>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={1} maxLength={600} placeholder="Or ask the council a question — for example: which narrative should carry next quarter's awareness push?" className="min-h-10 flex-1" aria-label="A question for the council" />
                      {d.can_run && <div className="flex gap-2">
                        {question.trim() && <Button variant="outline" disabled={running || starting} onClick={() => convene(question)}><MessagesSquare /> Ask</Button>}
                        <Button variant="brand" disabled={running || starting} onClick={() => convene("")}>
                          {running || starting ? <Loader2 className="animate-spin" /> : <Play />} {d.run && !asked ? "Read again" : "Convene the council"}
                        </Button>
                      </div>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {noKeys ? (
                        <Badge variant="warning" className="whitespace-normal rounded-xl text-left"><AlertTriangle className="shrink-0" /> {d.bench.keys.off ? "Model calls are switched off on this server" : "No model key is saved for this brand"} — the read is written by rules from the same facts</Badge>
                      ) : (
                        <>
                          <span className="font-semibold text-foreground">On the bench:</span>
                          {d.bench.seats.map((s) => <Badge key={s.seat} variant="outline"><CircleDot /> {s.seat} · {lab(s.model, s.provider)}</Badge>)}
                        </>
                      )}
                      {d.can_configure && !d.bench.keys.off && (
                        <button className="ml-auto font-semibold underline-offset-2 hover:underline" onClick={() => setMode(d.bench.mode === "all_labs" ? "anthropic_only" : "all_labs")}>
                          {d.bench.mode === "all_labs" ? "Keep this brand's facts on Anthropic only" : "Use every lab again"}
                        </button>
                      )}
                    </div>
                    {!d.can_run && <p className="text-xs text-muted-foreground">Your role can read past council reads but cannot start one.</p>}
                    </>}
                  </CardContent>
                </Card>

                {running && d.job && (
                  <Card>
                    <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Loader2 className="size-4 animate-spin" style={{ color: A }} /> The council is reading</CardTitle>
                      <CardDescription>This takes a minute or two. You can leave the page; the read is saved when it finishes.</CardDescription></CardHeader>
                    <CardContent>
                      <ol className="max-h-64 space-y-1 overflow-y-auto rounded-xl bg-muted/50 p-3 font-mono text-xs" aria-live="polite">
                        {d.job.log.length ? d.job.log.map((l, i) => <li key={i}>{l}</li>) : <li>Starting…</li>}
                      </ol>
                    </CardContent>
                  </Card>
                )}
                {failed && !running && d.job && (
                  <Card className="border-rose-500/40">
                    <CardContent className="flex items-start gap-3 p-4 text-sm">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-500" />
                      <div><p className="font-semibold">The last read did not finish</p><p className="text-muted-foreground">{d.job.error}</p></div>
                    </CardContent>
                  </Card>
                )}

                {past && <div className="flex items-center gap-2 text-sm"><Badge variant="info"><History /> A past read</Badge><button className="font-semibold underline-offset-2 hover:underline" onClick={() => setPast(null)}>Back to the current one</button></div>}
                {run ? <RunView run={run} /> : !running && (client ? <NothingYet /> :
                  <EmptyState icon={MessagesSquare} title="No read of this section for this period yet"
                    body="Convene the council to get the findings, the decisions they point to, and how many analysts agree on each."
                    action={d.can_run ? <Button variant="brand" onClick={() => convene("")} disabled={starting}><Play /> Convene the council</Button> : undefined} />
                )}

                {d.job?.status === "done" && d.job.result?.gaps?.length ? (
                  <Card>
                    <CardHeader><CardTitle className="text-base">What could not be measured</CardTitle><CardDescription>The council was told about these gaps; nothing was filled in.</CardDescription></CardHeader>
                    <CardContent><ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">{d.job.result.gaps.slice(0, 12).map((g, i) => <li key={i}>{g}</li>)}</ul></CardContent>
                  </Card>
                ) : null}

                {d.history.length > 0 && (
                  <Card>
                    <CardHeader><CardTitle className="flex items-center gap-2 text-base"><History className="size-4" style={{ color: A }} /> Earlier reads</CardTitle></CardHeader>
                    <CardContent className="divide-y p-0">
                      {d.history.map((h) => (
                        <button key={h.id} onClick={() => openPast(h.id)} className="flex w-full flex-col gap-1 px-5 py-3 text-left hover:bg-muted/50 sm:flex-row sm:items-center sm:gap-3">
                          <Badge variant="outline" className="w-fit">{d.sections.find((s) => s.key === h.section)?.label ?? "Question"}</Badge>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">{h.question || h.headline || "—"}</span>
                          <span className="tabular shrink-0 text-xs text-muted-foreground">{periodLabel({ from: h.from, to: h.to })} · {h.mode === "council" ? `${h.analysts} analysts` : "rules"} · {ago(h.created_at)}</span>
                        </button>
                      ))}
                    </CardContent>
                  </Card>
                )}
              </div>
            );
          }}
        </Async>
      )}
    </>
  );
}
