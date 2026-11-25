"use client";
import * as React from "react";
import { toast } from "sonner";
import { ArrowUp, BookOpenCheck, BrainCircuit, ChevronDown, Database, Globe, Loader2, MessageSquarePlus, ShieldCheck, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { Markdown } from "@/components/markdown";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn } from "@/lib/utils";

type ModelCard = { predicts?: string; algorithm?: string; holdout_accuracy?: number; baseline_accuracy?: number; baseline?: string; status?: string; accuracy_definition?: string; period_total_accuracy?: number; tuning_rounds?: number; configurations_tried?: number; why_below_target?: string[] };
type Detail = {
  mode: "llm" | "rules"; intent: { past: boolean; predict: boolean; sites: string[] }; sources: { n: number; source: string; title: string; excerpt: string }[];
  confidence: { level: "High" | "Medium" | "Low"; score: number; reasons: string[] }; confidence_reason: string; assumptions: string[]; next_steps: string[]; follow_ups: string[];
  verification: { verdict: string | null; issues: { claim: string; problem: string; fix: string }[]; revised: boolean } | null; numbers: { total: number; traced: number; untraced: string[] };
  tools: { analysis: { rows?: number; window?: { from: string; to: string }; note?: string } | null; model: { status?: string; note?: string | null; campaign_weeks?: number | null; reg: ModelCard | null; clf: ModelCard | null } | null; scrape: Record<string, { pages: number; method: string; gaps: string[] }> | null };
  models: { role: string; provider: string; model: string; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number }[];
};
type Msg = { id: string; question: string; status: "running" | "done" | "error"; steps: { at: string; msg: string }[]; answer: string | null; detail: Detail | null; error: string | null; cost_usd: number | null; ms: number | null; created_at: string };
type Data = {
  campaign: { id: string; name: string; brand: string; currency: string; competitors: string[] }; threads: { id: string; title: string; updated_at: string; n: number }[]; thread: string | null; messages: Msg[];
  llm: { off: boolean; openrouter: boolean; anthropic: boolean }; kb: { passages: number; built_at: string | null; by_source: { source: string; n: number }[]; model: { status: string | null; trained_at: string | null; reg: number | null; clf: number | null } | null };
  routes: { planner: string; answer: string; check: string };
};

