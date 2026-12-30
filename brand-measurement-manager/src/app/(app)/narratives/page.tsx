"use client";
import * as React from "react";
import { ChevronDown, Flame, ImageOff, Info, Layers, MessageSquareQuote, Pencil, RefreshCw, Sparkles, ThumbsUp, Trophy } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { Sparkline } from "@/components/ui/charts";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure, type MeasureState } from "@/lib/period";
import { NARRATIVE_THEMES, STAGES, VERDICTS, themeOf, type VerdictKey } from "@/lib/measure";
import { cn, ink } from "@/lib/utils";
import { DeltaChip, PlatformChip, show } from "@/components/measure/perf/ui";
import { KpiTile } from "@/components/measure/card";
import { platformLabel } from "@/components/measure/perf/shared";
import type { AttrRow, Cell, ClassifyResult, Creative, MetricRead, NarrativeBoard, ThemeRow } from "@/server/measure/narratives/types";

const ACCENT = "var(--m-brief)";
type Job = { id: string; status: "running" | "done" | "failed"; log: string[]; result: ClassifyResult | null; error: string | null; started_at: string; finished_at: string | null };
type Data = NarrativeBoard & { job: Job | null; can_edit: boolean };
const VCOLOR: Record<VerdictKey, string> = { working: "var(--c5)", mixed: "var(--c4)", not_working: "var(--c7)", thin: "var(--muted-foreground)" };
const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label ?? "Not classified";
const pctText = (v: number | null | undefined, digits?: number) => (v == null ? "—" : `${(v * 100).toFixed(digits ?? (Math.abs(v) < 0.1 ? 2 : 1))}%`);
const signed = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`);
const metricValue = (m: MetricRead | null | undefined, v: number | null | undefined, cur: string) => (!m || v == null ? "—" : m.kind === "cost" ? show(v, "money", cur) : pctText(v));
const title = (k: string) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function VerdictBadge({ v, className }: { v: VerdictKey; className?: string }) {
  return <Badge variant={VERDICTS[v].badge} className={className}>{VERDICTS[v].label}</Badge>;
}
function ThemeChip({ k, className }: { k: string; className?: string }) {
  const t = themeOf(k);
  return <span className={cn("ink inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold", className)} style={ink(t.color, { background: `color-mix(in oklab, ${t.color} 13%, transparent)` })}><span className="size-1.5 rounded-full" style={{ background: t.color }} />{t.label}</span>;
}
function Thumb({ c, size = "size-12" }: { c: Creative; size?: string }) {
  const [bad, setBad] = React.useState(false);
  if (!c.creative_url || bad) return <span className={cn("grid shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", size)}><ImageOff className="size-4" /></span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={c.creative_url} alt="" loading="lazy" onError={() => setBad(true)} className={cn("shrink-0 rounded-lg border object-cover", size)} />;
}

export default function NarrativesPage() {
  const m = useMeasure();
  const state = useApi<Data>(m.withP("/api/measure/narratives"));
  const header = (
    <PageHeader icon={MessageSquareQuote} accent={ACCENT} title="Narratives that work"
      description="What the ads are saying, grouped into themes — and whether each theme is working on each platform, against the other themes running there."
      actions={<MeasureBar m={m} />} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="narrative measurement" /></>;
  return <div>{header}<Async state={state} loading={<LoadingBlock rows={10} />}>{(d) => <Body d={d} m={m} reload={state.reload} />}</Async></div>;
}

function Body({ d, m, reload }: { d: Data; m: MeasureState; reload: () => void }) {
  const cur = d.currency;
  const [detail, setDetail] = React.useState<{ theme: ThemeRow; cell: Cell } | null>(null);
  const [edit, setEdit] = React.useState<Creative | null>(null);
  if (!d.themes.length) {
    return (
      <div className="space-y-4">
        <EmptyState icon={Layers} title="No ads delivered in this period" body={d.gaps[0] ?? "Pick dates inside the campaign, or refresh the data."} />
        <ClassifyPanel d={d} m={m} reload={reload} />
        <HowMeasured d={d} />
      </div>
    );
  }
  const t = d.tiles;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
        <KpiTile opens={{ m, k: "narratives.in_play" }} label="Narratives in play" value={String(t.in_play.now ?? 0)} delta={t.in_play} good="none" icon={Layers} color="var(--c2)" sub={<span>{d.classified.distinct} distinct messages</span>} />
        <KpiTile opens={{ m, k: "narratives.working" }} label="Spend on working narratives" value={t.working_spend_share.now == null ? null : pctText(t.working_spend_share.now, 0)} delta={t.working_spend_share} icon={ThumbsUp} color="var(--c5)"
          sub={t.judged_spend_share != null ? <span>{pctText(t.judged_spend_share, 0)} of spend has a verdict</span> : undefined} />
        <KpiTile opens={{ m, k: "narratives.best_lift" }} label="Best narrative" value={t.best ? t.best.label : "None yet"} icon={Trophy} color="var(--c4)"
          sub={t.best?.lead ? <span>{platformLabel(t.best.platform)} · {t.best.lead.label.toLowerCase()} {signed(t.best.lead.delta)} vs the rest</span> : <span>no narrative clearly beats the rest</span>} />
        <KpiTile opens={{ m, k: "narratives.fatiguing" }} label="Most fatigued" value={t.most_fatigued ? t.most_fatigued.label : "None"} icon={Flame} color="var(--c7)"
          sub={t.most_fatigued ? <span>weekly CTR {signed(t.most_fatigued.change)} over the period</span> : <span>no narrative is wearing out</span>} />
      </div>

      <Matrix d={d} onOpen={(theme, cell) => setDetail({ theme, cell })} />

      <div>
        <h2 className="mb-3 font-display text-lg font-semibold">Each narrative</h2>
        <div className="grid gap-4 lg:grid-cols-2">{d.themes.map((th) => <ThemeCard key={th.key} t={th} cur={cur} onOpen={(cell) => setDetail({ theme: th, cell })} />)}</div>
      </div>

      <Card>
        <CardHeader><CardTitle>Hooks, offers and tones</CardTitle><CardDescription>The same ads cut three other ways. A verdict compares with the other hooks, offers or tones on that platform in the same funnel stage.</CardDescription></CardHeader>
        <CardContent>
          <Tabs defaultValue="hooks">
            <TabsList><TabsTrigger value="hooks">Hooks</TabsTrigger><TabsTrigger value="offers">Offers</TabsTrigger><TabsTrigger value="tones">Tones</TabsTrigger></TabsList>
            <TabsContent value="hooks"><AttrTable rows={d.hooks} platforms={d.matrix.platforms} cur={cur} what="How the message opens" /></TabsContent>
            <TabsContent value="offers"><AttrTable rows={d.offers} platforms={d.matrix.platforms} cur={cur} what="The offer in the copy" /></TabsContent>
            <TabsContent value="tones"><AttrTable rows={d.tones} platforms={d.matrix.platforms} cur={cur} what="Tone of voice" /></TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      <ClassifyPanel d={d} m={m} reload={reload} />
      <Classified d={d} onEdit={d.can_edit ? setEdit : undefined} />
      <HowMeasured d={d} />

      <CellDialog sel={detail} d={d} onClose={() => setDetail(null)} />
      <CorrectDialog item={edit} m={m} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />
    </div>
  );
}

function Matrix({ d, onOpen }: { d: Data; onOpen: (t: ThemeRow, c: Cell) => void }) {
  return (
    <Card>
      <CardHeader><CardTitle>Narrative by platform</CardTitle><CardDescription>Colour is the verdict; the figure is the metric that decides it for that funnel stage. Click a cell for the interval, the sample and the creatives.</CardDescription></CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1.5 text-sm">
          <thead><tr><th className="text-left text-xs font-medium text-muted-foreground">Narrative</th>{d.matrix.platforms.map((p) => <th key={p} className="min-w-40 text-left"><PlatformChip platform={p} /></th>)}</tr></thead>
          <tbody>
            {d.themes.map((t) => (
              <tr key={t.key}>
                <td className="whitespace-nowrap pr-2"><ThemeChip k={t.key} /><span className="ml-2 text-xs text-muted-foreground tabular">{pctText(t.spend_share, 0)} of spend</span></td>
                {d.matrix.platforms.map((p) => {
                  const c = t.platforms.find((x) => x.platform === p);
                  if (!c) return <td key={p} className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">not run</td>;
                  const col = VCOLOR[c.verdict], L = c.lead;
                  return (
                    <td key={p} className="p-0">
                      <button type="button" onClick={() => onOpen(t, c)} className="w-full cursor-pointer rounded-lg px-3 py-2 text-left transition-shadow hover:shadow-md focus-visible:outline-2"
                        style={{ background: `color-mix(in oklab, ${col} ${c.verdict === "thin" ? 8 : 16}%, transparent)`, boxShadow: `inset 3px 0 0 ${col}` }}>
                        <span className="flex items-center justify-between gap-2"><span className={cn("text-xs font-semibold", c.verdict !== "thin" && "ink")} style={ink(c.verdict === "thin" ? undefined : col)}>{VERDICTS[c.verdict].label}</span><span className="text-[11px] text-muted-foreground">{stageLabel(c.stage)}</span></span>
                        <span className="mt-0.5 block text-xs tabular">{L && L.outcome !== "thin" ? <><span className="font-semibold">{L.label} {metricValue(L, L.value, d.currency)}</span> <span className="text-muted-foreground">{signed(L.delta)} vs rest</span></> : <span className="text-muted-foreground">{show(c.totals.spend, "money", d.currency, true)} spent</span>}</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">{(Object.keys(VERDICTS) as VerdictKey[]).map((v) => <span key={v} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: VCOLOR[v] }} />{VERDICTS[v].label}</span>)}</p>
      </CardContent>
    </Card>
  );
}

function ThemeCard({ t, cur, onOpen }: { t: ThemeRow; cur: string; onOpen: (c: Cell) => void }) {
  const f = t.fatigue, spark = (f?.weeks ?? []).map((w) => w.ctr ?? 0);
  const fTone = f?.status === "fatiguing" ? "text-rose-600 dark:text-rose-400" : f?.status === "improving" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground";
  return (
    <Card className="flex flex-col">
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center gap-2"><ThemeChip k={t.key} className="text-xs" /><VerdictBadge v={t.verdict} /><span className="ml-auto text-xs text-muted-foreground tabular">{show(t.spend, "money", cur, true)} · {pctText(t.spend_share, 0)} of spend</span></div>
        <CardDescription>{t.ads} ad{t.ads === 1 ? "" : "s"}, {t.messages} message{t.messages === 1 ? "" : "s"} · CTR {pctText(t.ctr)}{t.conversions > 0 ? ` · conversion rate ${pctText(t.cvr)} · ${show(t.cpa, "money", cur)} per conversion` : ""}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3 text-sm">
        <div className="space-y-1.5">
          {t.platforms.map((c) => (
            <button key={c.platform} type="button" onClick={() => onOpen(c)} className="flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left hover:bg-muted/50">
              <PlatformChip platform={c.platform} /><VerdictBadge v={c.verdict} />
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.lead && c.lead.outcome !== "thin" ? `${c.lead.label} ${metricValue(c.lead, c.lead.value, cur)} (${signed(c.lead.delta)} vs the rest, ${stageLabel(c.stage).toLowerCase()})` : c.reason || "Too little data"}</span>
            </button>
          ))}
        </div>
        {(t.works_on.length > 0 || t.not_on.length > 0) && <p className="text-xs">{t.works_on.length > 0 && <>Works on <b>{t.works_on.map(platformLabel).join(", ")}</b>. </>}{t.not_on.length > 0 && <>Does not work on <b>{t.not_on.map(platformLabel).join(", ")}</b>.</>}</p>}
        {t.sub_themes.length > 0 && (
          <div><p className="mb-1 text-xs font-semibold text-muted-foreground">Angles inside it</p>
            <div className="flex flex-wrap gap-1.5">{t.sub_themes.map((s) => <Tip key={s.label} content={`${s.ads} ads · ${show(s.spend, "money", cur, true)} · CTR ${pctText(s.ctr)}`}><span className="cursor-help rounded-md bg-muted px-2 py-0.5 text-xs">{s.label}</span></Tip>)}</div></div>
        )}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">Top creatives</p>
          {t.top_creatives.slice(0, 3).map((c) => (
            <div key={c.entity_key} className="flex items-start gap-2.5">
              <Thumb c={c} />
              <div className="min-w-0"><p className="line-clamp-2 text-sm leading-snug">“{c.text}”</p><p className="mt-0.5 truncate text-xs text-muted-foreground">{platformLabel(c.platform)} · {c.ad} · {show(c.spend, "money", cur, true)} · CTR {pctText(c.ctr)}{c.conversions > 0 ? ` · ${pctText(c.cvr)} convert` : ""}</p></div>
            </div>
          ))}
        </div>
        <div className="mt-auto flex items-center gap-3 border-t pt-3">
          <div className="w-28 shrink-0">{spark.length > 1 ? <Sparkline data={spark} color={themeOf(t.key).color} height={32} /> : <div className="h-8" />}</div>
          <p className={cn("text-xs", fTone)}>{!f || f.status === "thin" ? "Too few weeks to read fatigue" : f.status === "fatiguing" ? `Wearing out: weekly CTR ${signed(f.change)} over ${f.n} weeks` : f.status === "improving" ? `Improving: weekly CTR ${signed(f.change)} over ${f.n} weeks` : `Holding steady over ${f.n} weeks (weekly CTR ${signed(f.change)})`}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function AttrTable({ rows, platforms, cur, what }: { rows: AttrRow[]; platforms: string[]; cur: string; what: string }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead><TR><TH>{what}</TH><TH className="text-right">Ads</TH><TH className="text-right">Spend</TH><TH className="text-right">Share</TH><TH className="text-right">CTR</TH><TH className="text-right">Conversion rate</TH><TH className="text-right">Per conversion</TH>{platforms.map((p) => <TH key={p}>{platformLabel(p)}</TH>)}</TR></THead>
        <TBody>{rows.map((r) => (
          <TR key={r.key}><TD className="font-semibold">{r.label}</TD><TD className="text-right tabular">{r.ads}</TD><TD className="text-right tabular">{show(r.spend, "money", cur, true)}</TD><TD className="text-right tabular">{pctText(r.spend_share, 0)}</TD>
            <TD className="text-right tabular">{pctText(r.ctr)}</TD><TD className="text-right tabular">{pctText(r.cvr)}</TD><TD className="text-right tabular">{show(r.cpa, "money", cur)}</TD>
            {platforms.map((p) => { const c = r.platforms.find((x) => x.platform === p); return <TD key={p}>{c ? <Tip content={<span className="block max-w-xs">{c.lead && c.lead.outcome !== "thin" ? `${c.lead.label} ${metricValue(c.lead, c.lead.value, cur)} against ${metricValue(c.lead, c.lead.baseline, cur)} for the rest (${c.lead.sample}).` : c.reason || "Too little data."}</span>}><span className="cursor-help"><VerdictBadge v={c.verdict} /></span></Tip> : <span className="text-xs text-muted-foreground">not run</span>}</TD>; })}
          </TR>
        ))}</TBody>
      </Table>
    </div>
  );
}

function CellDialog({ sel, d, onClose }: { sel: { theme: ThemeRow; cell: Cell } | null; d: Data; onClose: () => void }) {
  const c = sel?.cell, t = sel?.theme, cur = d.currency;
  const ads = c && t ? d.items.filter((i) => i.theme === t.key && i.platform === c.platform) : [];
  return (
    <Dialog open={!!sel} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={c && t ? `${t.label} on ${platformLabel(c.platform)}: ${VERDICTS[c.verdict].label.toLowerCase()}` : ""} description={c ? `Against the other narratives on ${platformLabel(c.platform)} in the ${stageLabel(c.stage).toLowerCase()} stage, ${periodLabel(d.period)}.` : undefined}>
        {c && t && (
          <div className="space-y-4 text-sm">
            {c.reason && <p className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">{c.reason}</p>}
            <div className="overflow-x-auto">
              <Table>
                <THead><TR><TH>Metric</TH><TH className="text-right">This narrative</TH><TH className="text-right">The rest</TH><TH className="text-right">Difference</TH><TH className="text-right">95% interval</TH><TH>Reading</TH></TR></THead>
                <TBody>{Object.values(c.metrics).map((m) => (
                  <TR key={m.metric}>
                    <TD><span className="font-semibold">{m.label}</span>{c.primary.includes(m.metric) && <Badge variant="outline" className="ml-1.5">decides</Badge>}<span className="block text-[11px] text-muted-foreground">{m.sample}</span></TD>
                    <TD className="text-right tabular">{metricValue(m, m.value, cur)}</TD><TD className="text-right tabular">{metricValue(m, m.baseline, cur)}</TD><TD className="text-right tabular">{signed(m.delta)}</TD>
                    <TD className="text-right tabular">{m.low != null && m.high != null ? `${signed(m.low)} to ${signed(m.high)}` : "—"}</TD>
                    <TD><Tip content={<span className="block max-w-xs">{m.reason || m.method || "Compared with the other narratives on this platform and stage."}</span>}><span className="cursor-help"><Badge variant={m.outcome === "better" ? "success" : m.outcome === "worse" ? "danger" : "muted"}>{m.outcome === "thin" ? "Too little data" : title(m.outcome)}</Badge></span></Tip></TD>
                  </TR>
                ))}</TBody>
              </Table>
            </div>
            {c.stages.length > 1 && <p className="text-xs text-muted-foreground">This narrative runs in {c.stages.length} stages here: {c.stages.map((s) => `${stageLabel(s.stage).toLowerCase()} (${VERDICTS[s.verdict].label.toLowerCase()}, ${show(s.spend, "money", cur, true)})`).join(", ")}. The verdict shown is the stage with the most spend.</p>}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground">Creatives carrying it on {platformLabel(c.platform)}</p>
              {ads.slice(0, 8).map((a) => (
                <div key={a.entity_key} className="flex items-start gap-2.5"><Thumb c={a} />
                  <div className="min-w-0"><p className="text-sm leading-snug">“{a.text}”</p><p className="mt-0.5 text-xs text-muted-foreground">{a.campaign} · {a.ad} · {show(a.spend, "money", cur, true)} · CTR {pctText(a.ctr)}{a.conversions > 0 ? ` · ${pctText(a.cvr)} convert · ${show(a.cpa, "money", cur)} each` : ""}</p></div></div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ClassifyPanel({ d, m, reload }: { d: Data; m: MeasureState; reload: () => void }) {
  const [watch, setWatch] = React.useState(d.job?.status === "running");
  const [err, setErr] = React.useState<Error | null>(null);
  const jobState = useApi<{ job: Job | null }>(watch ? m.withP("/api/measure/narratives/classify") : null, { poll: 1200 });
  const job = jobState.data?.job ?? d.job;
  React.useEffect(() => { if (watch && jobState.data?.job && jobState.data.job.status !== "running") { setWatch(false); reload(); } }, [watch, jobState.data, reload]);
  const start = async (force: boolean) => {
    const u = m.withP("/api/measure/narratives/classify"); if (!u) return;
    setErr(null);
    try { await api.post(u, { force }); setWatch(true); jobState.reload(); } catch (e) { setErr(e as Error); }
  };
  const running = watch || job?.status === "running";
  const by = d.classified.by_method;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div><CardTitle>Classification</CardTitle>
          <CardDescription>{d.classified.total} ads carrying {d.classified.distinct} distinct messages: {Object.entries(by).map(([k, v]) => `${v} by ${k === "cluster" ? "similarity" : k === "manual" ? "hand" : k}`).join(", ") || "none yet"}.{d.classified.low_confidence ? ` ${d.classified.low_confidence} under 0.5 confidence.` : ""}</CardDescription></div>
        {d.can_edit && <div className="flex gap-2"><Button size="sm" variant="outline" disabled={running} onClick={() => void start(false)}><RefreshCw className={cn("size-4", running && "animate-spin")} /> {running ? "Classifying…" : "Re-classify"}</Button>
          <Tip content="Also asks the model again about the messages the rules were unsure of. Corrections made by hand are always kept."><Button size="sm" variant="ghost" disabled={running} onClick={() => void start(true)}><Sparkles className="size-4" /> Re-ask the model</Button></Tip></div>}
      </CardHeader>
      {(err || (job && (running || job.status === "failed" || job.log?.length > 0))) && (
        <CardContent className="space-y-2">
          {err && <ErrorState error={err} compact />}
          {job && <>
            <p className="text-xs text-muted-foreground">{running ? "Working…" : job.status === "failed" ? `The last run failed: ${job.error ?? "unknown error"}` : `Last run finished ${job.finished_at ? new Date(job.finished_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}${job.result?.model === "unavailable" ? ". No model was available, so the rules results stand." : ""}`}</p>
            {job.log?.length > 0 && <pre aria-live="polite" className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted/60 p-3 text-xs leading-relaxed scrollbar-thin">{job.log.join("\n")}</pre>}
          </>}
        </CardContent>
      )}
    </Card>
  );
}

function Classified({ d, onEdit }: { d: Data; onEdit?: (c: Creative) => void }) {
  const [filter, setFilter] = React.useState("");
  const [lowOnly, setLowOnly] = React.useState(false);
  // one row per distinct message: the ad with the most spend stands for it
  const rows = React.useMemo(() => {
    const by = new Map<string, Creative & { n: number; total: number }>();
    for (const i of d.items) { const cur = by.get(i.text); if (cur) { cur.n++; cur.total += i.spend; } else by.set(i.text, { ...i, n: 1, total: i.spend }); }
    return [...by.values()].sort((a, b) => b.total - a.total);
  }, [d.items]);
  const shown = rows.filter((r) => (!lowOnly || (r.confidence ?? 0) < 0.5) && (!filter || `${r.text} ${themeOf(r.theme).label}`.toLowerCase().includes(filter.toLowerCase())));
  return (
    <details className="group rounded-2xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-semibold [&::-webkit-details-marker]:hidden"><Pencil className="size-4 text-muted-foreground" /> Every message and its theme{onEdit ? " — correct any that look wrong" : ""}<Badge variant="muted">{rows.length}</Badge><ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
      <div className="space-y-3 border-t p-4">
        <div className="flex flex-wrap items-center gap-3"><Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search messages or themes" className="max-w-xs" aria-label="Search messages" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low confidence only</label></div>
        <div className="overflow-x-auto">
          <Table>
            <THead><TR><TH>Message</TH><TH>Theme</TH><TH>Hook</TH><TH>Tone</TH><TH>Offer</TH><TH>Call to action</TH><TH>How</TH><TH className="text-right">Spend</TH>{onEdit && <TH />}</TR></THead>
            <TBody>{shown.map((r) => (
              <TR key={r.text}><TD className="max-w-80"><div className="flex items-start gap-2"><Thumb c={r} size="size-9" /><span><span className="line-clamp-2">“{r.text}”</span><span className="block text-[11px] text-muted-foreground">{r.n} ad{r.n === 1 ? "" : "s"} · {platformLabel(r.platform)}</span></span></div></TD>
                <TD><ThemeChip k={r.theme} />{r.sub_theme && <span className="mt-0.5 block text-[11px] text-muted-foreground">{r.sub_theme}</span>}</TD><TD>{title(r.hook)}</TD><TD>{title(r.tone)}</TD><TD>{r.offer === "no offer" ? "—" : r.offer}</TD><TD>{r.cta && r.cta !== "None" ? r.cta : "—"}</TD>
                <TD><Badge variant={r.method === "manual" ? "brand" : (r.confidence ?? 0) < 0.5 ? "warning" : "muted"}>{r.method === "cluster" ? "similarity" : r.method === "manual" ? "by hand" : r.method}{r.confidence != null && r.method !== "manual" ? ` ${r.confidence.toFixed(2)}` : ""}</Badge></TD>
                <TD className="text-right tabular">{show(r.total, "money", d.currency, true)}</TD>
                {onEdit && <TD><Button size="sm" variant="ghost" aria-label="Correct this classification" onClick={() => onEdit(r)}><Pencil className="size-4" /></Button></TD>}</TR>
            ))}</TBody>
          </Table>
        </div>
      </div>
    </details>
  );
}

function CorrectDialog({ item, m, onClose, onSaved }: { item: Creative | null; m: MeasureState; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = React.useState({ theme: "", hook: "", tone: "", offer: "", cta: "" });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<Error | null>(null);
  React.useEffect(() => { if (item) { setF({ theme: item.theme, hook: item.hook, tone: item.tone, offer: item.offer === "no offer" ? "" : item.offer, cta: item.cta }); setErr(null); } }, [item]);
  const save = async () => {
    const u = m.withP("/api/measure/narratives/item"); if (!u || !item) return;
    setBusy(true); setErr(null);
    try { await api.put(u, { entity_key: item.entity_key, theme: f.theme, hook: f.hook || undefined, tone: f.tone || undefined, offer: f.offer, cta: f.cta || undefined }); onSaved(); } catch (e) { setErr(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Correct this classification" description="The change applies to every ad with this message and is kept when the ads are classified again.">
        {item && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <p className="rounded-xl bg-muted/60 p-3 text-sm">“{item.text}”</p>
            {err && <ErrorState error={err} compact />}
            <Field label="Theme"><Select value={f.theme} onChange={(e) => setF({ ...f, theme: e.target.value })}>{NARRATIVE_THEMES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Hook"><Input value={f.hook} onChange={(e) => setF({ ...f, hook: e.target.value })} maxLength={120} /></Field>
              <Field label="Tone"><Input value={f.tone} onChange={(e) => setF({ ...f, tone: e.target.value })} maxLength={120} /></Field>
              <Field label="Offer" hint="Leave empty when there is none"><Input value={f.offer} onChange={(e) => setF({ ...f, offer: e.target.value })} maxLength={120} /></Field>
              <Field label="Call to action"><Input value={f.cta} onChange={(e) => setF({ ...f, cta: e.target.value })} maxLength={120} /></Field>
            </div>
            <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save correction"}</Button><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button></div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function HowMeasured({ d }: { d: Data }) {
  return (
    <details className="group rounded-2xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-semibold [&::-webkit-details-marker]:hidden"><Info className="size-4 text-muted-foreground" /> How this is measured{d.gaps.length > 0 && <Badge variant="warning">{d.gaps.length} {d.gaps.length === 1 ? "gap" : "gaps"}</Badge>}<ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" /></summary>
      <div className="space-y-3 border-t p-4 text-sm leading-relaxed text-muted-foreground">
        <ul className="list-disc space-y-1 pl-5">{d.method.map((x) => <li key={x}>{x}</li>)}</ul>
        {d.gaps.length > 0 && <div><p className="mb-1 font-semibold text-foreground">What could not be measured</p><ul className="list-disc space-y-1 pl-5">{d.gaps.map((g) => <li key={g}>{g}</li>)}</ul></div>}
      </div>
    </details>
  );
}
