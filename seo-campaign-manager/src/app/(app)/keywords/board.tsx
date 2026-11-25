"use client";
import * as React from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Bot, Filter, Layers, Search, ShieldCheck, Sparkles, TrendingDown, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { Input, Select } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { KW_STATUS, type KwStatus } from "@/lib/seo";
import { cn, fmtInt } from "@/lib/utils";
import { Basis, Kpi, Pager, Section, arr, n, pathOf, posFmt, rec, s, strs, usePager, type Rec } from "./kit";

/**
 * The keyword status board for ONE comparison window: four status tiles (Winning, Lost, Retention, AI) with counts and
 * clicks at stake, filters, the keyword table and the cluster roll-up. Used by the /keywords page (live, recomputed)
 * and by the keyword-analyser view in the builder (the run's snapshot). Renders safely on partial data.
 */
const ICON: Record<KwStatus, typeof Trophy> = { winning: Trophy, lost: TrendingDown, retention: ShieldCheck, ai: Bot };
const STATUS_BADGE: Record<string, "success" | "danger" | "info"> = { winning: "success", lost: "danger", retention: "info" };
const CHECK: Record<string, string> = {
  competitor: "Competitor moved", content: "Content outdated", intent: "Intent shifted", algorithm: "Algorithm update", technical: "Technical cause", links: "Links lost",
  cannibalisation: "Cannibalisation", serp_feature: "SERP feature / AI overview", seasonality: "Seasonality", unknown: "Not established", held: "Held", new: "New",
};

