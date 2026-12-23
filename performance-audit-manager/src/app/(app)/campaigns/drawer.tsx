"use client";
import * as React from "react";
import * as D from "@radix-ui/react-dialog";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Sparkles, X } from "lucide-react";
import { useApi } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/form";
import { Async, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ConfidenceChip, PlatformDot, ScoreBar, StageTag, StatusChip, VerdictChip } from "./parts";
import type { IndexView } from "./page";

type Detail = {
  entity_key: string; campaign: string; platform: string; funnel_stage: string; verdict: string | null; verdict_rule: string; confidence: string | null; written: boolean; why: string; better: string;
  drivers: { flag: string; text: string }[]; show: { spend: string; results: string; cpa: string; score: string; could_save: string | null }; could_save_basis: string | null; lever: string | null;
  waterfall: { metric: string; prev: number; now: number; prev_display: string; now_display: string; total_display: string; interval: string | null; significant: boolean | null;
    period: { a: { label: string; from: string; to: string }; b: { label: string; from: string; to: string } }; steps: { key: string; label: string; pts: number; pts_display: string; delta: number; delta_display: string }[] } | null;
  indices: IndexView[]; adsets: { adset: string; rows: Record<string, IndexView> }[];
  creatives: { entity_key: string; ad: string; adset: string; decay: number | null; decay_display: string; status: string; reason_na: string | null; break_x: number | null; axis: string; fatigued: boolean; curve: { x: number; ctr: number }[] }[];
  reach_curve: { frequency: number; reach_per_spend: number | null }[]; saturation: IndexView | null;
};
const axis = { tickLine: false, axisLine: false, fontSize: 11 } as const;

