"use client";
import * as React from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Segmented } from "@/components/measure/perf/ui";
import { cn } from "@/lib/utils";
import type { KwRow, SeoAchievements } from "./types";
import { EstBadge, NotMeasured, Section, Stat, day, int, pathOf, pos, rate } from "./ui";

const BAND_COLOR: Record<string, string> = { top3: "var(--c2)", p4_10: "var(--c1)", p11_20: "var(--c5)", p21_50: "var(--c7)", p51_100: "var(--c8)", not_ranking: "color-mix(in oklab, var(--muted-foreground) 35%, transparent)" };
const SRC: Record<string, string> = { dataforseo: "tracker", import: "imported", demo: "demo tracker", gsc: "Search Console average" };
type Mover = "entered_top3" | "entered_top10" | "new_rankings" | "climbers" | "fell" | "all";
const MOVERS: { key: Mover; label: string; empty: string }[] = [
  { key: "entered_top3", label: "Entered top 3", empty: "No keyword entered the top 3 in this period." },
  { key: "entered_top10", label: "Entered page one", empty: "No keyword entered page one in this period." },
  { key: "new_rankings", label: "New rankings", empty: "No keyword started ranking in this period." },
  { key: "climbers", label: "Biggest climbers", empty: "No keyword moved up in this period." },
  { key: "fell", label: "Fell back", empty: "No tracked keyword fell back in this period." },
  { key: "all", label: "All keywords", empty: "No keywords." },
];