export function StatusBoard({ w, window, byCluster, compact = false }: { w: Rec; window: 30 | 60; byCluster?: Rec[]; compact?: boolean }) {
  const counts = rec(w.counts), stake = rec(w.clicks_at_stake);
  const kw = w.keywords;
  const all = React.useMemo(() => arr(kw), [kw]);
  const total = n(w.keywords_total) ?? all.length;
  const [status, setStatus] = React.useState<KwStatus | "">("");
  const [cluster, setCluster] = React.useState("");
  const [tag, setTag] = React.useState("");
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const clusters = React.useMemo(() => [...new Set(all.map((k) => s(k.cluster)).filter(Boolean))].sort(), [all]);
  const tags = React.useMemo(() => [...new Set(all.flatMap((k) => strs(k.sub_tags)))].sort(), [all]);
  const rows = React.useMemo(() => all.filter((k) =>
    (!status || (status === "ai" ? k.ai === true : k.status === status)) && (!cluster || k.cluster === cluster) && (!tag || strs(k.sub_tags).includes(tag)) && (!q || s(k.keyword).includes(q.toLowerCase().trim()))), [all, status, cluster, tag, q]);
  const pager = usePager(rows, compact ? 12 : 25);
  const roll = (byCluster ?? []).map((b) => ({ cluster: s(b.cluster), ...rec(b[String(window)]) })).filter((b) => n((b as Rec).keywords));

  if (!total) {
    return <EmptyState icon={Search} title="No keyword could be classified for this window" body="There is no ranking history for this brand in the window yet. Connect Search Console and run the keyword-selection agent; statuses appear once two periods of positions are stored." />;
  }
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(Object.keys(KW_STATUS) as KwStatus[]).map((k) => (
          <Kpi key={k} icon={ICON[k]} color={KW_STATUS[k].color} label={KW_STATUS[k].label.replace("Keyword ", "")} value={fmtInt(n(counts[k]) ?? 0)} active={status === k} onClick={() => setStatus(status === k ? "" : k)}
            sub={<><b className="tabular text-foreground">{fmtInt(n(stake[k]))}</b> clicks {k === "lost" ? "the period before" : `in ${window} days`}{k === "lost" && n(w.clicks_lost) != null ? <> · <span className="tabular">{fmtInt(n(w.clicks_lost))}</span> lost</> : null}</>} />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        <span className="tabular">{s(w.from)} → {s(w.to)}</span> against <span className="tabular">{s(w.prev_from)} → {s(w.prev_to)}</span> · {fmtInt(total)} owned keywords · a keyword can be AI together with one of the other three.
        {all.length < total ? ` Showing the ${fmtInt(all.length)} that matter most.` : ""}
      </p>

      <Section title="Keywords" icon={Filter} description="Position then → now, the ranking URL, why it changed, what to do and the strategy. Click a row for the evidence."
        right={rows.length !== all.length ? <button className="shrink-0 text-xs font-semibold text-primary hover:underline cursor-pointer" onClick={() => { setStatus(""); setCluster(""); setTag(""); setQ(""); }}>Clear filters</button> : undefined}>
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Input placeholder="Search keyword…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search keyword" />
          <Select value={cluster} onChange={(e) => setCluster(e.target.value)} aria-label="Cluster"><option value="">All clusters</option>{clusters.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
          <Select value={status} onChange={(e) => setStatus(e.target.value as KwStatus | "")} aria-label="Status"><option value="">All statuses</option>{(Object.keys(KW_STATUS) as KwStatus[]).map((k) => <option key={k} value={k}>{KW_STATUS[k].label}</option>)}</Select>
          <Select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Sub-tag"><option value="">All sub-tags</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</Select>
        </div>
        {!rows.length ? <EmptyState icon={Filter} title="No keyword matches these filters" body="Clear a filter to see more." /> : (
          <>
            <Table>
              <THead><TR><TH>Keyword</TH><TH>Status</TH><TH className="text-right">Then → now</TH><TH className="text-right">Clicks</TH><TH>URL</TH><TH className="min-w-[260px]">Reason</TH><TH className="min-w-[220px]">Action</TH><TH>P</TH></TR></THead>
              <TBody>
                {pager.slice.map((k) => {
                  const d = n(k.delta), id = s(k.keyword);
                  const Arrow = d == null ? ArrowRight : d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : ArrowRight;
                  return (
                    <React.Fragment key={id}>
                      <TR className="cursor-pointer" onClick={() => setOpen(open === id ? null : id)}>
                        <TD>
                          <p className="font-semibold">{id}</p>
                          <p className="text-[11px] text-muted-foreground">{s(k.cluster)}{s(k.kw_type) ? ` · ${s(k.kw_type).replace("_", " ")}` : ""}</p>
                          <div className="mt-1 flex flex-wrap gap-1">{strs(k.sub_tags).map((t) => <Badge key={t} variant="outline">{t}</Badge>)}</div>
                        </TD>
                        <TD>
                          <Badge variant={STATUS_BADGE[s(k.status)] ?? "muted"}>{KW_STATUS[s(k.status) as KwStatus]?.label.replace("Keyword ", "") ?? s(k.status)}</Badge>
                          {k.ai === true && <Badge className="ml-1" variant="brand" title={s(k.ai_source)}><Sparkles /> AI</Badge>}
                        </TD>
                        <TD className="whitespace-nowrap text-right tabular">
                          <span className="text-muted-foreground">{posFmt(k.pos_prev)}</span> → <b>{posFmt(k.pos_now)}</b>
                          <Arrow className={cn("ml-1 inline size-3.5", d == null ? "text-muted-foreground" : d > 0 ? "text-emerald-500" : d < 0 ? "text-rose-500" : "text-muted-foreground")} />
                        </TD>
                        <TD className="whitespace-nowrap text-right tabular"><span className="text-muted-foreground">{fmtInt(n(k.clicks_prev))}</span> → <b>{fmtInt(n(k.clicks))}</b></TD>
                        <TD className="max-w-[180px] truncate text-xs" title={s(k.url)}>{pathOf(s(k.url)) || "—"}</TD>
                        <TD className="text-[13px] leading-snug"><span className="mr-1.5"><Basis basis={k.reason_basis} /></span>{s(k.reason)}</TD>
                        <TD className="text-[13px] leading-snug">{s(k.action)}</TD>
                        <TD><span className={cn("grid size-6 place-items-center rounded-full text-[11px] font-bold tabular", n(k.priority) === 1 ? "bg-rose-500 text-white" : n(k.priority) === 2 ? "bg-amber-500 text-white" : "bg-muted text-muted-foreground")}>{n(k.priority) ?? "—"}</span></TD>
                      </TR>
                      {open === id && (
                        <tr className="border-b bg-muted/40">
                          <td colSpan={8} className="px-4 py-3 text-[13px]">
                            <div className="grid gap-3 md:grid-cols-2">
                              <div>
                                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Strategy</p>
                                <p className="mt-1">{s(k.strategy) || "—"}</p>
                                <p className="mt-2 text-xs text-muted-foreground">Finding: {CHECK[s(k.reason_check)] ?? s(k.reason_check)}{k.worded_by === "model" ? " · worded by the model from the checks; the status and figures are computed" : " · written by rule from the checks"}{s(k.weighted_by) ? ` · position weighted by ${s(k.weighted_by)}` : ""}</p>
                              </div>
                              <div>
                                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Checks that fired, in order</p>
                                {arr(k.checks).length ? <ul className="mt-1 space-y-1">{arr(k.checks).map((c, i) => <li key={i}><Badge variant="outline">{CHECK[s(c.check)] ?? s(c.check)}</Badge> {s(c.text)}{s(c.ref) ? <span className="block text-[11px] text-muted-foreground">evidence: {s(c.ref)}</span> : null}</li>)}</ul>
                                  : <p className="mt-1 text-muted-foreground">None of the nine checks fired on stored data{s(k.reason_basis) === "inferred" ? " — the cause is not established." : "."}</p>}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </TBody>
            </Table>
            <Pager p={pager} />
          </>
        )}
      </Section>

      {roll.length > 0 && (
        <Section title="Cluster roll-up" icon={Layers} color="var(--c3)" description={`Statuses and clicks by cluster, ${window}-day window.`}>
          <div className="grid gap-5 lg:grid-cols-2">
            <Chart spec={{ type: "stacked", data: roll.slice(0, 10).map((b) => ({ ...b, label: s((b as Rec).cluster).slice(0, 18) })), x: "label", height: 260,
              series: [{ key: "winning", label: "Winning", color: KW_STATUS.winning.color }, { key: "retention", label: "Retention", color: KW_STATUS.retention.color }, { key: "lost", label: "Lost", color: KW_STATUS.lost.color }] }} />
            <Table>
              <THead><TR><TH>Cluster</TH><TH className="text-right">Kw</TH><TH className="text-right">Win</TH><TH className="text-right">Lost</TH><TH className="text-right">Hold</TH><TH className="text-right">AI</TH><TH className="text-right">Clicks</TH><TH className="text-right">Before</TH></TR></THead>
              <TBody>
                {roll.slice(0, 14).map((b) => { const r = b as Rec; return (
                  <TR key={s(r.cluster)} className="cursor-pointer" onClick={() => setCluster(cluster === s(r.cluster) ? "" : s(r.cluster))}>
                    <TD className={cn("max-w-[200px] truncate font-medium", cluster === s(r.cluster) && "text-primary")}>{s(r.cluster)}</TD>
                    <TD className="text-right tabular">{fmtInt(n(r.keywords))}</TD><TD className="text-right tabular text-emerald-600 dark:text-emerald-400">{fmtInt(n(r.winning))}</TD>
                    <TD className="text-right tabular text-rose-600 dark:text-rose-400">{fmtInt(n(r.lost))}</TD><TD className="text-right tabular">{fmtInt(n(r.retention))}</TD><TD className="text-right tabular">{fmtInt(n(r.ai))}</TD>
                    <TD className="text-right tabular font-semibold">{fmtInt(n(r.clicks))}</TD><TD className="text-right tabular text-muted-foreground">{fmtInt(n(r.clicks_prev))}</TD>
                  </TR>
                ); })}
              </TBody>
            </Table>
          </div>
        </Section>
      )}
    </div>
  );
}

/** The thresholds the classification used — shown wherever the board is shown. */
export function Thresholds({ tolerance }: { tolerance: unknown }) {
  const t = rec(tolerance);
  if (!Object.keys(t).length) return null;
  const sd = Array.isArray(t.striking_distance) ? (t.striking_distance as unknown[]).join("–") : "4–20";
  const items: [string, string][] = [
    ["Windows", `${(Array.isArray(t.windows_days) ? (t.windows_days as unknown[]) : [30, 60]).join(" and ")} days, each against the same number of days before`],
    ["Tolerance", `${n(t.tolerance_positions) ?? 1} position${(n(t.tolerance_positions) ?? 1) === 1 ? "" : "s"} — inside it a keyword is holding`],
    ["Position used", s(t.position) || "clicks-weighted average position"],
    ["Winning", `position 1, the top ${n(t.top) ?? 3}, or a sustained move up — ${s(t.sustained)}`],
    ["Lost", s(t.lost)],
    ["Striking distance", `positions ${sd}`],
    ["Volatile", `daily positions vary by ${n(t.volatile_std) ?? 3} or more (standard deviation, at least ${n(t.min_days_for_volatile) ?? 8} days)`],
    ["Competitor moved", `a competitor gained ${n(t.competitor_move) ?? 2}+ places or entered the top 10, and now ranks above the brand`],
    ["Cannibalised", `two or more of the brand's pages each take ${Math.round((n(t.cannibal_share) ?? 0.2) * 100)}%+ of the keyword's impressions`],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
      {items.map(([k, v]) => v ? <div key={k} className="flex gap-2"><dt className="w-32 shrink-0 font-semibold">{k}</dt><dd className="text-muted-foreground">{v}</dd></div> : null)}
    </dl>
  );
}
