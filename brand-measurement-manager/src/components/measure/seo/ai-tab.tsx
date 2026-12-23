"use client";
import * as React from "react";
import { Bot, Check, CircleDashed, Loader2, Minus, Play, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { useCanEdit } from "@/components/shell/app-shell";
import type { MeasureState } from "@/lib/period";
import type { Job } from "@/server/measure/cache";
import type { AiRun, AiStage, SeoAchievements } from "./types";
import { Change, NotMeasured, Section, Stat, day, int, rate } from "./ui";
import { SOV_MEASURES } from "@fourdm/core/rules";

const ICON: Record<AiStage["status"], React.ReactNode> = {
  pending: <CircleDashed className="size-4 text-muted-foreground" />, running: <Loader2 className="size-4 animate-spin text-sky-600" />, done: <Check className="size-4 text-emerald-600" />,
  skipped: <Minus className="size-4 text-muted-foreground" />, failed: <X className="size-4 text-rose-600" />,
};
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const ci = (c: [number | null, number | null] | undefined) => (c && c[0] != null && c[1] != null ? `95% interval ${(c[0] * 100).toFixed(0)}–${(c[1] * 100).toFixed(0)}%` : "");
const Bar = ({ v, color = "var(--c1)" }: { v: number | null; color?: string }) => (
  <span className="inline-block h-1.5 w-20 overflow-hidden rounded-full bg-muted align-middle"><span className="block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, (v ?? 0) * 100))}%`, background: color }} /></span>
);

/** Presence in AI answers: the pipeline (run it, see each stage), then everything it measured. */
export function AiTab({ a, m, onChanged }: { a: SeoAchievements; m: MeasureState; onChanged: () => void }) {
  const AI = a.ai;
  const url = m.withP("/api/measure/seo/ai");
  const canEdit = useCanEdit();
  const st = useApi<{ job: Job<AiRun> | null; runs: AiRun[] }>(url, { poll: 3000 });
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const job = st.data?.job ?? null, runs = st.data?.runs ?? [];
  const running = job?.status === "running";
  const watching = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!job) return;
    if (job.status === "running") watching.current = job.id;
    else if (watching.current === job.id) { watching.current = null; onChanged(); }
  }, [job, onChanged]);
  const start = async () => {
    if (!url) return;
    setBusy(true); setErr(null);
    try { const r = await api.post<{ job: Job<AiRun> }>(url, {}); st.setData({ job: r.job, runs }); }
    catch (e) { const x = e as ApiClientError; setErr([x.message, x.hint].filter(Boolean).join(" ")); }
    finally { setBusy(false); }
  };
  const latest = runs[0];
  const O = AI.overall;
  return (
    <div className="space-y-5">
      <Section title={<span className="flex items-center gap-2"><Bot className="size-4" /> AI-answers pipeline</span>}
        description="Builds the buyer questions, asks ChatGPT, Claude, Gemini and Perplexity each one several times, reads Google's AI Overview for it once (a question Google shows none for is left out), scores every answer by text match, and stores it. Each stage reports what it did or why it could not."
        right={canEdit && <Button onClick={start} disabled={busy || running}>{running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />} {running ? "Running…" : "Run the pipeline"}</Button>}>
        {err && <p className="mb-3 text-sm text-rose-600 dark:text-rose-400">{err}</p>}
        {!latest && !running ? <NotMeasured>The pipeline has not run for this brand yet. It needs a DataForSEO key (Connect accounts) and the brand website in the brief; each answer is a paid call inside the run&apos;s cost cap.</NotMeasured> : latest && (
          <>
            <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={latest.status === "running" ? "info" : latest.status === "done" ? "success" : latest.status === "partial" ? "warning" : "danger"}>{latest.status}</Badge>
              <span className="text-muted-foreground">started {when(latest.started_at)} · {latest.trigger === "update_rankings" ? "with Update rankings" : "run from this tab"} · {int(latest.answers)} answers stored · paid ${latest.cost_usd.toFixed(3)}</span>
            </p>
            <ol className="space-y-1.5">{latest.stages.map((s, i) => (
              <li key={s.key} className="flex gap-2.5 text-sm"><span className="mt-0.5 shrink-0">{ICON[s.status]}</span>
                <span className="min-w-0"><span className="font-medium">{i + 1}. {s.label}</span>{s.status !== "done" && s.status !== "pending" && <span className="ml-1.5 text-xs text-muted-foreground">{s.status}</span>}
                  {s.detail && <span className="block text-xs text-muted-foreground">{s.detail}</span>}</span></li>
            ))}</ol>
          </>
        )}
        {running && job && job.log.length > 0 && <ul className="mt-3 max-h-36 space-y-0.5 overflow-y-auto rounded-xl border bg-muted/30 p-2 font-mono text-xs text-muted-foreground">{job.log.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        {job?.status === "failed" && job.error && <p className="mt-2 text-sm text-rose-600 dark:text-rose-400">{job.error}</p>}
        {runs.length > 1 && (
          <details className="mt-3"><summary className="cursor-pointer text-xs font-semibold">Earlier runs ({runs.length - 1})</summary>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">{runs.slice(1).map((r) => <li key={r.id}>{when(r.started_at)} · {r.status} · {r.questions} questions · {r.answers} answers · ${r.cost_usd.toFixed(3)}</li>)}</ul>
          </details>
        )}
      </Section>

      {!AI.available || !O ? <Section title="Presence in AI answers"><NotMeasured>{AI.gaps[0] ?? "Not measured yet."}</NotMeasured></Section> : (
        <>
          <Section title="Presence in AI answers" description={<>{int(O.n)} answers to {int(AI.questions_asked)} questions across {AI.engines.length} engine{AI.engines.length === 1 ? "" : "s"}, {AI.runs.length} run day{AI.runs.length === 1 ? "" : "s"} ({AI.runs.map((r) => day(r, false)).join(", ")}){AI.late && " — read after this period ends, because none were read inside it"}.</>}>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Stat label="Answers that name the brand" value={rate(O.mention_rate, 0)} sub={<span>{int(O.mentions)} of {int(O.n)} · {ci(O.mention_ci)}</span>} />
              <Stat label="Answers that link to the site" value={rate(O.citation_rate, 0)} sub={<span>{int(O.cited)} of {int(O.n)}</span>} />
              <Stat label={SOV_MEASURES.ai_answers.label} value={rate(AI.sov?.brand_sov, 0)} sub={<span>{AI.sov?.leader ? (AI.sov.leader_is_brand ? "the brand is named most" : `most named: ${AI.sov.leader}`) : "no competitor named in the brief"}</span>} />
              <Stat label="First run to latest" value={O.change_points == null ? "—" : `${O.change_points > 0 ? "+" : ""}${O.change_points.toFixed(1)} pts`} sub={<span>{O.verdict}</span>} />
            </div>
            <div className="mt-4 overflow-x-auto"><Table>
              <THead><TR><TH>Engine</TH><TH className="text-right">Answers</TH><TH>Names the brand</TH><TH>Links to the site</TH><TH>Share of voice</TH><TH>Most named</TH><TH>Change</TH></TR></THead>
              <TBody>{AI.engines.map((e) => { const sv = AI.sov_by_engine.find((x) => x.engine === e.engine); return (
                <TR key={e.engine}><TD className="font-medium">{e.label}</TD><TD className="text-right tabular">{e.n}</TD>
                  <TD className="tabular"><Bar v={e.mention_rate} /> {rate(e.mention_rate, 0)} <span className="text-xs text-muted-foreground">{ci(e.mention_ci)}</span></TD>
                  <TD className="tabular"><Bar v={e.citation_rate} color="var(--c3)" /> {rate(e.citation_rate, 0)}</TD>
                  <TD className="tabular">{rate(sv?.brand_sov, 0)}</TD><TD>{sv?.leader ?? "—"}</TD>
                  <TD><Badge variant={e.verdict === "up" ? "success" : e.verdict === "down" ? "danger" : "muted"}>{e.verdict}</Badge></TD></TR>); })}</TBody>
            </Table></div>
            <p className="mt-2 text-xs text-muted-foreground">Matched by text: the brand counts as named when its name appears as a whole word, and as linked when an answer cites a URL on its site. Small samples; read the intervals.</p>
          </Section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Section title="By journey stage" description="Where in the buying journey the engines name the brand">
              <ul className="space-y-2">{AI.by_stage.map((s) => (
                <li key={s.stage} className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="font-medium capitalize">{s.stage}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground tabular"><Bar v={s.mention_rate} /> {rate(s.mention_rate, 0)} named · {rate(s.citation_rate, 0)} linked · {s.questions} q · n = {s.n}</span></li>
              ))}</ul>
            </Section>
            <Section title="Who the engines name" description="Brands named in the same answers">
              {AI.competitors.length === 0 ? <NotMeasured>No competitor from the brief was named in these answers.</NotMeasured> : (
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-2 text-sm"><span className="font-semibold">{a.brand}</span><span className="flex items-center gap-2 text-xs tabular"><Bar v={O.mention_rate} /> {rate(O.mention_rate, 0)} of answers</span></li>
                  {AI.competitors.slice(0, 8).map((c) => <li key={c.name} className="flex items-center justify-between gap-2 text-sm"><span>{c.name}</span><span className="flex items-center gap-2 text-xs text-muted-foreground tabular"><Bar v={c.mention_rate} color="var(--c7)" /> {rate(c.mention_rate, 0)} of answers</span></li>)}
                </ul>
              )}
            </Section>
          </div>

          {AI.by_cluster.length > 1 && (
            <Section title="By topic" description="Share of voice for each keyword cluster's questions">
              <div className="overflow-x-auto"><Table>
                <THead><TR><TH>Topic</TH><TH className="text-right">Questions</TH><TH className="text-right">Answers</TH><TH>Names the brand</TH><TH className="text-right">Share of voice</TH><TH>Most named</TH></TR></THead>
                <TBody>{AI.by_cluster.map((c) => <TR key={c.cluster}><TD className="font-medium">{c.cluster}</TD><TD className="text-right tabular">{c.questions}</TD><TD className="text-right tabular">{c.n}</TD>
                  <TD className="tabular"><Bar v={c.mention_rate} /> {rate(c.mention_rate, 0)}</TD><TD className="text-right tabular">{rate(c.brand_sov, 0)}</TD><TD>{c.leader ?? "—"}{c.leader_is_brand && <Badge variant="success" className="ml-1.5">leads</Badge>}</TD></TR>)}</TBody>
              </Table></div>
            </Section>
          )}

          <Section title="Questions lost to competitors" description="The brand is in under 20% of the answers while a competitor is in at least half">
            {AI.lost_questions.length === 0 ? <NotMeasured>No question meets that rule in this period.</NotMeasured> : (
              <ul className="divide-y">{AI.lost_questions.map((g) => (
                <li key={g.prompt} className="py-2.5 first:pt-0 last:pb-0"><p className="text-sm font-medium">{g.prompt}</p>
                  <p className="text-xs text-muted-foreground">Brand named in {rate(g.mention_rate, 0)} of {g.n} answers · named instead: {g.named_instead.map((x) => `${x.name} (${rate(x.rate, 0)})`).join(", ")} · <span className="capitalize">{g.stage}</span></p></li>
              ))}</ul>
            )}
          </Section>

          <Section title="Every question asked" description="Sorted by how often the brand is named">
            <div className="overflow-x-auto"><Table>
              <THead><TR><TH>Question</TH><TH>Stage</TH><TH>Named</TH><TH>Linked</TH><TH>By engine (named / asked)</TH></TR></THead>
              <TBody>{AI.questions.map((q) => (
                <TR key={q.prompt}><TD className="min-w-64"><span className="block font-medium">{q.prompt}</span>{q.cited_url && <span className="block break-all text-xs text-muted-foreground">cites {q.cited_url}</span>}</TD>
                  <TD className="capitalize">{q.stage}</TD><TD className="whitespace-nowrap tabular">{rate(q.mention_rate, 0)} <span className="text-xs text-muted-foreground">of {q.n}</span></TD><TD className="tabular">{rate(q.citation_rate, 0)}</TD>
                  <TD className="text-xs text-muted-foreground tabular">{q.engines.map((e) => `${e.label} ${e.mentions}/${e.n}`).join(" · ")}</TD></TR>
              ))}</TBody>
            </Table></div>
          </Section>

          <Section title="Sources the engines cite" description="Domains the answers link to, the brand's own site left out. Being present on these is how a brand gets into the answers.">
            {AI.sources.length === 0 ? <NotMeasured>{AI.gaps.find((g) => /cited sources/.test(g)) ?? "The stored answers carry no cited sources."}</NotMeasured> : (
              <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">{AI.sources.slice(0, 20).map((s) => (
                <li key={s.domain} className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 truncate">{s.domain}{s.kind === "competitor" && <Badge variant="warning" className="ml-1.5">competitor</Badge>}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular">{s.answers} answers · {rate(s.share, 0)}</span></li>
              ))}</ul>
            )}
          </Section>
        </>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Visits from AI engines" description="GA4 sessions referred by ChatGPT, Perplexity, Claude, Gemini and Copilot">
          {!AI.referrals ? <NotMeasured>GA4 has no rows, so visits sent by AI engines cannot be read.</NotMeasured> : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Sessions" value={int(AI.referrals.sessions.now)} sub={<Change d={AI.referrals.sessions} label="vs comparison" />} />
                <Stat label="Key events" value={int(AI.referrals.key_events.now)} sub={<Change d={AI.referrals.key_events} label="vs comparison" />} />
              </div>
              {AI.referrals.engines.length > 0 && <ul className="mt-3 space-y-1 text-sm">{AI.referrals.engines.map((e) => <li key={e.engine} className="flex justify-between gap-2"><span>{e.label}</span><span className="text-xs text-muted-foreground tabular">{int(e.sessions)} sessions · {int(e.key_events)} key events</span></li>)}</ul>}
              <p className="mt-2 text-xs text-muted-foreground">{AI.referrals.note}</p>
            </>
          )}
        </Section>
        <Section title="AI crawler access" description="What the site's robots.txt lets each AI crawler do">
          {!AI.readiness ? <NotMeasured>robots.txt has not been read yet. The pipeline reads it on each run for a live site.</NotMeasured> : (
            <>
              <ul className="space-y-1.5">{AI.readiness.bots.map((b) => (
                <li key={b.bot} className="flex items-start justify-between gap-3 text-sm"><span className="min-w-0"><span className="font-medium">{b.bot}</span> <span className="text-xs text-muted-foreground">{b.operator} · {b.purpose}</span></span>
                  <Badge variant={b.allowed == null ? "muted" : b.allowed ? "success" : "danger"} className="shrink-0">{b.allowed == null ? "not read" : b.allowed ? "allowed" : "blocked"}</Badge></li>
              ))}</ul>
              <p className="mt-2 text-xs text-muted-foreground">Read {when(AI.readiness.read_at)}. A blocked crawler cannot read the site, so that engine cannot cite it.</p>
            </>
          )}
        </Section>
      </div>
    </div>
  );
}
