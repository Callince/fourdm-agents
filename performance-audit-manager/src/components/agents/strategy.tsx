"use client";
import * as React from "react";
import { CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, ArrowRight, BellRing, CalendarClock, FlaskConical, GitBranch, Lightbulb, LineChart as LineIcon, Megaphone, PieChart, Rocket, Scissors, ShieldQuestion, Sparkles, Target, TrendingUp, Users } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PLATFORMS } from "@/lib/audit";
import { cn, compact, fmtInt } from "@/lib/utils";
import type { AgentViewProps } from "./index";

/** S9 · Strategy & next campaign — the visual summary. The same body is used by the /plan page. Safe on any partial output. */

type R = Record<string, unknown>;
const obj = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = (v: unknown): R[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") as R[] : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const A = "var(--m-plan)";
const PCOL = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.color])) as Record<string, string>;
const KIND: Record<string, { label: string; variant: "success" | "danger" | "warning" | "info" | "muted" }> = {
  keep: { label: "Keep", variant: "success" }, drop: { label: "Drop", variant: "danger" }, fix: { label: "Fix", variant: "warning" }, funnel: { label: "Funnel", variant: "info" }, index: { label: "Index", variant: "warning" },
  budget: { label: "Budget", variant: "info" }, awareness: { label: "Demand", variant: "info" }, baseline: { label: "Baseline", variant: "muted" },
};
export const METHOD_SHORT: Record<string, string> = { mmm: "Regression mix model", response_curves: "Response curves", proportional: "Proportional split" };

export type Disp = (id: string | null | undefined) => string;
export type Fill = (text: unknown) => string;
/** Display lookup and token fill from whatever map the caller has ({id: "₹1,240"} or {id: {display}}). */
export function makeDisp(...maps: unknown[]): { d: Disp; fill: Fill } {
  const m = new Map<string, string>();
  for (const mp of maps) for (const [k, v] of Object.entries(obj(mp))) { const s = typeof v === "string" ? v : str(obj(v).display); if (s) m.set(k, s); }
  const d: Disp = (id) => (id && m.get(id.replace(/^\{\{|\}\}$/g, ""))) || "—";
  const fill: Fill = (t) => str(t).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, id: string) => m.get(id.trim()) ?? "[figure not available]");
  return { d, fill };
}
const cid = (r: R, k: string) => { const v = str(obj(r.cells)[k]); return v ? v.replace(/^\{\{|\}\}$/g, "") : null; };

