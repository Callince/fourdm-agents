"use client";
import * as React from "react";
import { BrainCircuit, Gauge, ListOrdered, Target, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { cn, compact, fmt, fmtInt, pct } from "@/lib/utils";

type R = Record<string, unknown>;
const arr = (v: unknown): R[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as R[]) : []);
const o = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const mon = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "2-digit", timeZone: "UTC" }) : m);

export function Tile({ icon: Icon, label, value, sub, color }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string }) {
  return (
    <div className="glow-card rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2.5"><span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-[18px]" style={{ color }} /></span><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span></div>
      <p className="mt-2.5 font-display text-2xl font-bold tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
const VERDICT: Record<string, "success" | "warning" | "danger"> = { "on track": "success", "within range": "warning", short: "danger" };

export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const f = o(o(output.models).forecast), m = o(f.metrics), wp = o(o(output.models).win_probability);
  const monthly = arr(output.monthly), kpis = arr(output.kpis), ranked = arr(output.ranked_actions), gap = o(output.gap_to_objective);
  const key = str(output.primary_series) || "clicks";
  const hist = arr(output.history).filter((h) => h.complete === true).slice(-12).map((h) => ({ label: mon(str(h.month)), actual: num(h[key]) }));
  const data = [...hist, ...monthly.map((r) => ({ label: mon(str(r.month)), baseline: num(r.baseline), expected: num(r.expected), low: num(r.low), high: num(r.high) }))];
  const tot = (k: string) => (monthly.length ? monthly.reduce((s, r) => s + (num(r[k]) ?? 0), 0) : null);
  const ready = f.status === "ready";
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={BrainCircuit} color="var(--c1)" label="Forecast model" value={ready ? pct(num(m.mape)) : "Not validated"} sub={ready ? `measured error on ${num(m.blocks) ?? 0} hold-out 30-day blocks · carry-forward ${pct(num(m.naive_mape))}` : str(o(f.needed).note) || "no usable history"} />
        <Tile icon={TrendingUp} color="var(--c5)" label={`Expected ${key.replace(/_/g, " ")}`} value={compact(tot("expected"))} sub={`range ${compact(tot("low"))} – ${compact(tot("high"))} over ${monthly.length} month(s)`} />
        <Tile icon={Gauge} color="var(--c4)" label="Baseline (no campaign)" value={compact(tot("baseline"))} sub={monthly.length && tot("baseline") ? `campaign adds ${compact((tot("expected") ?? 0) - (tot("baseline") ?? 0))} expected` : "—"} />
        <Tile icon={Target} color="var(--c2)" label="Against the objective" value={str(gap.verdict) || "—"} sub={num(gap.gap) != null ? `${str(gap.kpi)}: ${(num(gap.gap) as number) > 0 ? `short by ${fmtInt(num(gap.gap))}` : `ahead by ${fmtInt(-(num(gap.gap) as number))}`}` : "no objective KPI to compare"} />
      </div>
      {!ready && <p className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm">This is a labelled simple projection, not a validated model. {str(o(f.needed).note)}</p>}
      <div className="rounded-2xl border bg-card p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">Organic {key.replace(/_/g, " ")} by month — actual, baseline and campaign case</p><Badge variant="outline">ranges, never one promised number</Badge></div>
        <Chart spec={{ type: "line", data, x: "label", height: 280, series: [{ key: "actual", label: "Actual", color: "var(--c6)" }, { key: "baseline", label: "Baseline", color: "var(--c4)" }, { key: "expected", label: "Campaign — expected", color: "var(--c1)" }, { key: "low", label: "Low", color: "var(--c3)" }, { key: "high", label: "High", color: "var(--c2)" }] }} />
        <p className="mt-2 text-xs text-muted-foreground">{str(f.method) || "No method recorded."} Win-probability model: {str(wp.status) || "not available"}.</p>
      </div>
      {kpis.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-4 py-2.5">KPI</th><th className="px-3 text-right">Baseline</th><th className="px-3 text-right">Expected</th><th className="px-3 text-right">Range</th><th className="px-3 text-right">Target</th><th className="px-3 text-right">Gap</th><th className="px-3">Verdict</th></tr></thead>
            <tbody>{kpis.map((k, i) => (
              <tr key={i} className="border-b last:border-0"><td className="px-4 py-2.5 font-medium">{str(k.kpi)}<span className="block text-[11px] font-normal text-muted-foreground">{k.compare === "period_total" ? "period total" : k.compare === "final_month" ? "final month" : str(k.note)}</span></td>
                <td className="px-3 text-right tabular">{fmtInt(num(k.baseline_total))}</td><td className="px-3 text-right tabular font-semibold">{fmtInt(num(k.expected_total))}</td><td className="px-3 text-right tabular text-muted-foreground">{num(k.low) != null ? `${fmtInt(num(k.low))} – ${fmtInt(num(k.high))}` : "—"}</td>
                <td className="px-3 text-right tabular">{num(k.target) == null ? "—" : (num(k.target) as number) < 1 ? fmt(num(k.target), 3) : fmtInt(num(k.target))}</td><td className={cn("px-3 text-right tabular", (num(k.gap) ?? 0) > 0 && "text-rose-600 dark:text-rose-300")}>{num(k.gap) == null ? "—" : fmtInt(num(k.gap))}</td>
                <td className="px-3">{str(k.verdict) ? <Badge variant={VERDICT[str(k.verdict)] ?? "muted"}>{str(k.verdict)}</Badge> : <span className="text-xs text-muted-foreground">not forecast</span>}</td></tr>))}</tbody>
          </table>
        </div>
      )}
      {ranked.length > 0 && (
        <div className="rounded-2xl border bg-card p-4">
          <p className="mb-3 flex items-center gap-2 font-semibold"><ListOrdered className="size-4 text-primary" /> Actions ranked by impact for the effort <Badge variant="muted">{ranked.length}</Badge></p>
          <ul className="space-y-1.5">{ranked.slice(0, 10).map((r, i) => { const im = o(r.impact); return (
            <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-sm">
              <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-primary/10 text-xs font-bold text-primary tabular">{num(r.rank) ?? i + 1}</span>
              <span className="min-w-0 flex-1 basis-56"><span className="block truncate font-medium">{str(r.title)}</span><span className="text-[11px] text-muted-foreground">{str(r.agent)} {str(r.action_id)} · {str(r.workstream)} · P{num(r.priority) ?? "?"}</span></span>
              <span className="text-xs tabular text-muted-foreground">{num(im.value) != null ? `${fmtInt(num(im.value))} ${str(im.metric)} (${str(im.basis)})` : "impact not quantified"}</span>
              <span className="text-xs tabular">{fmt(num(r.effort_hours), 1)} h</span>
              <Badge variant={num(r.score) == null ? "muted" : (num(r.score) as number) >= 66 ? "success" : "info"}>{num(r.score) == null ? "no score" : `score ${fmt(num(r.score))}`}</Badge>
            </li>); })}</ul>
        </div>
      )}
    </div>
  );
}