export function RankingsTab({ a }: { a: SeoAchievements }) {
  const R = a.rankings;
  const [tab, setTab] = React.useState<Mover>("entered_top10");
  const [q, setQ] = React.useState("");
  if (!R.available) return <div className="space-y-4"><Section title="Ranking movement"><NotMeasured>{R.gaps[0] ?? "No position readings for this period."}</NotMeasured></Section></div>;
  const rows = (tab === "all" ? R.rows : R.movers[tab]).filter((r) => !q || r.keyword.includes(q.toLowerCase()) || r.cluster.toLowerCase().includes(q.toLowerCase()));
  const srcs = Object.entries(R.sources).sort((x, y) => y[1] - x[1]);
  const C = R.counts;
  return (
    <div className="space-y-5">
      <Section title="Ranking movement" description={<>{R.implicit ? "Top Search Console queries of the period" : `${int(R.tracked)} tracked keywords`}, from the start of the period ({day(R.start_date, false)}) to its end ({day(R.end_date, false)})</>}
        right={<div className="flex flex-wrap gap-1.5">{srcs.map(([s, n]) => <Badge key={s} variant={s === "gsc" ? "warning" : "muted"}>{int(n)} by {SRC[s] ?? s}</Badge>)}</div>}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="On page one" value={<>{int(R.page_one.before)} → {int(R.page_one.now)}</>} sub={<span>of {int(R.tracked)}</span>} />
          <Stat label="In the top 3" value={<>{int(R.top3.before)} → {int(R.top3.now)}</>} />
          <Stat label="Moved up" value={int(C.improved)} sub={<span>{int(C.entered_top10)} entered page one</span>} />
          <Stat label="Moved down" value={int(C.declined)} sub={<span>{int(C.left_top10)} left page one, {int(C.lost_ranking)} stopped ranking</span>} />
        </div>
        <div className="mt-4 space-y-2" role="img" aria-label={`Position bands at the start and the end of the period: ${R.bands.map((b) => `${b.label} ${b.start} then ${b.end}`).join(", ")}`}>
          {(["start", "end"] as const).map((k) => (
            <div key={k} className="flex items-center gap-3">
              <span className="w-10 shrink-0 text-xs font-semibold text-muted-foreground">{k === "start" ? "Start" : "End"}</span>
              <div className="flex h-8 min-w-0 flex-1 overflow-hidden rounded-lg bg-muted">
                {R.bands.filter((b) => b[k] > 0).map((b) => (
                  <div key={b.band} title={`${b.label}: ${b[k]}`} className="grid min-w-[1.25rem] place-items-center text-[11px] font-bold tabular text-white" style={{ width: `${(b[k] / Math.max(1, R.tracked)) * 100}%`, background: BAND_COLOR[b.band], color: b.band === "not_ranking" ? "var(--foreground)" : undefined }}>{b[k]}</div>
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap gap-x-4 gap-y-1 pl-[3.25rem] text-xs text-muted-foreground">{R.bands.map((b) => <span key={b.band} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: BAND_COLOR[b.band] }} />{b.label}</span>)}</div>
        </div>
        {R.est_clicks && (
          <p className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
            <span>Estimated clicks added by the ranking gains:</span><span className="font-display text-lg font-bold tabular">{int(R.est_clicks.value)}</span>
            <span className="text-xs text-muted-foreground tabular">range {int(R.est_clicks.low)} – {int(R.est_clicks.high)}</span><EstBadge basis="estimated" note={R.est_clicks.note} />
          </p>
        )}
        {R.gaps.length > 0 && <ul className="mt-3 space-y-1 text-xs text-muted-foreground">{R.gaps.map((g) => <li key={g}>{g}</li>)}</ul>}
      </Section>

      <Section title="Movers" description="Each row is two stored readings: the position at the start and at the end"
        right={<Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a keyword" aria-label="Find a keyword" className="h-9 w-44" />}>
        <Segmented label="Movement" value={tab} onChange={setTab} options={MOVERS.map((m) => ({ key: m.key, label: <>{m.label} <span className="tabular opacity-70">{m.key === "all" ? R.rows.length : R.movers[m.key].length}</span></> }))} />
        {rows.length === 0 ? <NotMeasured className="mt-3">{q ? "No keyword matches." : MOVERS.find((m) => m.key === tab)!.empty}</NotMeasured> : <KwTable rows={rows.slice(0, 200)} />}
        {rows.length > 200 && <p className="mt-2 text-xs text-muted-foreground">Showing 200 of {int(rows.length)}. The export holds every keyword.</p>}
      </Section>

      {R.clusters.length > 1 && (
        <Section title="Keyword clusters" description={R.clusters_note}>
          <div className="-mx-2 overflow-x-auto"><Table>
            <THead><TR><TH>Cluster</TH><TH className="text-right">Keywords</TH><TH className="text-right">On page one</TH><TH className="text-right">In the top 3</TH><TH className="text-right">Average position</TH><TH /></TR></THead>
            <TBody>{R.clusters.map((c) => (
              <TR key={c.cluster}><TD className="font-medium">{c.cluster || "No cluster"}</TD><TD className="text-right tabular">{c.keywords}</TD><TD className="text-right tabular">{c.top10_start} → {c.top10_end}</TD>
                <TD className="text-right tabular">{c.top3_start} → {c.top3_end}</TD><TD className="text-right tabular">{c.avg_start == null ? "—" : c.avg_start.toFixed(1)} → {c.avg_end == null ? "—" : c.avg_end.toFixed(1)}</TD>
                <TD className="text-right">{c.won && <Badge variant="success">won</Badge>}</TD></TR>
            ))}</TBody>
          </Table></div>
        </Section>
      )}

      {R.curve.length > 0 && (
        <Section title="The brand's own CTR by position" description={R.curve_note}>
          <div className="flex flex-wrap gap-2">{R.curve.slice(0, 10).map((c) => (
            <div key={c.position} className={cn("rounded-xl border px-3 py-2 text-center", c.thin && "opacity-60")} title={c.thin ? "Few impressions at this position" : undefined}>
              <p className="text-[11px] text-muted-foreground">Position {c.position}</p><p className="font-display font-bold tabular">{rate(c.ctr_fit ?? c.ctr)}</p>
            </div>
          ))}</div>
        </Section>
      )}
    </div>
  );
}

function KwTable({ rows }: { rows: KwRow[] }) {
  return (
    <div className="-mx-2 mt-3 overflow-x-auto"><Table>
      <THead><TR><TH>Keyword</TH><TH className="text-right">Start</TH><TH className="text-right">End</TH><TH className="text-right">Places</TH><TH className="hidden md:table-cell">Page</TH><TH className="hidden text-right sm:table-cell">Impressions</TH></TR></THead>
      <TBody>{rows.map((r) => (
        <TR key={r.keyword}>
          <TD><span className="font-medium">{r.keyword}</span><span className="block text-xs text-muted-foreground">{[r.cluster, SRC[r.source] ?? r.source].filter(Boolean).join(" · ")}</span></TD>
          <TD className="text-right tabular text-muted-foreground" title={r.before_date ? `Reading of ${day(r.before_date)}` : "No reading at the start"}>{pos(r.before)}</TD>
          <TD className="text-right font-semibold tabular" title={r.after_date ? `Reading of ${day(r.after_date)}` : "No reading at the end"}>{pos(r.after)}</TD>
          <TD className="text-right">{r.change == null ? <span className="text-xs text-muted-foreground">{r.before == null && r.after != null ? "new" : r.after == null && r.before != null ? "lost" : "—"}</span>
            : r.change === 0 ? <span className="text-xs text-muted-foreground">no change</span>
              : <span className={cn("inline-flex items-center gap-0.5 font-semibold tabular", r.change > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{r.change > 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}{Math.abs(r.change) % 1 ? Math.abs(r.change).toFixed(1) : Math.abs(r.change)}</span>}</TD>
          <TD className="hidden max-w-[200px] truncate text-xs text-muted-foreground md:table-cell" title={r.url}>{r.url ? pathOf(r.url) : "—"}</TD>
          <TD className="hidden text-right tabular sm:table-cell">{int(r.impressions)}</TD>
        </TR>
      ))}</TBody>
    </Table></div>
  );
}