const SOURCE: Record<string, string> = { agent: "agent findings", plan: "media plan", past: "past campaign data", brief: "brief", review: "plan reviews", document: "uploaded documents", competitor_ads: "competitor ads", ga4: "website analytics", gsc: "search queries", leads: "lead model", scrape: "live site readings" };
const CONF: Record<string, string> = { High: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", Medium: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300", Low: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" };
const pc = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

function ModelLine({ label, m }: { label: string; m: ModelCard }) {
  const ok = m.status === "ready";
  return (
    <div className="rounded-xl border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2"><b className="text-sm">{label}</b><Badge variant={ok ? "success" : "warning"}>{pc(m.holdout_accuracy)} on unseen weeks — {ok ? "meets the 95% target" : "below the 95% target"}</Badge></div>
      <p className="mt-1 text-xs text-muted-foreground">Predicts {m.predicts}. Best of {m.configurations_tried} configurations over {m.tuning_rounds} tuning rounds: <b className="text-foreground">{m.algorithm?.replace(/_/g, " ")}</b>. Baseline ({m.baseline}): {pc(m.baseline_accuracy)}.{m.period_total_accuracy != null ? ` Whole hold-out period total within ${pc(1 - m.period_total_accuracy)}.` : ""}</p>
      {m.accuracy_definition && <p className="mt-0.5 text-[11px] text-muted-foreground">Accuracy = {m.accuracy_definition}.</p>}
      {!ok && m.why_below_target?.length ? <ul className="mt-1 list-disc pl-5 text-xs text-amber-700 dark:text-amber-300">{m.why_below_target.map((w, k) => <li key={k}>{w}</li>)}</ul> : null}
    </div>
  );
}

function Answer({ m, onAsk }: { m: Msg; onAsk: (q: string) => void }) {
  const [open, setOpen] = React.useState(false);
  const d = m.detail;
  if (m.status === "running")
    return (
      <Card><CardContent className="p-4">
        <p className="flex items-center gap-2 text-sm font-semibold"><Loader2 className="size-4 animate-spin text-[var(--m-aiq)]" /> AIQ is working on it</p>
        <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-muted-foreground">{m.steps.slice(-7).map((s, k) => <li key={k}>{s.msg}</li>)}</ul>
      </CardContent></Card>
    );
  if (m.status === "error") return <Card><CardContent className="flex items-start gap-2 p-4 text-sm text-rose-700 dark:text-rose-300"><TriangleAlert className="mt-0.5 size-4 shrink-0" /> This question could not be answered: {m.error ?? "unknown error"}</CardContent></Card>;
  return (
    <Card className="glow-card" style={{ "--glow": "var(--m-aiq)" } as React.CSSProperties}>
      <CardContent className="space-y-3 p-5">
        <Markdown>{m.answer ?? ""}</Markdown>
        {d && d.next_steps.length > 0 && <div className="rounded-xl border bg-muted/30 p-3"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Next steps</p><ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm marker:font-semibold marker:text-primary">{d.next_steps.map((s, k) => <li key={k}>{s}</li>)}</ol></div>}
        {d && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs">
            <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-bold", CONF[d.confidence.level])}><ShieldCheck className="size-3.5" /> {d.confidence.level} confidence</span>
            {d.mode === "rules" && <Badge variant="warning">Evidence only — no model</Badge>}
            {d.verification?.verdict && <Badge variant={d.verification.verdict === "supported" ? "success" : d.verification.verdict === "unsupported" ? "danger" : "info"}>Checked: {d.verification.verdict.replace("_", " ")}{d.verification.revised ? " · revised" : ""}</Badge>}
            {d.tools.analysis?.rows ? <Badge variant="muted"><Database className="mr-1 size-3" />{d.tools.analysis.rows.toLocaleString("en-IN")} rows analysed</Badge> : null}
            {d.tools.model?.reg || d.tools.model?.clf ? <Badge variant="muted"><BrainCircuit className="mr-1 size-3" />pattern models</Badge> : null}
            {d.tools.scrape ? <Badge variant="muted"><Globe className="mr-1 size-3" />read live: {Object.keys(d.tools.scrape).join(", ")}</Badge> : null}
            <span className="text-muted-foreground">{d.sources.length} sources{m.ms ? ` · ${(m.ms / 1000).toFixed(0)}s` : ""}{m.cost_usd ? ` · $${m.cost_usd.toFixed(3)}` : ""}</span>
            <button onClick={() => setOpen(!open)} className="ml-auto inline-flex items-center gap-1 font-semibold text-primary hover:underline" aria-expanded={open}>How this was answered <ChevronDown className={cn("size-3.5 transition", open && "rotate-180")} /></button>
          </div>
        )}
        {d && open && (
          <div className="space-y-4 rounded-xl border bg-muted/20 p-4 text-sm animate-fade-up">
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Why {d.confidence.level.toLowerCase()} confidence (score {d.confidence.score})</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{d.confidence.reasons.map((r, k) => <li key={k}>{r}</li>)}{d.confidence_reason && <li>The strategist model's own note: {d.confidence_reason}</li>}</ul></div>
            {d.assumptions.length > 0 && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Assumptions</p><ul className="mt-1 list-disc space-y-0.5 pl-5">{d.assumptions.map((r, k) => <li key={k}>{r}</li>)}</ul></div>}
            {d.verification && d.verification.issues.length > 0 && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Points the independent check raised{d.verification.revised ? " (the answer was revised for these)" : ""}</p><ul className="mt-1 list-disc space-y-0.5 pl-5">{d.verification.issues.map((r, k) => <li key={k}><b>{r.claim}</b> — {r.problem}</li>)}</ul></div>}
            {d.numbers.untraced.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">Figures in the answer not found verbatim in the evidence (they may be sums or rounded values — check them): {d.numbers.untraced.join(", ")}</p>}
            {(d.tools.model?.reg || d.tools.model?.clf) && <div className="space-y-2"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Pattern models used</p>{d.tools.model.reg && <ModelLine label="Lead prediction (regression)" m={d.tools.model.reg} />}{d.tools.model.clf && <ModelLine label="Efficient-week classification" m={d.tools.model.clf} />}</div>}
            {d.tools.model?.note && !d.tools.model.reg && <p className="text-xs text-muted-foreground">Pattern models: {d.tools.model.note}</p>}
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Sources</p>
              <ul className="mt-1 space-y-1.5">{d.sources.map((s) => <li key={s.n} className="rounded-lg border bg-card p-2"><p className="text-xs font-semibold"><span className="mr-1 rounded bg-primary/10 px-1 text-primary">S{s.n}</span>{s.title}</p><p className="mt-0.5 line-clamp-3 text-xs text-muted-foreground">{s.excerpt}</p></li>)}</ul></div>
            {d.models.length > 0 && <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Models</p><ul className="mt-1 space-y-0.5 text-xs tabular text-muted-foreground">{d.models.map((x, k) => <li key={k}><b className="text-foreground">{x.role}</b> — {x.model} ({x.provider}) · {x.tokens_in.toLocaleString()}→{x.tokens_out.toLocaleString()} tokens · {(x.ms / 1000).toFixed(1)}s{x.cost_usd != null ? ` · $${x.cost_usd.toFixed(4)}` : ""}</li>)}</ul></div>}
            <div><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Work log</p><ul className="mt-1 space-y-0.5 font-mono text-[11px] text-muted-foreground">{m.steps.map((s, k) => <li key={k}>{s.msg}</li>)}</ul></div>
          </div>
        )}
        {d && d.follow_ups.length > 0 && <div className="flex flex-wrap gap-2">{d.follow_ups.map((f) => <button key={f} onClick={() => onAsk(f)} className="rounded-full border bg-card px-3 py-1.5 text-left text-xs font-medium hover:border-[var(--m-aiq)] hover:bg-muted">{f}</button>)}</div>}
      </CardContent>
    </Card>
  );
}

export default function AiqPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const [thread, setThread] = React.useState<string | null>(null);
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Data>(campaignId ? `/api/aiq?c=${campaignId}${thread ? `&t=${thread}` : ""}` : null, { poll: poll || undefined });
  const [q, setQ] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const end = React.useRef<HTMLDivElement>(null);
  const d = state.data;
  const running = !!d?.messages.some((m) => m.status === "running");
  React.useEffect(() => setPoll(running ? 2000 : 0), [running]);
  const count = d?.messages.length ?? 0, lastStatus = d?.messages[count - 1]?.status;
  React.useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [count, lastStatus]);
  React.useEffect(() => setThread(null), [campaignId]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || !campaignId || busy || running) return;
    setBusy(true);
    try {
      const r = await api.post<{ threadId: string }>("/api/aiq", { campaignId, threadId: thread, question });
      setQ("");
      setPoll(2000);
      if (r.threadId !== thread) setThread(r.threadId); else state.reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!window.confirm("Delete this conversation?")) return;
    await api.del(`/api/aiq?c=${campaignId}&t=${id}`).catch((e) => toast.error((e as ApiClientError).message));
    if (thread === id) setThread(null); else state.reload();
  }

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Sparkles} accent="var(--m-aiq)" title="AIQ" /><NoCampaign what="AIQ" /></>;
  const comp = d?.campaign.competitors[0];
  const starters = [
    "Which past campaigns and audiences gave the cheapest leads, and which wasted money?",
    "Is the lead target in this plan realistic? What do the pattern models predict line by line?",
    comp ? `What is ${comp} doing in its advertising, and how sure are we of that?` : "What are the competitors doing in their advertising, and how sure are we of that?",
    "Walk me through setting up the retargeting line in Meta Ads Manager, step by step.",
    "Why is the budget split across funnel stages the way it is? Would you change it?",
    "Where is the plan most likely to miss its CPL, and what would you do in week one to catch it?",
  ];
  const hasModel = d ? !d.llm.off && (d.llm.anthropic || d.llm.openrouter) : true;
  return (
    <div>
      <PageHeader icon={Sparkles} accent="var(--m-aiq)" title="AIQ" description={`Ask anything about ${campaign.brand} — past performance, the brand, competitors, the plan and every line in it, and how to execute it in the platforms. Answers are built from what is stored, computed in code and checked by a second model.`}
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      {d && (
        <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border bg-card p-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><BookOpenCheck className="size-4 text-[var(--m-aiq)]" /><b className="text-foreground">{d.kb.passages.toLocaleString("en-IN")} passages</b> indexed{d.kb.built_at ? ` · refreshed ${ago(d.kb.built_at)}` : ""}</span>
          <span className="min-w-0 flex-1 basis-64 truncate">{d.kb.by_source.map((s) => `${s.n} ${SOURCE[s.source] ?? s.source}`).join(" · ") || "Nothing stored yet — run the campaign builder."}</span>
          <span className="inline-flex items-center gap-1.5"><BrainCircuit className="size-4" />{d.kb.model?.reg != null || d.kb.model?.clf != null ? <>Pattern models on unseen weeks: leads <b className="text-foreground">{pc(d.kb.model.reg)}</b> · efficiency <b className="text-foreground">{pc(d.kb.model.clf)}</b></> : "Pattern models train on the first forecasting question"}</span>
          <span>{hasModel ? <>Strategist <b className="text-foreground">{d.routes.answer}</b> · check <b className="text-foreground">{d.routes.check.split("/").pop()}</b></> : <span className="text-amber-700 dark:text-amber-300">No model key — answers are evidence only</span>}</span>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
        <aside className="space-y-2">
          <Button variant="brand" className="w-full" onClick={() => setThread(null)}><MessageSquarePlus /> New conversation</Button>
          <div className="max-h-[60vh] space-y-1 overflow-y-auto scrollbar-thin">
            {d?.threads.map((t) => (
              <div key={t.id} className={cn("group flex items-start gap-1 rounded-xl border p-2 text-left text-sm transition", t.id === thread ? "border-[var(--m-aiq)] bg-[color-mix(in_oklab,var(--m-aiq)_8%,transparent)]" : "bg-card hover:bg-muted")}>
                <button className="min-w-0 flex-1 text-left" onClick={() => setThread(t.id)}><span className="line-clamp-2 font-medium">{t.title}</span><span className="text-[11px] text-muted-foreground">{t.n} question{t.n === 1 ? "" : "s"} · {ago(t.updated_at)}</span></button>
                <button onClick={() => remove(t.id)} aria-label="Delete conversation" className="rounded p-1 text-muted-foreground opacity-0 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"><Trash2 className="size-3.5" /></button>
              </div>
            ))}
            {d && !d.threads.length && <p className="px-1 text-xs text-muted-foreground">No conversations yet.</p>}
          </div>
        </aside>
        <section className="min-w-0 space-y-4">
          {!d && <LoadingBlock rows={4} />}
          {d && !thread && (
            <Card><CardContent className="space-y-3 p-5">
              <p className="font-display text-lg font-bold">What do you want to know about {campaign.brand}?</p>
              <p className="text-sm text-muted-foreground">AIQ searches everything stored for this brand, cuts the past data in pandas, applies tested pattern models when the question is about the future, reads a site live when it needs today's facts — and tells you how confident it is and why.</p>
              <div className="grid gap-2 sm:grid-cols-2">{starters.map((s) => <button key={s} onClick={() => send(s)} disabled={busy} className="rounded-xl border bg-card p-3 text-left text-sm font-medium transition hover:border-[var(--m-aiq)] hover:bg-muted disabled:opacity-50">{s}</button>)}</div>
            </CardContent></Card>
          )}
          {d?.messages.map((m) => (
            <div key={m.id} className="space-y-2">
              <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-sm font-medium text-white shadow-sm" style={{ background: "var(--m-aiq)" }}><p className="whitespace-pre-wrap">{m.question}</p></div>
              <Answer m={m} onAsk={send} />
            </div>
          ))}
          <div ref={end} />
          <form onSubmit={(e) => { e.preventDefault(); send(q); }} className="sticky bottom-3 z-10 flex items-end gap-2 rounded-2xl border bg-card p-2 shadow-lg">
            <Textarea aria-label="Your question" rows={2} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Ask about ${campaign.brand}: past data, competitors, the plan, how to set a campaign up…`} className="min-h-[52px] flex-1 resize-none border-0 shadow-none focus-visible:ring-0"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(q); } }} />
            <Button type="submit" variant="brand" size="icon" aria-label="Ask" disabled={busy || running || q.trim().length < 3}>{busy || running ? <Loader2 className="animate-spin" /> : <ArrowUp />}</Button>
          </form>
          <p className="text-center text-[11px] text-muted-foreground">Enter to ask · Shift+Enter for a new line{hasModel ? " · each question makes up to four paid model calls" : ""}</p>
        </section>
      </div>
    </div>
  );
}
