"use client";
import * as React from "react";
import { Bot, Gauge, ListChecks, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Segmented } from "@/components/measure/perf/ui";
import { cn } from "@/lib/utils";
import type { KwStatus, Narrative, SeoAchievements } from "./types";
import { Change, EstBadge, NotMeasured, Section, Stat, day, int, pathOf, pos, rate } from "./ui";

const BAND_TONE: Record<string, string> = { strong: "var(--c3)", solid: "var(--c1)", developing: "var(--c5)", early: "var(--c7)" };
const pts = (v: number | null) => (v == null ? null : `${v > 0 ? "+" : ""}${v.toFixed(1)} pts`);

/** SEO scores: one 0–100 score per measured aspect and the index over the measured ones. */
export function ScoresSection({ a }: { a: SeoAchievements }) {
  const S = a.scores;
  if (!S) return null;
  const d = S.index != null && S.index_before != null ? Math.round((S.index - S.index_before) * 10) / 10 : null;
  return (
    <Section title={<span className="flex items-center gap-2"><Gauge className="size-4" /> SEO scores</span>}
      description="Where organic search stands on each aspect, 0–100, computed from the figures on this page. A measure of results, not an audit of the site.">
      {!S.available ? <NotMeasured>{S.gaps[0] ?? "No aspect could be scored for this period."}</NotMeasured> : (
        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          <div className="rounded-2xl border bg-muted/30 p-4 text-center">
            <p className="text-xs font-medium text-muted-foreground">SEO achievement index</p>
            <p className="font-display text-5xl font-bold leading-tight tabular" style={{ color: BAND_TONE[S.band ?? ""] }}>{S.index?.toFixed(0)}</p>
            <p className="text-xs text-muted-foreground">of 100 · <span className="font-semibold text-foreground">{S.band}</span></p>
            {d != null && <p className={cn("mt-1 text-xs font-semibold tabular", d > 0 ? "text-emerald-600 dark:text-emerald-400" : d < 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{pts(d)} <span className="font-normal text-muted-foreground">vs before ({S.compared} aspects compared)</span></p>}
            <p className="mt-2 text-xs text-muted-foreground">{S.measured} of {S.total} aspects measured</p>
          </div>
          <ul className="space-y-2.5">{S.pillars.map((p) => (
            <li key={p.key} title={p.method}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="flex items-center gap-1.5 font-medium">{p.label}<span className="text-xs font-normal text-muted-foreground">weight {Math.round(p.weight * 100)}%</span>{p.score != null && <EstBadge basis={p.basis === "estimated" ? "estimated" : undefined} note={p.method} />}</span>
                {p.score == null ? <span className="text-xs text-muted-foreground">not measured</span> : (
                  <span className="flex items-baseline gap-2 tabular"><span className="font-display text-base font-bold">{p.score.toFixed(0)}</span>
                    {p.interval && <span className="text-xs text-muted-foreground">({p.interval[0].toFixed(0)}–{p.interval[1].toFixed(0)})</span>}
                    {p.change != null && <span className={cn("text-xs font-semibold", p.change > 0 ? "text-emerald-600 dark:text-emerald-400" : p.change < 0 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>{pts(p.change)}</span>}</span>
                )}
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={p.score == null ? `${p.label}: not measured` : `${p.label}: ${p.score.toFixed(0)} of 100`}>
                {p.score != null && <div className="h-full rounded-full" style={{ width: `${Math.max(2, p.score)}%`, background: BAND_TONE[p.band ?? ""] ?? "var(--c1)" }} />}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">{p.detail}</p>
            </li>
          ))}</ul>
        </div>
      )}
      {S.available && <p className="mt-3 text-xs text-muted-foreground">{S.note}</p>}
    </Section>
  );
}

const VERDICT: Record<Narrative["verdict"], { label: string; variant: "success" | "info" | "muted" | "danger" }> = {
  winning: { label: "winning", variant: "success" }, emerging: { label: "emerging", variant: "info" }, holding: { label: "holding", variant: "muted" }, losing: { label: "losing", variant: "danger" },
};
const move = (k: { before: number | null; after: number | null }) => `${k.before == null ? "new" : pos(k.before)} → ${pos(k.after)}`;

/** One sentence per theme, every figure taken from the block. */
function story(n: Narrative, hasBefore: boolean): string {
  const c = n.clicks;
  const parts: string[] = [];
  if (c.now != null) parts.push(hasBefore && c.before != null
    ? `${int(c.now)} clicks against ${int(c.before)} before${c.change != null ? ` (${c.change > 0 ? "+" : ""}${(c.change * 100).toFixed(0)}%)` : ""}`
    : `${int(c.now)} clicks in the period`);
  parts.push(`${n.won} of ${n.keywords} keywords won, ${n.retained} retained, ${n.lost} lost`);
  if (n.page_one.now != null) parts.push(`${int(n.page_one.now)} on page one (${int(n.page_one.before)} at the start)`);
  return parts.join("; ") + ".";
}

/** Winning narratives: the themes where organic search gained, held or lost, with what drove each. */
export function NarrativesSection({ a }: { a: SeoAchievements }) {
  const N = a.narratives;
  const [all, setAll] = React.useState(false);
  if (!N) return null;
  const items = all ? N.items : N.items.slice(0, 6);
  return (
    <Section title={<span className="flex items-center gap-2"><Sparkles className="size-4" /> Winning narratives</span>}
      description={N.available ? <>The stories the data tells, theme by theme ({N.basis}).</> : "The stories the data tells, theme by theme."}
      right={N.available ? <div className="flex flex-wrap gap-1.5">{(["winning", "emerging", "holding", "losing"] as const).filter((v) => N.counts[v] > 0).map((v) => <Badge key={v} variant={VERDICT[v].variant}>{N.counts[v]} {v}</Badge>)}</div> : undefined}>
      {!N.available ? <NotMeasured>{N.gaps[0] ?? "No narrative could be read for this period."}</NotMeasured> : (
        <>
          <div className="grid gap-3 lg:grid-cols-2">{items.map((n) => (
            <article key={n.theme} className="min-w-0 rounded-2xl border p-4">
              <header className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="min-w-0 font-display text-base font-bold leading-snug">{n.theme}</h3>
                <Badge variant={VERDICT[n.verdict].variant}>{VERDICT[n.verdict].label}</Badge>
              </header>
              <p className="mt-1 text-sm text-muted-foreground">{story(n, !!a.compare)}</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Stat label="Clicks" value={int(n.clicks.now, true)} sub={<Change d={n.clicks} />} />
                <Stat label="Avg position" value={pos(n.avg_position.now)} sub={<span>{pos(n.avg_position.before)} at start</span>} />
                <Stat label="Top 3" value={int(n.top3.now)} sub={<span>{int(n.top3.before)} at start</span>} />
              </div>
              {n.drivers.length > 0 && <p className="mt-3 text-xs"><span className="font-semibold">Driven by </span><span className="text-muted-foreground">{n.drivers.map((k) => `${k.keyword} (${move(k)})`).join(" · ")}</span></p>}
              {n.drags.length > 0 && <p className="mt-1 text-xs"><span className="font-semibold">Held back by </span><span className="text-muted-foreground">{n.drags.map((k) => `${k.keyword} (${move(k)})`).join(" · ")}</span></p>}
              {n.top_page && <p className="mt-1 text-xs"><span className="font-semibold">Strongest page </span><span className="break-all text-muted-foreground">{n.top_page}</span></p>}
              {n.shipped.length > 0 && <p className="mt-1 text-xs"><span className="font-semibold">Work shipped </span><span className="text-muted-foreground">{n.shipped.map((w) => `${w.title}${w.done_on ? ` (${day(w.done_on, false)})` : ""}`).join(" · ")}. The timing fits; it does not prove cause.</span></p>}
              {n.ai && <p className="mt-1 flex flex-wrap items-center gap-1 text-xs"><Bot className="size-3.5" /><span className="font-semibold">AI answers </span><span className="text-muted-foreground">brand named in {rate(n.ai.mention_rate, 0)} of {n.ai.n} answers to {n.ai.questions} question{n.ai.questions === 1 ? "" : "s"}{n.ai.leader ? `; most named: ${n.ai.leader}` : ""}.</span></p>}
            </article>
          ))}</div>
          {N.items.length > 6 && <button type="button" onClick={() => setAll(!all)} className="mt-3 text-xs font-semibold underline underline-offset-2">{all ? "Show fewer" : `Show all ${N.items.length} themes`}</button>}
          {N.gaps.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{N.gaps.join(" ")}</p>}
        </>
      )}
    </Section>
  );
}

const STATUS: Record<KwStatus, { label: string; variant: "success" | "muted" | "danger"; color: string }> = {
  won: { label: "Won", variant: "success", color: "var(--c3)" }, retained: { label: "Retained", variant: "muted", color: "var(--c1)" }, lost: { label: "Lost", variant: "danger", color: "var(--c7)" },
};

/** Keywords won, retained and lost in the period, with the reason for each placement. */
export function KeywordStatusSection({ a }: { a: SeoAchievements }) {
  const K = a.keyword_status;
  const [status, setStatus] = React.useState<KwStatus | "all">("won");
  const [q, setQ] = React.useState("");
  const [limit, setLimit] = React.useState(15);
  if (!K) return null;
  const title = <span className="flex items-center gap-2"><ListChecks className="size-4" /> Keywords won, retained and lost</span>;
  if (!K.available) return <Section title={title}><NotMeasured>{K.gaps[0] ?? "No position readings for this period."}</NotMeasured></Section>;
  const placed = K.counts.won + K.counts.retained + K.counts.lost;
  const rows = K.rows.filter((r) => (status === "all" || r.status === status) && (!q || r.keyword.includes(q.toLowerCase()) || r.cluster.toLowerCase().includes(q.toLowerCase())));
  const clicksOf: Record<KwStatus, React.ReactNode> = {
    won: <>{int(K.clicks.won, true)} clicks in the period</>, retained: <>{int(K.clicks.retained, true)} clicks in the period</>,
    lost: K.clicks.lost_before != null ? <>{int(K.clicks.lost_before, true)} clicks before, {int(K.clicks.lost_now, true)} now</> : <>{int(K.clicks.lost_now, true)} clicks in the period</>,
  };
  return (
    <Section title={title}
      description={<>{int(placed)} {K.implicit ? "top queries" : "keywords"} placed by position, {day(K.start_date, false)} against {day(K.end_date, false)}. A move of {K.tolerance} position or less counts as held.</>}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{(["won", "retained", "lost"] as const).map((s) => (
        <button key={s} type="button" onClick={() => { setStatus(s); setLimit(15); }} aria-pressed={status === s}
          className={cn("rounded-xl border px-3 py-2.5 text-left transition-colors hover:bg-muted/50", status === s && "ring-2 ring-ring")}>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-2 rounded-full" style={{ background: STATUS[s].color }} />{STATUS[s].label}</p>
          <p className="font-display text-2xl font-bold leading-tight tabular">{int(K.counts[s])}<span className="ml-1.5 text-xs font-normal text-muted-foreground">{rate(placed ? K.counts[s] / placed : null, 0)}</span></p>
          <p className="text-xs text-muted-foreground">{clicksOf[s]}</p>
        </button>
      ))}</div>
      <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${K.counts.won} won, ${K.counts.retained} retained, ${K.counts.lost} lost`}>
        {(["won", "retained", "lost"] as const).map((s) => <div key={s} style={{ width: `${placed ? (K.counts[s] / placed) * 100 : 0}%`, background: STATUS[s].color }} />)}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {Object.entries(K.tags).map(([t, n]) => <span key={t}><span className="font-semibold text-foreground tabular">{n}</span> {t}</span>)}
        {K.clicks_lost != null && K.clicks_lost > 0 && <span><span className="font-semibold text-foreground tabular">{int(K.clicks_lost)}</span> fewer clicks from lost keywords than before</span>}
      </p>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <Segmented label="Status" value={status} onChange={(v) => { setStatus(v); setLimit(15); }} options={[{ key: "won", label: "Won" }, { key: "retained", label: "Retained" }, { key: "lost", label: "Lost" }, { key: "all", label: "All" }]} />
        <Input aria-label="Filter keywords" placeholder="Filter keyword or cluster" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-56 max-w-full" />
      </div>
      {rows.length === 0 ? <NotMeasured className="mt-3">No keyword matches.</NotMeasured> : (
        <div className="mt-3 overflow-x-auto">
          <Table>
            <THead><TR><TH>Keyword</TH><TH>Status</TH><TH className="text-right">Start</TH><TH className="text-right">End</TH><TH className="text-right">Clicks</TH><TH className="text-right">Before</TH><TH>Why</TH></TR></THead>
            <TBody>{rows.slice(0, limit).map((r) => (
              <TR key={r.keyword}>
                <TD><span className="block font-medium">{r.keyword}</span><span className="block text-xs text-muted-foreground">{[r.cluster, r.url ? pathOf(r.url) : ""].filter(Boolean).join(" · ")}</span></TD>
                <TD><span className="flex flex-wrap gap-1"><Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label.toLowerCase()}</Badge>{r.tags.map((t) => <Badge key={t} variant="outline">{t}</Badge>)}{r.ai && <Badge variant="info">in AI answers</Badge>}</span></TD>
                <TD className="text-right tabular">{pos(r.before)}</TD><TD className="text-right tabular">{pos(r.after)}</TD>
                <TD className="text-right tabular">{int(r.clicks)}</TD><TD className="text-right tabular">{int(r.clicks_before)}</TD>
                <TD className="min-w-56 text-xs text-muted-foreground">{r.reason}</TD>
              </TR>
            ))}</TBody>
          </Table>
          {rows.length > limit && <button type="button" onClick={() => setLimit(limit + 50)} className="mt-2 text-xs font-semibold underline underline-offset-2">Show more ({rows.length - limit} left)</button>}
        </div>
      )}
      {K.by_cluster.length > 1 && (
        <details className="mt-4"><summary className="cursor-pointer text-sm font-semibold">By cluster</summary>
          <div className="mt-2 overflow-x-auto"><Table>
            <THead><TR><TH>Cluster</TH><TH className="text-right">Keywords</TH><TH className="text-right">Won</TH><TH className="text-right">Retained</TH><TH className="text-right">Lost</TH><TH className="text-right">Clicks</TH><TH className="text-right">Before</TH></TR></THead>
            <TBody>{K.by_cluster.map((c) => <TR key={c.cluster}><TD className="font-medium">{c.cluster}</TD><TD className="text-right tabular">{c.keywords}</TD><TD className="text-right tabular">{c.won}</TD><TD className="text-right tabular">{c.retained}</TD><TD className="text-right tabular">{c.lost}</TD><TD className="text-right tabular">{int(c.clicks)}</TD><TD className="text-right tabular">{a.compare ? int(c.clicks_before) : "—"}</TD></TR>)}</TBody>
          </Table></div>
        </details>
      )}
      {K.total > K.rows.length && <p className="mt-2 text-xs text-muted-foreground">Showing the {K.rows.length} keywords with the most clicks at stake, of {K.total}.</p>}
    </Section>
  );
}