export function CampaignDrawer({ entityKey, onClose, withC }: { entityKey: string | null; onClose: () => void; withC: (url: string) => string }) {
  const state = useApi<Detail>(entityKey ? withC(`/api/forensics/campaign?key=${encodeURIComponent(entityKey)}`) : null);
  return (
    <D.Root open={!!entityKey} onOpenChange={(o) => { if (!o) onClose(); }}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
        <D.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l bg-background shadow-2xl outline-none">
          <div className="flex items-start justify-between gap-3 border-b px-4 py-3 sm:px-6">
            <div className="min-w-0">
              <D.Title className="break-words font-display text-lg font-bold leading-tight">{state.data?.campaign ?? "Campaign"}</D.Title>
              <D.Description className="sr-only">Cost waterfall, index values, fatigue curve and the written finding for this campaign</D.Description>
              {state.data && <div className="mt-1.5 flex flex-wrap items-center gap-2"><VerdictChip verdict={state.data.verdict} /><ConfidenceChip confidence={state.data.confidence} /><PlatformDot platform={state.data.platform} /><StageTag stage={state.data.funnel_stage} /></div>}
            </div>
            <D.Close className="grid size-9 shrink-0 place-items-center rounded-xl hover:bg-muted" aria-label="Close"><X className="size-4" /></D.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <Async state={state} loading={<LoadingBlock rows={8} />}>{(d) => <Body d={d} />}</Async>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function Body({ d }: { d: Detail }) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[["Spend", d.show.spend], ["Results", d.show.results], ["Cost / result", d.show.cpa], ["Score", d.show.score]].map(([l, v]) => (
          <div key={l} className="rounded-xl border p-2.5"><p className="text-[11px] text-muted-foreground">{l}</p><p className="font-display text-lg font-bold tabular">{v}</p></div>
        ))}
      </div>

      <section>
        <H title="The finding" right={d.written ? <Badge variant="brand"><Sparkles /> written by a model, figures from the register</Badge> : <Badge variant="outline">written from the rules</Badge>} />
        {d.why ? <p className="text-sm leading-relaxed">{d.why}</p> : <p className="text-sm text-muted-foreground">S6 has not judged this campaign yet.</p>}
        {d.better && <div className="mt-3 rounded-xl border-l-[3px] bg-muted/40 px-3 py-2" style={{ borderColor: "var(--m-funnel)" }}><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What would have made it better</p><p className="mt-0.5 text-sm leading-relaxed">{d.better}</p></div>}
        {d.verdict_rule && <p className="mt-2 text-xs text-muted-foreground">Rule that decided: {d.verdict_rule}.</p>}
      </section>

      <section>
        <H title={`Why cost per ${d.waterfall?.metric === "cpc" ? "click" : "result"} moved`} right={d.waterfall ? <span className="text-xs text-muted-foreground">{d.waterfall.total_display}{d.waterfall.interval ? ` (${d.waterfall.interval})` : ""}{d.waterfall.significant === false ? " · not significant" : ""}</span> : null} />
        {d.waterfall ? <Waterfall w={d.waterfall} /> : <Empty>It did not run long enough in the window to split its cost into CPM, click-through and conversion-rate effects.</Empty>}
        {d.show.could_save && <p className="mt-2 text-sm"><span className="font-semibold">{d.show.could_save}</span> <span className="text-muted-foreground">could have been saved: {d.could_save_basis}.</span> <Badge variant="info">modelled</Badge></p>}
      </section>

      <section>
        <H title="Its indices, each against two benchmarks" />
        {d.indices.length ? (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <THead><TR><TH>Index</TH><TH className="text-right">Value</TH><TH className="text-right">Own</TH><TH className="text-right">Category</TH><TH>Score</TH><TH>Status</TH></TR></THead>
              <TBody>{d.indices.map((r) => (
                <TR key={r.index_key}>
                  <TD className="font-medium">{r.label}</TD>
                  <TD className="text-right tabular">{r.reason_na ? "—" : <span className="font-semibold">{r.display}</span>}{r.ci && <p className="whitespace-nowrap text-[11px] text-muted-foreground">{r.ci}</p>}</TD>
                  <TD className="whitespace-nowrap text-right text-muted-foreground tabular">{r.own}</TD><TD className="whitespace-nowrap text-right text-muted-foreground tabular">{r.category}</TD>
                  <TD><ScoreBar score={r.score} /></TD><TD><StatusChip status={r.status} reason={r.reason_na} /></TD>
                </TR>
              ))}</TBody>
            </Table>
          </div>
        ) : <Empty>No index values are stored for this campaign.</Empty>}
      </section>

      <Fatigue d={d} />

      {d.reach_curve.length >= 4 && (
        <section>
          <H title="Reach bought per unit of spend, as frequency built" right={d.saturation ? <span className="text-xs text-muted-foreground">saturation point: {d.saturation.display}</span> : null} />
          <div style={{ height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={d.reach_curve.map((p, i) => ({ ...p, i: i + 1 }))} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="i" {...axis} tickFormatter={(v) => `wk ${v}`} /><YAxis yAxisId="l" {...axis} width={44} /><YAxis yAxisId="r" orientation="right" {...axis} width={32} />
                <Tooltip content={<Tt rows={[["reach_per_spend", "Reach per unit of spend"], ["frequency", "Frequency"]]} title={(p) => `Week ${p.i}`} />} />
                <Line yAxisId="l" type="monotone" dataKey="reach_per_spend" stroke="var(--c1)" strokeWidth={2.2} dot={false} /><Line yAxisId="r" type="monotone" dataKey="frequency" stroke="var(--c4)" strokeWidth={2} strokeDasharray="4 3" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {d.adsets.length > 0 && (
        <section>
          <H title={`Ad sets (${d.adsets.length})`} />
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <THead><TR><TH>Ad set</TH><TH className="text-right">Best 7 days of results</TH><TH>Learning</TH><TH className="text-right">Media efficiency</TH><TH className="text-right">Cost change</TH></TR></THead>
              <TBody>{d.adsets.map((a) => (
                <TR key={a.adset}><TD className="max-w-[14rem] truncate font-medium" title={a.adset}>{a.adset}</TD><TD className="text-right tabular">{a.rows.learning?.display ?? "—"}</TD>
                  <TD>{a.rows.learning ? <Badge variant={(a.rows.learning.score ?? 0) >= 100 ? "success" : "warning"}>{(a.rows.learning.score ?? 0) >= 100 ? "exited" : "in learning"}</Badge> : <span className="text-muted-foreground">—</span>}</TD>
                  <TD className="text-right tabular">{a.rows.mei?.reason_na ? "—" : a.rows.mei?.display ?? "—"}</TD><TD className="text-right tabular">{a.rows.cpa_decomp?.reason_na ? "—" : a.rows.cpa_decomp?.display ?? "—"}</TD></TR>
              ))}</TBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}

const H = ({ title, right }: { title: string; right?: React.ReactNode }) => (<div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="font-display text-sm font-bold">{title}</h3>{right}</div>);
const Empty = ({ children }: { children: React.ReactNode }) => (<p className="rounded-xl border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">{children}</p>);

function Tt({ active, payload, rows, title }: { active?: boolean; payload?: { payload?: Record<string, unknown> }[]; rows: [string, string][]; title: (p: Record<string, unknown>) => string }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const f = (v: unknown) => (typeof v === "number" ? new Intl.NumberFormat("en-IN", { maximumFractionDigits: Math.abs(v) < 10 ? 3 : 1 }).format(v) : String(v ?? "—"));
  return (
    <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <p className="mb-1 font-semibold">{title(p)}</p>
      {rows.map(([k, l]) => <div key={k} className="flex justify-between gap-4"><span className="text-muted-foreground">{l}</span><span className="font-semibold tabular">{f(p[k])}</span></div>)}
    </div>
  );
}

/** Cost per result, earlier period → the three effects → later period. Red raises cost, green lowers it. */
function Waterfall({ w }: { w: NonNullable<Detail["waterfall"]> }) {
  let run = w.prev;
  const data: { name: string; base: number; val: number; kind: "total" | "up" | "down"; show: string }[] = [{ name: "Before", base: 0, val: w.prev, kind: "total", show: w.prev_display }];
  for (const s of w.steps) { const next = run + s.delta; data.push({ name: s.label, base: Math.min(run, next), val: Math.abs(s.delta), kind: s.delta >= 0 ? "up" : "down", show: `${s.delta >= 0 ? "+" : "−"}${s.delta_display} (${s.pts_display} points)` }); run = next; }
  data.push({ name: "After", base: 0, val: w.now, kind: "total", show: w.now_display });
  const color = { total: "var(--c1)", up: "var(--c7)", down: "var(--c5)" };
  return (
    <div>
      <div style={{ height: 220 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="name" {...axis} interval={0} /><YAxis {...axis} width={48} />
            <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} content={<Tt rows={[["show", "Cost"]]} title={(p) => String(p.name)} />} />
            <Bar dataKey="base" stackId="w" fill="transparent" isAnimationActive={false} />
            <Bar dataKey="val" stackId="w" radius={[6, 6, 0, 0]} maxBarSize={56}>{data.map((x, i) => <Cell key={i} fill={color[x.kind]} />)}</Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Before: {w.period.a.label} ({w.period.a.from} to {w.period.a.to}) · {w.prev_display}. After: {w.period.b.label} ({w.period.b.from} to {w.period.b.to}) · {w.now_display}.</p>
    </div>
  );
}

function Fatigue({ d }: { d: Detail }) {
  const withCurve = d.creatives.filter((c) => c.curve.length >= 4);
  const [pick, setPick] = React.useState<string>("");
  const cur = withCurve.find((c) => c.entity_key === pick) ?? withCurve[0];
  return (
    <section>
      <H title="Creative fatigue" right={withCurve.length > 1 ? <div className="w-[13rem]"><Select aria-label="Creative" className="h-8 text-xs" value={cur?.entity_key ?? ""} onChange={(e) => setPick(e.target.value)}>{withCurve.map((c) => <option key={c.entity_key} value={c.entity_key}>{c.ad} — {c.decay_display}</option>)}</Select></div> : null} />
      {!cur ? <Empty>{d.creatives.length ? d.creatives[0].reason_na ?? "No creative has seven days of delivery to fit a curve to." : "No ad-level rows for this campaign, so no fatigue curve."}</Empty> : (
        <>
          <div style={{ height: 200 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={cur.curve} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} {...axis} /><YAxis {...axis} width={44} tickFormatter={(v) => `${v}%`} />
                <Tooltip content={<Tt rows={[["ctr", "Click-through rate, %"]]} title={(p) => `Exposure ${p.x}`} />} />
                {cur.break_x != null && <ReferenceLine x={cur.break_x} stroke="var(--c7)" strokeDasharray="4 3" label={{ value: "break", fontSize: 10, fill: "var(--c7)", position: "top" }} />}
                <Line type="monotone" dataKey="ctr" stroke="var(--c2)" strokeWidth={2.2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-1 text-xs text-muted-foreground"><span className="font-semibold text-foreground">{cur.ad}</span>: click-through rate is down {cur.decay_display} from its fitted peak{cur.fatigued ? " — worn out" : ""}. Horizontal axis: {cur.axis || "cumulative exposure"}.</p>
        </>
      )}
    </section>
  );
}
