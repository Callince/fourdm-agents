"use client";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { BadgeIndianRupee, ChevronDown, ChevronRight, FileUp, Filter, Gauge, Info, Layers, ListChecks, Plus, Radar, RefreshCw, Repeat, Sparkles, Users } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Chart } from "@/components/ui/charts";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure, type MeasureState } from "@/lib/period";
import { STAGES, type Measured } from "@/lib/measure";
import { cn, compact, fmtInt, ink } from "@/lib/utils";
import { BasisBadge, DeltaChip, KpiTile, PlatformChip, Segmented, WaitingCard, show, type Missing } from "@/components/measure/perf/ui";
import { useIsClient } from "@/components/shell/app-shell";
import { PlanEditor } from "@/components/measure/funnel/plan-editor";
import type { FunnelDetail, Pace, SegmentDetail, StageDetail } from "@/server/measure/funnel/types";

const ACCENT = "var(--m-live)";
type Data = FunnelDetail & { can_edit: boolean; campaign: { id: string; name: string; is_demo: boolean } };
type EditorStart = "list" | "suggest" | "import" | "add";
const pctText = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`);
const people = (v: number | null | undefined) => (v == null ? "—" : v >= 100000 ? compact(v) : fmtInt(v));
const stageColor = (k: string) => STAGES.find((s) => s.key === k)?.color ?? "var(--c8)";
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** A reach figure with its basis: "at least 1.2M · up to 2.4M" when it is an estimate. */
function Reach({ m, className }: { m: Measured; className?: string }) {
  if (m.value == null) return <Tip content={<span className="block max-w-xs">{m.note ?? "No reach reported."}</span>}><span className={cn("cursor-help text-muted-foreground", className)}>—</span></Tip>;
  const est = m.basis === "estimated";
  return (
    <Tip content={<span className="block max-w-xs">{m.note}</span>}>
      <span className={cn("cursor-help tabular", className)}>
        {est && <span className="text-muted-foreground">≥ </span>}<span className="font-semibold">{people(m.value)}</span>
        {est && m.high != null && m.high > m.value && <span className="text-muted-foreground"> – {people(m.high)}</span>}
      </span>
    </Tip>
  );
}

/** Fill bar: solid to the floor, hatched to the ceiling of an estimate, a tick at the planned reach. */
function FillBar({ fill, high, plan, color, className }: { fill: number | null; high?: number | null; plan?: number | null; color: string; className?: string }) {
  const w = (v: number | null | undefined) => `${Math.max(0, Math.min(1, v ?? 0)) * 100}%`;
  return (
    <div className={cn("relative h-2.5 w-full overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((fill ?? 0) * 100)}>
      {high != null && fill != null && high > fill && <div className="absolute inset-y-0 left-0 rounded-full opacity-35" style={{ width: w(high), background: `repeating-linear-gradient(135deg, ${color} 0 4px, transparent 4px 7px)` }} />}
      <div className="absolute inset-y-0 left-0 rounded-full transition-all duration-500" style={{ width: w(fill), background: color }} />
      {plan != null && plan > 0 && plan <= 1 && <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: w(plan) }} title={`Planned reach: ${pctText(plan)} of the available audience`} />}
    </div>
  );
}

function Radial({ value, high, color }: { value: number | null; high?: number | null; color: string }) {
  const r = 34, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, value ?? 0)), h = Math.max(v, Math.min(1, high ?? 0));
  return (
    <svg viewBox="0 0 84 84" className="size-20 shrink-0 -rotate-90" role="img" aria-label={`Fill ${pctText(value)}`}>
      <circle cx="42" cy="42" r={r} fill="none" stroke="var(--muted)" strokeWidth="9" />
      {h > v && <circle cx="42" cy="42" r={r} fill="none" stroke={color} strokeOpacity="0.3" strokeWidth="9" strokeDasharray={`${h * c} ${c}`} strokeLinecap="round" />}
      <circle cx="42" cy="42" r={r} fill="none" stroke={color} strokeWidth="9" strokeDasharray={`${v * c} ${c}`} strokeLinecap="round" />
    </svg>
  );
}

function paceLine(p: Pace | null, fill: number | null): { text: string; tone: "ok" | "warn" | "muted"; tip: string } {
  if (!p) return { text: fill == null ? "No pace without an available size" : "Not enough weeks for a pace", tone: "muted", tip: "Pace needs an available size and at least two weekly points." };
  const [half, most] = p.targets;
  const tip = `Method: ${p.method}.${p.delivering === false ? " Nothing has been delivered in the last two weeks." : ""}`;
  if (most?.status === "reached") return { text: `Past 80% fill since ${day(most.date!)}`, tone: "ok", tip };
  if (most?.status === "on_pace") return { text: `${half?.status === "reached" ? "Past 50%" : `50% by ${day(half.date!)}`} · 80% by ${day(most.date!)}`, tone: "ok", tip };
  if (half?.status === "reached") return { text: "Past 50% · will not reach 80% at this pace", tone: "warn", tip };
  if (half?.status === "on_pace") return { text: `50% by ${day(half.date!)} · will not reach 80% at this pace`, tone: "warn", tip };
  return { text: "Will not reach 50% at this pace", tone: "warn", tip };
}

export default function FunnelPage() {
  const m = useMeasure();
  const state = useApi<Data>(m.withP("/api/measure/funnel"));
  const [editor, setEditor] = React.useState<{ open: boolean; start: EditorStart }>({ open: false, start: "list" });
  const open = (start: EditorStart) => setEditor({ open: true, start });
  // ?plan=edit (the Overview's "Add audience sizes") opens the plan editor once, for those who may edit.
  const sp = useSearchParams(), wantsEditor = sp.get("plan") === "edit", opened = React.useRef(false);
  const canEdit = state.data?.can_edit ?? false;
  React.useEffect(() => { if (wantsEditor && canEdit && state.data?.has_plan && !opened.current) { opened.current = true; open("list"); } }, [wantsEditor, canEdit, state.data?.has_plan]);
  const header = (
    <PageHeader icon={Filter} accent={ACCENT} title="Funnel fill"
      description="How much of each planned audience the campaigns have actually reached, stage by stage — unique people reached against the people available."
      actions={<><MeasureBar m={m} />{canEdit && state.data?.has_plan && <Button variant="outline" onClick={() => open("list")}><ListChecks className="size-4" /> Edit plan</Button>}</>} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="funnel fill" /></>;
  return (
    <div>
      {header}
      <Async state={state} loading={<LoadingBlock rows={10} />}>{(d) => <Body d={d} m={m} onEdit={open} reload={state.reload} />}</Async>
      <PlanEditor open={editor.open} onOpenChange={(o) => setEditor((e) => ({ ...e, open: o }))} start={editor.start} m={m} onChanged={state.reload} currency={state.data?.currency ?? "INR"} />
    </div>
  );
}

function HowMeasured({ method, gaps }: { method: string[]; gaps: string[] }) {
  return (
    <details className="group rounded-2xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <Info className="size-4 text-muted-foreground" /> How this is measured
        {gaps.length > 0 && <Badge variant="warning">{gaps.length} {gaps.length === 1 ? "gap" : "gaps"}</Badge>}
        <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 border-t p-4 text-sm leading-relaxed text-muted-foreground">
        <ul className="list-disc space-y-1 pl-5">{method.map((x) => <li key={x}>{x}</li>)}</ul>
        {gaps.length > 0 && <div><p className="mb-1 font-semibold text-foreground">What could not be measured</p><ul className="list-disc space-y-1 pl-5">{gaps.map((g) => <li key={g}>{g}</li>)}</ul></div>}
      </div>
    </details>
  );
}

function Body({ d, m, onEdit, reload }: { d: Data; m: MeasureState; onEdit: (s: EditorStart) => void; reload: () => void }) {
  const cur = d.currency, h = d.headline;
  const client = useIsClient();
  // Cards on screen: a missing figure drops out for a client (one waiting card stands for Available and Fill).
  const shows = (v: number | null | undefined) => (v != null || !client ? 1 : 0);
  const tiles = shows(h.reach.value) + (h.available == null ? (client ? 0 : 1) : 1 + shows(h.fill.now)) + shows(h.frequency.now) + shows(h.cost_per_1000_reached.now) + shows(h.spend.now);
  const noSizes: Missing = { reason: "No audience sizes in the plan yet", action: { label: "Add audience sizes", onClick: () => onEdit("list") } };
  const [pull, setPull] = React.useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const exact = async () => {
    const u = m.withP("/api/measure/funnel/reach");
    if (!u) return;
    setPull({ busy: true, message: null });
    try { const r = await api.post<{ rows: number; message: string }>(u); setPull({ busy: false, message: r.message }); if (r.rows > 0) reload(); }
    catch (e) { setPull({ busy: false, message: (e as Error).message }); }
  };

  if (!d.has_plan) {
    return (
      <div className="space-y-4">
        <EmptyState icon={Layers} title="No audience plan for this brief yet"
          body="Funnel fill compares the people reached with the people available in each planned audience. Start from the campaigns that ran, import the media plan, or add segments by hand. Take each audience size from the platform's own estimate."
          action={d.can_edit ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => onEdit("suggest")}><Sparkles className="size-4" /> Suggest from campaigns</Button>
              <Button variant="outline" onClick={() => onEdit("import")}><FileUp className="size-4" /> Import a media plan (.xlsx/.csv)</Button>
              <Button variant="outline" onClick={() => onEdit("add")}><Plus className="size-4" /> Add a segment</Button>
            </div>
          ) : <p className="text-sm text-muted-foreground">An analyst or admin of this brand can set the plan up.</p>} />
        {!client && d.all_delivery.spend > 0 && <p className="text-center text-sm text-muted-foreground">{show(d.all_delivery.spend, "money", cur, true)} was spent in {periodLabel(d.period)} with no plan to measure it against.</p>}
        <HowMeasured method={d.method} gaps={d.gaps} />
      </div>
    );
  }
  const est = h.reach.basis === "estimated";
  const range = est && h.reach.high != null && h.reach.value != null && h.reach.high > h.reach.value ? `at least · up to ${people(h.reach.high)}` : undefined;
  const fillHigh = est && h.available && h.reach.high != null ? h.reach.high / h.available : null;
  return (
    <div className="space-y-5">
      {/* headline: four cards sit 2×2 (4 across when wide), others in threes, so none is left alone on a row */}
      <div className={cn("grid grid-cols-1 gap-3 min-[420px]:grid-cols-2", tiles === 4 ? "2xl:grid-cols-4" : "lg:grid-cols-3")}>
        <KpiTile label={h.scope === "top_of_funnel" ? "Top-of-funnel reach" : "People reached"} value={h.reach.value == null ? null : people(h.reach.value)} delta={est ? undefined : h.reach_delta} icon={Users} color="var(--c2)" basis={h.reach.basis} note={h.reach.note} range={range}
          sub={h.to_date && d.to_date_period && d.to_date_period.from !== d.period.from ? <span>flight to date {h.to_date.reach.basis === "estimated" ? "≥\u00a0" : ""}{people(h.to_date.reach.value)}</span> : undefined} />
        {/* No sizes in the plan: one waiting card for staff in place of both (clients see neither). */}
        {h.available == null ? (!client && <WaitingCard label="Available audience · Fill" missing={noSizes} />) : <>
        <KpiTile label="Available audience" value={people(h.available)} icon={Radar} color="var(--c3)" sub={<span>{h.scope === "top_of_funnel" ? "in the awareness segments" : "widest stage of the plan"}</span>} />
        {h.fill.now == null ? (!client && <WaitingCard label="Fill" missing={{ reason: "Not measured for this period" }} />) : (
        <div className="glow-card flex min-w-0 items-center gap-3 rounded-2xl border bg-card p-4">
          <Radial value={h.fill.now} high={fillHigh} color={ACCENT} />
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">Fill <BasisBadge basis={h.reach.basis} note={h.reach.note} /></p>
            <p className="font-display text-2xl font-bold leading-tight tabular">{pctText(h.fill.now)}</p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {!est && <DeltaChip d={h.fill} />}{fillHigh != null && h.fill.now != null && fillHigh > h.fill.now && <span className="tabular">up to {pctText(fillHigh)}</span>}
              {h.to_date?.fill != null && d.to_date_period?.from !== d.period.from && <span>to date {pctText(h.to_date.fill)}</span>}
            </p>
          </div>
        </div>)}
        </>}
        <KpiTile label="Average frequency" value={h.frequency.now == null ? null : `${h.frequency.now.toFixed(1)}x`} delta={est ? undefined : h.frequency} good="none" icon={Repeat} color="var(--c5)" basis={h.reach.basis}
          range={est ? "at most: reach is a floor" : undefined} />
        <KpiTile label="Cost per 1,000 reached" value={h.cost_per_1000_reached.now == null ? null : show(h.cost_per_1000_reached.now, "money", cur)} delta={est ? undefined : h.cost_per_1000_reached} good="down" icon={Gauge} color="var(--c7)" basis={h.reach.basis} range={est ? "at most" : undefined} />
        <KpiTile label="Spend" value={h.spend.now == null ? null : show(h.spend.now, "money", cur, true)} delta={h.spend} good="none" icon={BadgeIndianRupee} color="var(--c1)"
          sub={d.unplanned.share ? <span>{pctText(d.unplanned.share)} outside the plan</span> : undefined} />
      </div>

      {d.exact_reach_would_help && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed bg-card p-3 text-sm">
          <Badge variant="warning">Estimated</Badge>
          <span className="min-w-0 flex-1 text-muted-foreground">{pull.message ?? "Some reach here is a floor with a ceiling, because no single de-duplicated figure covers these dates or these campaigns together."}</span>
          {d.can_edit && <Button size="sm" variant="outline" disabled={pull.busy} onClick={() => void exact()}><RefreshCw className={cn("size-4", pull.busy && "animate-spin")} /> {pull.busy ? "Asking the platforms…" : "Get exact reach for these dates"}</Button>}
        </div>
      )}

      <StageFunnel d={d} />
      <SegmentBoard d={d} />
      <Curves d={d} />
      <Unplanned d={d} onEdit={d.can_edit ? () => onEdit("list") : undefined} />
      <HowMeasured method={d.method} gaps={d.gaps} />
    </div>
  );
}

function StageFunnel({ d }: { d: Data }) {
  const stages = d.stages.filter((s) => s.segments > 0);
  const hideSize = useIsClient() && stages.every((s) => s.available == null);
  const top = Math.max(1, ...stages.map((s) => s.available ?? s.reached.high ?? s.reached.value ?? 0));
  const drop = (a: number | null | undefined, b: number | null | undefined) => (a && b != null ? b / a : null);
  return (
    <Card>
      <CardHeader><CardTitle>The funnel, stage by stage</CardTitle><CardDescription>Available audience, people reached, clicks through and conversions. Reached is unique people; engaged and converted are actions.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        {stages.map((s) => {
          const steps = [
            ...(hideSize ? [] : [{ label: "Available", value: s.available, node: <span className="font-semibold tabular">{people(s.available)}</span>, note: s.available_note }]),
            { label: "Reached", value: s.reached.value, node: <Reach m={s.reached} />, rate: s.fill, rateLabel: "fill" },
            { label: "Engaged", value: s.engaged.value, node: <span className="font-semibold tabular">{people(s.engaged.value)}</span>, rate: drop(s.reached.value, s.engaged.value), rateLabel: "clicks per person reached", note: s.engaged.note },
            { label: "Converted", value: s.converted.value, node: <span className="font-semibold tabular">{people(s.converted.value)}</span>, rate: drop(s.engaged.value, s.converted.value), rateLabel: "of clicks", note: s.converted.note },
          ];
          return (
            <div key={s.stage} className="rounded-xl border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="size-2.5 rounded-full" style={{ background: s.color }} /><span className="text-sm font-semibold">{s.label}</span>
                <span className="text-xs text-muted-foreground">{s.segments} segment{s.segments === 1 ? "" : "s"} · {show(s.spend, "money", d.currency, true)}</span>
                {s.available_overlap && <Tip content={<span className="block max-w-xs">{s.available_note}</span>}><span className="cursor-help"><Badge variant="warning">Segments may overlap</Badge></span></Tip>}
                {s.sessions != null && <span className="ml-auto text-xs text-muted-foreground">{people(s.sessions)} site sessions{s.engaged_sessions != null ? `, ${people(s.engaged_sessions)} engaged` : ""}{s.ga4_basis === "estimated" ? " (estimated share)" : ""}</span>}
              </div>
              <div className={cn("grid gap-2", hideSize ? "sm:grid-cols-3" : "sm:grid-cols-4")}>
                {steps.map((st, i) => (
                  <div key={st.label} className="min-w-0">
                    <p className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground"><span>{st.label}</span>{i > 0 && st.rate != null && <Tip content={st.rateLabel}><span className="cursor-help tabular">{st.label === "Engaged" ? st.rate.toFixed(2) : pctText(st.rate)}</span></Tip>}</p>
                    <p className="text-sm">{st.node}</p>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(st.value ? 1.5 : 0, Math.min(100, ((st.value ?? 0) / top) * 100))}%`, background: s.color, opacity: 1 - i * 0.18 }} /></div>
                  </div>
                ))}
              </div>
              {s.available != null && <div className="mt-3 flex items-center gap-3"><FillBar fill={s.fill} high={s.fill_high} color={s.color} /><span className="w-24 shrink-0 text-right text-xs font-semibold tabular">{pctText(s.fill)}{s.fill_high != null && s.fill != null && s.fill_high > s.fill + 0.005 ? ` – ${pctText(s.fill_high)}` : ""}</span></div>}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function SegmentBoard({ d }: { d: Data }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const cur = d.currency;
  // For a client, columns that are empty in every row go: no sizes means no Available and no Pace, and Fill
  // stays only while some row can show its share of the planned reach instead.
  const client = useIsClient();
  const noSize = client && d.segments.every((s) => s.available.value == null);
  const noFill = noSize && d.segments.every((s) => s.vs_plan == null);
  return (
    <Card>
      <CardHeader><CardTitle>Planned segments</CardTitle><CardDescription>Each planned audience: how big it is, how many of its people were reached in {periodLabel(d.period)}, and where it is heading. The tick on a bar is the planned reach.</CardDescription></CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <THead><TR><TH>Segment</TH>{!noSize && <TH className="text-right">Available</TH>}<TH className="text-right">Reached</TH>{!noFill && <TH className="min-w-44">Fill</TH>}<TH className="text-right">Frequency</TH><TH className="text-right">Spend</TH><TH className="text-right">Per 1,000 reached</TH>{!noSize && <TH>Pace</TH>}</TR></THead>
          <TBody>
            {d.segments.map((s) => {
              const color = stageColor(s.funnel_stage), p = paceLine(s.pace, s.fill), isOpen = open === s.id;
              return (
                <React.Fragment key={s.id}>
                  <TR className="cursor-pointer" onClick={() => setOpen(isOpen ? null : s.id)}>
                    <TD>
                      <div className="flex items-start gap-2">
                        <ChevronRight className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                        <div className="min-w-0">
                          <p className="max-w-64 truncate font-semibold" title={s.name}>{s.name}</p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="ink rounded-md px-1.5 py-0.5 font-semibold" style={ink(color, { background: `color-mix(in oklab, ${color} 12%, transparent)` })}>{STAGES.find((x) => x.key === s.funnel_stage)?.label ?? s.funnel_stage}</span>
                            {s.platform ? <PlatformChip platform={s.platform} /> : <span>Across platforms</span>}
                            <span>{s.matched.length} campaign{s.matched.length === 1 ? "" : "s"}</span>
                          </p>
                        </div>
                      </div>
                    </TD>
                    {!noSize && <TD className="text-right">
                      {s.available.value == null ? <Tip content="No available audience size has been entered for this segment, so its fill cannot be computed."><span className="cursor-help"><Badge variant="warning">No size</Badge></span></Tip> : (
                        <div><p className="font-semibold tabular">{people(s.available.value)}</p><p className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground"><BasisBadge basis={s.available.basis} note={s.available.note} /><span className="max-w-32 truncate" title={s.available.note}>{s.available.note || "source not given"}</span></p></div>
                      )}
                    </TD>}
                    <TD className="text-right"><Reach m={s.reached} /><div className="mt-0.5 flex justify-end"><BasisBadge basis={s.reached.value == null ? undefined : s.reached.basis} note={s.reached.note} /></div></TD>
                    {!noFill && <TD>
                      {s.available.value == null ? <span className="text-xs text-muted-foreground">{s.vs_plan != null ? `${pctText(s.vs_plan)} of planned reach` : "—"}</span> : (
                        <div><FillBar fill={s.fill} high={s.fill_high} plan={s.planned_reach != null ? s.planned_reach / s.available.value : null} color={color} />
                          <p className="mt-1 flex justify-between text-xs tabular"><span className="font-semibold">{pctText(s.fill)}{s.fill_high != null && s.fill != null && s.fill_high > s.fill + 0.005 ? ` – ${pctText(s.fill_high)}` : ""}</span>{s.vs_plan != null && <span className="text-muted-foreground">{pctText(s.vs_plan)} of plan</span>}</p></div>
                      )}
                    </TD>}
                    <TD className="text-right tabular">{s.frequency == null ? "—" : `${s.reached.basis === "estimated" ? "≤ " : ""}${s.frequency.toFixed(1)}x`}</TD>
                    <TD className="text-right tabular">{show(s.spend, "money", cur, true)}</TD>
                    <TD className="text-right tabular">{s.cost_per_1000_reached == null ? "—" : `${s.reached.basis === "estimated" ? "≤ " : ""}${show(s.cost_per_1000_reached, "money", cur)}`}</TD>
                    {!noSize && <TD><Tip content={<span className="block max-w-xs">{p.tip}</span>}><span className={cn("cursor-help text-xs", p.tone === "warn" ? "font-semibold text-amber-600 dark:text-amber-400" : p.tone === "ok" ? "font-semibold text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>{p.text}</span></Tip></TD>}
                  </TR>
                  {isOpen && (
                    <TR><TD colSpan={8 - (noSize ? 2 : 0) - (noFill ? 1 : 0)} className="bg-muted/30">
                      <div className="space-y-2 py-1 text-sm">
                        <p className="text-xs text-muted-foreground">{s.reached.note}{s.notes ? ` ${s.notes}` : ""}</p>
                        {s.to_date && d.to_date_period && d.to_date_period.from !== d.period.from && <p className="text-xs">Flight to date ({periodLabel(d.to_date_period)}): <Reach m={s.to_date.reached} /> reached, fill {pctText(s.to_date.fill)}.</p>}
                        {!s.matched.length ? <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">No campaign matched this segment in the period. Check its rules in the plan.</p> : (
                          <table className="w-full text-xs">
                            <thead><tr className="text-left text-muted-foreground"><th className="py-1 font-medium">Matched campaign</th><th className="font-medium">Reach read at</th><th className="text-right font-medium">Reached</th><th className="text-right font-medium">Impressions</th><th className="text-right font-medium">Spend</th></tr></thead>
                            <tbody>{s.matched.map((c) => (
                              <tr key={`${c.platform}|${c.campaign}`} className="border-t"><td className="py-1"><PlatformChip platform={c.platform} className="mr-1.5" />{c.campaign}</td><td>{c.level === "campaign" ? "campaign" : `${c.ad_sets} ad set${c.ad_sets === 1 ? "" : "s"}`}</td>
                                <td className="text-right"><Reach m={c.reached} /></td><td className="text-right tabular">{people(c.impressions)}</td><td className="text-right tabular">{show(c.spend, "money", cur, true)}</td></tr>
                            ))}</tbody>
                          </table>
                        )}
                      </div>
                    </TD></TR>
                  )}
                </React.Fragment>
              );
            })}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Curves({ d }: { d: Data }) {
  const options = [
    ...d.stages.filter((s) => s.curve).map((s) => ({ key: `stage:${s.stage}`, label: `${s.label} (stage)` })),
    ...d.segments.filter((s) => s.curve).map((s) => ({ key: `seg:${s.id}`, label: s.name })),
  ];
  const [sel, setSel] = React.useState<string>("");
  const key = options.some((o) => o.key === sel) ? sel : options[0]?.key ?? "";
  if (!options.length) return null;
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  const seg = kind === "seg" ? d.segments.find((s) => s.id === id) : undefined;
  const stage: StageDetail | undefined = kind === "stage" ? d.stages.find((s) => s.stage === id) : undefined;
  const curve = seg?.curve ?? stage?.curve ?? null;
  const available = seg ? seg.available.value : stage?.available ?? null;
  const banded = curve?.points.some((p) => p.high != null && p.high > p.value * 1.01);
  const data = (curve?.points ?? []).map((p) => ({ label: new Date(`${p.date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), reached: Math.round(p.value), ...(banded ? { ceiling: p.high != null ? Math.round(p.high) : null } : {}), ...(available ? { available } : {}) }));
  const p = seg ? paceLine(seg.pace, seg.fill) : null;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div><CardTitle>Cumulative reach</CardTitle><CardDescription>People reached since the start of the flight{d.curve_period ? ` (${periodLabel(d.curve_period)})` : ""}, week by week.</CardDescription></div>
        <select aria-label="Segment or stage" value={key} onChange={(e) => setSel(e.target.value)} className="h-9 max-w-full rounded-lg border bg-card px-2 text-sm">{options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
      </CardHeader>
      <CardContent className="space-y-2">
        <Chart spec={{ type: "line", data, series: [{ key: "reached", label: curve?.basis === "estimated" ? "Reached (estimate)" : "Reached", color: ACCENT }, ...(banded ? [{ key: "ceiling", label: "Ceiling of the estimate", color: "var(--c8)" }] : []), ...(available ? [{ key: "available", label: "Available audience", color: "var(--c3)" }] : [])], height: 260 }} />
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><BasisBadge basis={curve?.basis} />{curve?.method}{p && seg?.pace && <span>· Pace: {p.text} ({seg.pace.method}).</span>}</p>
      </CardContent>
    </Card>
  );
}

function Unplanned({ d, onEdit }: { d: Data; onEdit?: () => void }) {
  const u = d.unplanned;
  const [group, setGroup] = React.useState<"spend" | "impressions">("spend");
  if (u.spend <= 0 && u.impressions <= 0) return null;
  const rows = [...u.rows].sort((a, b) => b[group] - a[group]);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div><CardTitle>Unplanned delivery</CardTitle><CardDescription>{show(u.spend, "money", d.currency, true)}{u.share != null ? ` (${pctText(u.share)} of spend)` : ""} went to {u.entities} campaign{u.entities === 1 ? "" : "s"} or ad set{u.entities === 1 ? "" : "s"} that match no planned segment. It fills no planned audience.</CardDescription></div>
        <div className="flex items-center gap-2"><Segmented value={group} onChange={setGroup} options={[{ key: "spend", label: "By spend" }, { key: "impressions", label: "By impressions" }]} label="Sort" />{onEdit && <Button size="sm" variant="outline" onClick={onEdit}>Add to the plan</Button>}</div>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <THead><TR><TH>Campaign</TH><TH>Stage</TH><TH>Audience type</TH><TH className="text-right">Reached</TH><TH className="text-right">Impressions</TH><TH className="text-right">Spend</TH></TR></THead>
          <TBody>{rows.map((r) => (
            <TR key={`${r.platform}|${r.campaign}`}><TD><PlatformChip platform={r.platform} className="mr-1.5" />{r.campaign}</TD><TD>{STAGES.find((s) => s.key === r.funnel_stage)?.label ?? "Not classified"}</TD><TD>{r.audience_type || "Not set"}</TD>
              <TD className="text-right"><Reach m={r.reached} /></TD><TD className="text-right tabular">{people(r.impressions)}</TD><TD className="text-right tabular">{show(r.spend, "money", d.currency, true)}</TD></TR>
          ))}</TBody>
        </Table>
      </CardContent>
    </Card>
  );
}