export const Modelled = ({ basis = "modelled" }: { basis?: string }) => (basis === "modelled" || basis === "assumed" ? <span className="ml-1 rounded-full border border-dashed px-1.5 py-px align-middle text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{basis}</span> : null);
const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{children}</p>;
function Section({ icon: Icon, title, desc, color = A, right, children, id }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; desc?: React.ReactNode; color?: string; right?: React.ReactNode; children: React.ReactNode; id?: string }) {
  return (
    <Card id={id} className="scroll-mt-20">
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2"><Icon className="size-5 shrink-0" style={{ color }} /> {title}</CardTitle>
          {desc && <CardDescription className="mt-1">{desc}</CardDescription>}
        </div>
        {right}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
export function Tile({ icon: Icon, label, value, sub, color = A }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="glow-card rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-[18px]" style={{ color }} /></span>
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
      </div>
      <p className="mt-2.5 font-display text-2xl font-bold tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Curve({ c, d, unit }: { c: R; d: Disp; unit: string }) {
  const pts = arr(c.points).map((p) => ({ spend: num(p.spend) ?? 0, results: num(p.results) ?? 0 }));
  if (pts.length < 2) return null;
  const at = (x: number | null) => { if (x == null) return null; let b = pts[0]; for (const p of pts) if (Math.abs(p.spend - x) < Math.abs(b.spend - x)) b = p; return b.results; };
  const cur = num(c.current_weekly), rec = num(c.recommended_weekly), sat = num(c.saturation_spend);
  const color = PCOL[str(c.platform)] ?? "var(--c1)";
  return (
    <div className="rounded-2xl border p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold">{str(c.label) || str(c.channel)}</p>
        <Badge variant="outline">R² {d(cid(c, "r2"))}</Badge>
      </div>
      <div className="mt-2 h-40 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={pts} margin={{ top: 8, right: 10, left: -14, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="spend" type="number" domain={[0, "dataMax"]} tickLine={false} axisLine={false} fontSize={10} tickFormatter={(v) => compact(Number(v))} />
            <YAxis tickLine={false} axisLine={false} fontSize={10} width={44} tickFormatter={(v) => compact(Number(v))} />
            <Tooltip content={({ active, payload }) => (!active || !payload?.length ? null : (
              <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
                <p>Weekly spend <b className="tabular">{fmtInt(Number((payload[0].payload as { spend: number }).spend))}</b></p>
                <p>Weekly {unit} <b className="tabular">{fmtInt(Number((payload[0].payload as { results: number }).results))}</b> <span className="text-muted-foreground">modelled</span></p>
              </div>))} />
            {sat != null && sat <= pts[pts.length - 1].spend && <ReferenceLine x={sat} stroke="var(--muted-foreground)" strokeDasharray="4 4" />}
            <Line type="monotone" dataKey="results" stroke={color} strokeWidth={2.5} dot={false} isAnimationActive={false} />
            {cur != null && at(cur) != null && <ReferenceDot x={cur} y={at(cur)!} r={5} fill="var(--foreground)" stroke="var(--card)" strokeWidth={2} />}
            {rec != null && at(rec) != null && <ReferenceDot x={rec} y={at(rec)!} r={6} fill="var(--c5)" stroke="var(--card)" strokeWidth={2} />}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-foreground" /> last period {d(cid(c, "current"))}/wk</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: "var(--c5)" }} /> recommended {d(cid(c, "recommended"))}/wk</span>
        <span>flattens near {d(cid(c, "saturation"))}/wk</span>
      </div>
    </div>
  );
}

export function PlanBody({ plan, d, fill, compactView }: { plan: R; d: Disp; fill: Fill; compactView?: boolean }) {
  const kt = obj(plan.kpi_tree), bud = obj(plan.budget), nar = obj(plan.narrative), cad = obj(plan.cadence), cz = obj(plan.causal), nw = obj(plan.next_window);
  const split = arr(bud.split), curves = arr(bud.curves), lessons = arr(plan.lessons), tests = arr(plan.test_plan), auds = arr(plan.audiences), creative = arr(plan.creative_direction);
  const result = str(kt.result) || "results";
  const ns = obj(kt.north_star), branches = arr(kt.branches);
  const method = str(bud.method);
  const exp = obj(bud.expected);
  const maxShare = Math.max(0.01, ...split.flatMap((s) => [num(s.share) ?? 0, num(s.was_share) ?? 0]));
  const czSeries = arr(cz.series).map((s) => ({ week: str(s.week).slice(5), actual: num(s.actual), expected: num(s.expected), post: !!s.post }));
  const firstPost = czSeries.find((s) => s.post)?.week;
  const prevL = strs(obj(plan.previous_lessons).lessons);
  if (!split.length && !lessons.length) return <Empty>The next-campaign plan has no content yet. {strs(obj(plan.coverage).gaps)[0] ?? "Run S9 after S4 has built the daily facts."}</Empty>;
  return (
    <div className="space-y-4">
      {str(nar.headline) && (
        <div className="brand-gradient rounded-2xl p-[1px]">
          <div className="rounded-[15px] bg-card p-5">
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider" style={{ color: A }}><Rocket className="size-4" /> The plan in one line</p>
            <p className="mt-2 font-display text-lg font-semibold leading-snug sm:text-xl">{fill(nar.headline)}</p>
            <p className="mt-2 text-xs text-muted-foreground">{str(nw.start) || "—"} to {str(nw.end) || "—"}{num(nw.days) != null ? ` · ${num(nw.days)} days` : ""}{str(bud.basis) === "assumed" ? " · budget assumed from the audit window's run-rate" : ""}</p>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={PieChart} label="Budget" value={d("S9.next.budget")} sub={str(bud.basis) === "assumed" ? "assumed — not in the brief" : "from the brief"} />
        <Tile icon={TrendingUp} color="var(--c5)" label={`Expected ${result}`} value={<>{d("S9.target.results")}{str(exp.basis) && <Modelled basis={str(exp.basis)} />}</>} sub={d("S9.target.results.low") !== "—" ? `range ${d("S9.target.results.low")} – ${d("S9.target.results.high")}` : "no range: no curve could be fitted"} />
        <Tile icon={Target} color="var(--c2)" label={str(ns.kpi) || "North star"} value={d(str(obj(ns.cells).target))} sub={`baseline ${d(str(obj(ns.cells).baseline))}`} />
        <Tile icon={LineIcon} color="var(--c3)" label="Method" value={<span className="text-lg">{METHOD_SHORT[method] ?? "—"}</span>} sub={num(bud.weeks_available) != null ? `${num(bud.weeks_available)} complete weeks of data` : undefined} />
      </div>

      <Section icon={Lightbulb} title="Lessons carried forward" desc="Each lesson is tied to the figures it rests on. The next audit of this brand starts from them." color="var(--c4)">
        {lessons.length ? (
          <ul className="space-y-2.5">
            {lessons.map((l, i) => { const k = KIND[str(l.kind)] ?? KIND.baseline; return (
              <li key={i} className="flex items-start gap-3 rounded-xl border p-3">
                <Badge variant={k.variant} className="mt-0.5 shrink-0">{k.label}</Badge>
                <div className="min-w-0"><p className="text-sm leading-relaxed">{fill(l.lesson).replace(/`/g, "")}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">Evidence: {strs(l.evidence_cells).slice(0, 4).map((id) => d(id)).join(" · ")}</p></div>
              </li>); })}
          </ul>) : <Empty>No lesson could be tied to evidence in this audit.</Empty>}
        {prevL.length > 0 && (<div className="mt-4 rounded-xl bg-muted/50 p-3"><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">From the previous audit ({str(obj(plan.previous_lessons).from)})</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{prevL.map((l, i) => <li key={i}>{fill(l)}</li>)}</ul></div>)}
      </Section>

      <Section icon={GitBranch} title="KPI tree" desc="Every target is a rule applied to a baseline computed from this account's own data." color="var(--c2)">
        {str(ns.kpi) ? (
          <div className="space-y-3">
            <div className="rounded-2xl border-2 p-4" style={{ borderColor: "color-mix(in oklab, var(--c2) 45%, transparent)" }}>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">North star</p>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1"><span className="font-display text-lg font-bold">{str(ns.kpi)}</span>
                <span className="tabular text-muted-foreground">{d(str(obj(ns.cells).baseline))}</span><ArrowRight className="size-4 text-muted-foreground" /><span className="font-display text-xl font-bold tabular" style={{ color: "var(--c2)" }}>{d(str(obj(ns.cells).target))}</span></div>
              <p className="mt-1 text-xs text-muted-foreground">{str(ns.basis)}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {branches.map((b, i) => (
                <div key={i} className="rounded-xl border p-3">
                  <p className="text-sm font-semibold">{str(b.kpi)}</p>
                  <div className="mt-1.5 flex items-baseline gap-2"><span className="tabular text-sm text-muted-foreground">{d(str(obj(b.cells).baseline))}</span><ArrowRight className="size-3.5 text-muted-foreground" /><span className="font-display text-lg font-bold tabular">{d(str(obj(b.cells).target))}</span></div>
                  <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{str(b.basis)}</p>
                </div>))}
            </div>
            {arr(kt.promised).length > 0 && <p className="text-xs text-muted-foreground">Promised in the brief: {arr(kt.promised).map((p) => `${str(p.kpi)} ${d(str(p.cell))}`).join(" · ")}</p>}
          </div>) : <Empty>No KPI tree: the baselines could not be computed.</Empty>}
      </Section>

      <Section icon={PieChart} title="Budget split" color="var(--c1)" desc={fill(bud.minimum_note) || undefined} right={<Badge variant={method === "proportional" ? "warning" : "info"}>{METHOD_SHORT[method] ?? "No method"}</Badge>}>
        {split.length ? (<>
          {str(nar.budget_rationale) && <p className="mb-4 text-sm leading-relaxed">{fill(nar.budget_rationale)}</p>}
          <div className="space-y-3">
            {split.map((s, i) => { const col = PCOL[str(s.platform)] ?? "var(--c1)"; const was = (num(s.was_share) ?? 0) / maxShare * 100, now = (num(s.share) ?? 0) / maxShare * 100; const ch = num(s.change_pts) ?? 0; return (
              <div key={i} className="grid items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,220px)_1fr_auto]">
                <div className="min-w-0"><p className="truncate text-sm font-semibold">{str(s.label) || str(s.channel)}</p>
                  <p className="text-[11px] text-muted-foreground">{s.held ? `held at last share — ${str(s.held_why) || "no curve"}` : `next result costs about ${d(cid(s, "mcpa"))}`}</p></div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2"><div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-muted-foreground/45" style={{ width: `${was}%` }} /></div><span className="w-12 text-right text-[11px] tabular text-muted-foreground">{d(cid(s, "was"))}</span></div>
                  <div className="flex items-center gap-2"><div className="h-3 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full transition-all duration-500" style={{ width: `${now}%`, background: col }} /></div><span className="w-12 text-right text-xs font-semibold tabular">{d(cid(s, "share"))}</span></div>
                </div>
                <div className="flex items-center gap-2 sm:justify-end"><span className="font-display text-sm font-bold tabular">{d(cid(s, "amount"))}</span>
                  {!s.held && Math.abs(ch) >= 0.5 && <Badge variant={ch > 0 ? "success" : "warning"}>{ch > 0 ? "+" : ""}{ch.toFixed(1)} pts</Badge>}</div>
              </div>); })}
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><span className="h-2 w-5 rounded-full bg-muted-foreground/45" /> share in the audit window</span><span className="inline-flex items-center gap-1.5"><span className="h-2 w-5 rounded-full" style={{ background: "var(--c1)" }} /> recommended share</span></p>
          {!compactView && (
            <div className="mt-4 overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Channel</th><th className="px-3 py-2 text-right">Budget</th><th className="px-3 py-2 text-right">Expected {result}</th><th className="px-3 py-2 text-right">Range</th><th className="px-3 py-2 text-right">Cost of the next result</th><th className="px-3 py-2">Basis</th></tr></thead>
                <tbody>{split.map((s, i) => (<tr key={i} className="border-b last:border-0"><td className="px-3 py-2 font-medium">{str(s.label)}</td><td className="px-3 py-2 text-right tabular">{d(cid(s, "amount"))}</td><td className="px-3 py-2 text-right tabular">{d(cid(s, "expected"))}</td>
                  <td className="px-3 py-2 text-right tabular text-muted-foreground">{cid(s, "expected_low") ? `${d(cid(s, "expected_low"))} – ${d(cid(s, "expected_high"))}` : "—"}</td><td className="px-3 py-2 text-right tabular">{d(cid(s, "mcpa"))}</td><td className="px-3 py-2">{s.held ? <Badge variant="muted">held</Badge> : <Modelled basis={str(s.basis)} />}</td></tr>))}</tbody>
              </table>
            </div>)}
          {curves.length > 0 ? (<div className="mt-5"><p className="mb-2 text-sm font-semibold">Response curves — current against recommended <Modelled /></p><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{curves.map((c, i) => <Curve key={i} c={c} d={d} unit={result} />)}</div>
            <p className="mt-2 text-[11px] text-muted-foreground">A curve describes only the spend range this account has visited; beyond it the line is an extrapolation.</p></div>)
            : <p className="mt-4 text-sm text-muted-foreground">No response curve could be fitted, so there is no curve to show. The split leans on the audit window&apos;s cost per result.</p>}
        </>) : <Empty>No split could be computed: the daily facts hold no spend.</Empty>}
      </Section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section icon={FlaskConical} title="Test plan" color="var(--c3)" desc="Sample sizes from a two-proportion power analysis. Do not read a test before both arms reach the sample.">
          {tests.length ? (<div className="space-y-3">{tests.map((t, i) => (
            <div key={i} className="rounded-xl border p-3">
              <div className="flex items-start gap-2"><Badge variant="info">{str(t.id)}</Badge><p className="text-sm font-medium leading-snug">{str(t.hypothesis)}</p></div>
              <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                {[["Baseline", d(cid(t, "baseline")), str(t.metric)], ["Detects", `${d(cid(t, "mde"))} relative`, "smallest change"], ["Sample per arm", d(cid(t, "n")), str(t.sample_unit)], ["Duration", d(cid(t, "days")), `media ${d(cid(t, "budget"))}`]].map(([l, v, s]) => (
                  <div key={l} className="rounded-lg bg-muted/50 p-2"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{l}</p><p className="font-display text-sm font-bold tabular">{v}</p><p className="truncate text-[10px] text-muted-foreground">{s}</p></div>))}
              </div>
              {str(t.note) && <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{str(t.note)}</p>}
            </div>))}</div>) : <Empty>No test could be sized: the baseline rates are missing.</Empty>}
        </Section>

        <Section icon={Users} title="Audience and retargeting plan" color="var(--m-live)" desc="Segments from Audience & funnel (S7), each with the exclusions that stop two audiences bidding for the same person.">
          {auds.length ? (<div className="space-y-2.5">{auds.map((a, i) => (
            <div key={i} className="rounded-xl border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold">{str(a.segment)}</p><span className="text-xs tabular text-muted-foreground">{str(a.cell) ? d(str(a.cell)) : "size not known"}<Modelled basis={str(a.size_basis)} /></span></div>
              <p className="mt-0.5 text-xs" style={{ color: "var(--m-live)" }}>{str(a.role)} · {str(a.platform)}</p>
              {str(a.use_next) && <p className="mt-1 text-xs text-muted-foreground">{str(a.use_next)}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5">{strs(a.exclusions).length ? strs(a.exclusions).map((e, j) => <Badge key={j} variant="outline"><Scissors /> {e}</Badge>) : <Badge variant="muted">no exclusion needed</Badge>}</div>
            </div>))}</div>) : <Empty>S7 produced no segments for this audit, so there is no audience plan. Connect GA4 and run S7.</Empty>}
        </Section>
      </div>

      <Section icon={Megaphone} title="Creative direction" color="var(--c2)" desc="Grounded in the fatigue index, the results by format and what competitors are running.">
        {creative.length ? (<div className="grid gap-3 md:grid-cols-2">{creative.map((c, i) => (
          <div key={i} className="rounded-xl border p-3.5"><p className="flex items-center gap-2 font-display text-sm font-bold"><Sparkles className="size-4" style={{ color: "var(--c2)" }} />{str(c.theme)}</p>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{fill(c.why)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">{strs(c.formats).map((f) => <Badge key={f}>{f}</Badge>)}<span className="text-[11px] text-muted-foreground">{str(c.evidence)}</span></div></div>))}</div>) : <Empty>No creative direction: no format, fatigue or competitor signal was available.</Empty>}
      </Section>

      <Section icon={CalendarClock} title="Weekly cadence, kill and scale rules" color="var(--c6)" desc="Agreed before launch, so the weekly review applies rules instead of opinions. The app only recommends: a person makes each change.">
        <div className="grid gap-4 lg:grid-cols-3">
          <div><p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">The week</p>
            <ol className="space-y-2">{strs(cad.weekly).map((w, i) => { const [day, ...rest] = w.split(":"); return <li key={i} className="flex gap-2.5 text-sm"><span className="w-[78px] shrink-0 font-semibold" style={{ color: "var(--c6)" }}>{rest.length ? day : ""}</span><span className="text-muted-foreground">{rest.length ? rest.join(":").trim() : w}</span></li>; })}</ol></div>
          <div className="space-y-3">
            <div><p className="mb-2 text-xs font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-300">Kill rules</p><ul className="space-y-2">{strs(cad.kill_rules).map((r, i) => <li key={i} className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-2.5 text-sm">{fill(r)}</li>)}</ul></div>
            <div><p className="mb-2 text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">Scale rules</p><ul className="space-y-2">{strs(cad.scale_rules).map((r, i) => <li key={i} className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-2.5 text-sm">{fill(r)}</li>)}</ul></div>
          </div>
          <div><p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Alert thresholds</p>
            <ul className="space-y-2">{arr(cad.alerts).map((a, i) => <li key={i} className="flex items-start gap-2.5 rounded-lg border p-2.5 text-sm"><BellRing className="mt-0.5 size-4 shrink-0" style={{ color: "var(--c4)" }} /><span><b>{str(a.metric)}</b> — {fill(a.threshold)}</span></li>)}</ul></div>
        </div>
      </Section>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section icon={LineIcon} title="Did awareness spend move demand" color="var(--c7)" desc={str(cz.method) || "Pre/post regression against a control series"} right={<Badge variant={str(cz.status) === "ready" ? (cz.significant ? "success" : "warning") : "muted"}>{str(cz.status) === "ready" ? (cz.significant ? "Significant" : "Not significant") : "Not run"}</Badge>}>
          {str(cz.status) === "ready" ? (<>
            <p className="text-sm">Brand-search clicks were <b className="font-display text-base tabular">{d(str(obj(cz.cells).effect))}</b> {(num(cz.effect) ?? 0) >= 0 ? "above" : "below"} the counterfactual built from non-brand search<Modelled /> — interval of the change {d(str(obj(cz.cells).low))} to {d(str(obj(cz.cells).high))}.</p>
            {czSeries.length > 3 && (<div className="mt-3 h-44 w-full"><ResponsiveContainer width="100%" height="100%"><LineChart data={czSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="week" tickLine={false} axisLine={false} fontSize={10} minTickGap={24} /><YAxis tickLine={false} axisLine={false} fontSize={10} width={44} tickFormatter={(v) => compact(Number(v))} />
              <Tooltip content={({ active, payload, label }) => (!active || !payload?.length ? null : <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur"><p className="font-semibold">Week of {String(label)}</p><p>Actual <b className="tabular">{fmtInt(Number((payload[0].payload as { actual: number }).actual))}</b></p><p>Without the campaign <b className="tabular">{fmtInt(Number((payload[0].payload as { expected: number }).expected))}</b> <span className="text-muted-foreground">modelled</span></p></div>)} />
              {firstPost && <ReferenceLine x={firstPost} stroke="var(--muted-foreground)" strokeDasharray="4 4" />}
              <Line type="monotone" dataKey="expected" stroke="var(--muted-foreground)" strokeDasharray="5 4" strokeWidth={2} dot={false} isAnimationActive={false} /><Line type="monotone" dataKey="actual" stroke="var(--c7)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
            </LineChart></ResponsiveContainer></div>)}
            <p className="mt-2 text-xs text-muted-foreground">{str(cz.note)} A simpler stand-in for a Bayesian structural time series; it cannot rule out other events in the same weeks.</p>
          </>) : <Empty>No causal read was made. {str(cz.note) || "The minimum data was not there."}</Empty>}
        </Section>
        <Section icon={ShieldQuestion} title="Risks, and what the data cannot tell us" color="var(--c8)">
          <ul className="space-y-2 text-sm">{[...strs(nar.risks), ...strs(nar.cannot_tell)].map((r, i) => <li key={i} className="flex items-start gap-2.5"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" /><span className="leading-relaxed">{fill(r)}</span></li>)}</ul>
          {strs(obj(plan.coverage).gaps).length > 0 && (<div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3"><p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">Gaps</p><ul className={cn("mt-1.5 list-disc space-y-1 pl-5 text-sm")}>{strs(obj(plan.coverage).gaps).map((g, i) => <li key={i}>{g}</li>)}</ul></div>)}
        </Section>
      </div>
    </div>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = obj(output);
  const { d, fill } = React.useMemo(() => makeDisp(o.displays, o.cells_used), [o.displays, o.cells_used]);
  if (o.stub) return null;
  return <PlanBody plan={o} d={d} fill={fill} compactView />;
}
