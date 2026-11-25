"use client";
import * as React from "react";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { cn, fmtInt, pct } from "@/lib/utils";
import type { Candidate, Confusion } from "@/server/leads/types";

/** Visuals the shared chart kit lacks (gauge, confusion matrix, numeric-axis curves) — themed from the same CSS vars. */

const axis = { tickLine: false, axisLine: false, fontSize: 11 } as const;
const p1 = (v: number) => `${Math.round(v * 100)}%`;

// ───────────────────────── accuracy-vs-target gauge ─────────────────────────

export function AccuracyGauge({ accuracy, low, high, target, baseline, met }: { accuracy: number; low: number; high: number; target: number; baseline: number; met: boolean }) {
  const cx = 150, cy = 150, r = 112, w = 20;
  const pt = (v: number, rad = r) => {
    const th = Math.PI * (1 - Math.max(0, Math.min(1, v)));
    return [cx + rad * Math.cos(th), cy - rad * Math.sin(th)] as const;
  };
  const arc = (a: number, b: number, rad = r) => {
    const [x0, y0] = pt(a, rad), [x1, y1] = pt(b, rad);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rad} ${rad} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const tick = (v: number, inner: number, outer: number) => {
    const [x0, y0] = pt(v, inner), [x1, y1] = pt(v, outer);
    return { x1: x0, y1: y0, x2: x1, y2: y1 };
  };
  const color = met ? "var(--success)" : "var(--m-leads)";
  const id = React.useId().replace(/:/g, "");
  return (
    <div className="relative mx-auto w-full max-w-[340px]">
      <svg viewBox="0 0 300 178" className="w-full" role="img" aria-label={`Held-out accuracy ${pct(accuracy, 2)} against a target of ${pct(target, 0)}; majority baseline ${pct(baseline, 1)}`}>
        <defs>
          <linearGradient id={`gg-${id}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--c1)" />
            <stop offset="60%" stopColor="var(--c2)" />
            <stop offset="100%" stopColor={met ? "var(--success)" : "var(--c4)"} />
          </linearGradient>
        </defs>
        <path d={arc(0, 1)} fill="none" stroke="var(--muted)" strokeWidth={w} strokeLinecap="round" />
        {/* the zone that counts as "target met" */}
        <path d={arc(target, 1)} fill="none" stroke="var(--success)" strokeOpacity={0.28} strokeWidth={w} />
        <path d={arc(0, accuracy)} fill="none" stroke={`url(#gg-${id})`} strokeWidth={w} strokeLinecap="round" />
        {/* 95% confidence interval */}
        <path d={arc(low, high, r + w / 2 + 5)} fill="none" stroke={color} strokeWidth={3.5} strokeLinecap="round" />
        <line {...tick(baseline, r - w / 2 - 3, r + w / 2 + 12)} stroke="var(--muted-foreground)" strokeWidth={2} strokeDasharray="3 3" />
        <line {...tick(target, r - w / 2 - 5, r + w / 2 + 14)} stroke="var(--foreground)" strokeWidth={2.5} />
        <text x={38} y={172} textAnchor="middle" className="fill-muted-foreground" fontSize="10">0%</text>
        <text x={262} y={172} textAnchor="middle" className="fill-muted-foreground" fontSize="10">100%</text>
      </svg>
      <div className="pointer-events-none absolute inset-x-0 top-[38%] text-center">
        <p className="font-display text-[40px] font-bold leading-none tracking-tight tabular" style={{ color }}>{pct(accuracy, 1)}</p>
        <p className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">held-out accuracy</p>
      </div>
      <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] font-medium text-muted-foreground tabular">
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-0.5 bg-foreground" /> target {p1(target)}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-0 border-l-2 border-dashed border-muted-foreground" /> majority baseline {pct(baseline, 1)}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-1 w-4 rounded-full" style={{ background: color }} /> 95% CI {pct(low, 1)}–{pct(high, 1)}</span>
      </div>
    </div>
  );
}

/** The same four numbers on a zoomed linear scale, where the gap to the target is easy to read. */
export function TargetBullet({ accuracy, low, high, target, baseline }: { accuracy: number; low: number; high: number; target: number; baseline: number }) {
  const min = Math.max(0, Math.floor((Math.min(baseline, low, accuracy) - 0.05) * 20) / 20);
  const x = (v: number) => `${((Math.max(min, Math.min(1, v)) - min) / (1 - min)) * 100}%`;
  return (
    <div>
      <div className="relative h-9">
        <div className="absolute inset-x-0 top-3 h-3 rounded-full bg-muted" />
        <div className="absolute top-3 h-3 rounded-r-full bg-emerald-500/25" style={{ left: x(target), right: 0 }} />
        <div className="absolute top-3 h-3 rounded-l-full bg-muted-foreground/25" style={{ left: 0, width: x(baseline) }} />
        <div className="absolute top-[15px] h-1.5 rounded-full" style={{ left: x(low), width: `calc(${x(high)} - ${x(low)})`, background: "var(--m-leads)" }} />
        <div className="absolute top-1.5 size-6 -translate-x-1/2 rounded-full border-[3px] border-card shadow-md" style={{ left: x(accuracy), background: "var(--m-leads)" }} />
        <div className="absolute top-0 h-9 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: x(target) }} />
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground tabular">
        <span>{pct(min, 0)}</span>
        <span>100%</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <Key swatch="bg-muted-foreground/40" label={`Majority baseline ${pct(baseline, 1)}`} />
        <Key swatch="" style={{ background: "var(--m-leads)" }} label={`Model ${pct(accuracy, 2)} (95% CI ${pct(low, 1)}–${pct(high, 1)})`} />
        <Key swatch="bg-foreground" label={`Target ${pct(target, 0)}`} />
      </div>
    </div>
  );
}
const Key = ({ swatch, label, style }: { swatch: string; label: string; style?: React.CSSProperties }) => (
  <span className="inline-flex items-center gap-1.5 text-muted-foreground"><span className={cn("size-2.5 rounded-full", swatch)} style={style} />{label}</span>
);

// ───────────────────────── confusion matrix ─────────────────────────

export function ConfusionMatrix({ c }: { c: Confusion }) {
  const total = c.tp + c.fp + c.fn + c.tn;
  const cell = (n: number, rowTotal: number, good: boolean, title: string, sub: string) => {
    const share = total ? n / total : 0;
    const hue = good ? "var(--success)" : "var(--destructive)";
    return (
      <div className="flex min-h-24 flex-col justify-between rounded-xl border p-3" style={{ background: `color-mix(in oklab, ${hue} ${Math.round(8 + share * 60)}%, var(--card))`, borderColor: `color-mix(in oklab, ${hue} 35%, var(--border))` }}>
        <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: hue }}>{title}</p>
        <div>
          <p className="font-display text-2xl font-bold tabular">{fmtInt(n)}</p>
          <p className="text-[11px] text-muted-foreground">{rowTotal ? pct(n / rowTotal, 1) : "—"} {sub}</p>
        </div>
      </div>
    );
  };
  return (
    <div className="grid grid-cols-[auto_1fr_1fr] gap-2 text-xs">
      <div />
      <p className="text-center font-semibold text-muted-foreground">Predicted qualified</p>
      <p className="text-center font-semibold text-muted-foreground">Predicted not qualified</p>
      <p className="flex items-center font-semibold text-muted-foreground [writing-mode:vertical-rl] rotate-180">Actually qualified</p>
      {cell(c.tp, c.tp + c.fn, true, "True positive", "of qualified leads caught")}
      {cell(c.fn, c.tp + c.fn, false, "Missed", "of qualified leads missed")}
      <p className="flex items-center font-semibold text-muted-foreground [writing-mode:vertical-rl] rotate-180">Actually not</p>
      {cell(c.fp, c.fp + c.tn, false, "False alarm", "of unqualified leads passed")}
      {cell(c.tn, c.fp + c.tn, true, "True negative", "of unqualified leads rejected")}
    </div>
  );
}

// ───────────────────────── curves on numeric axes ─────────────────────────

function CurveTip({ active, payload, xLabel, yLabel }: { active?: boolean; payload?: { payload?: Record<string, number> }[]; xLabel: string; yLabel: string }) {
  const d = active && payload?.[0]?.payload;
  if (!d) return null;
  return (
    <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <p><span className="text-muted-foreground">{xLabel}</span> <span className="font-semibold tabular">{pct(d.x, 1)}</span></p>
      <p><span className="text-muted-foreground">{yLabel}</span> <span className="font-semibold tabular">{pct(d.y, 1)}</span></p>
    </div>
  );
}

export function Curve({ points, xLabel, yLabel, color = "var(--c1)", diagonal, flat, height = 230 }: { points: { x: number; y: number }[]; xLabel: string; yLabel: string; color?: string; diagonal?: boolean; flat?: number; height?: number }) {
  const id = React.useId().replace(/:/g, "");
  if (!points.length) return <div className="grid place-items-center rounded-xl border border-dashed text-sm text-muted-foreground" style={{ height }}>Not available — the held-out leads contain one outcome only</div>;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 8, right: 10, left: -6, bottom: 14 }}>
          <defs>
            <linearGradient id={`cv-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.32} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="x" type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tickFormatter={p1} {...axis} label={{ value: xLabel, position: "insideBottom", offset: -8, fontSize: 11 }} />
          <YAxis type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tickFormatter={p1} {...axis} width={44} />
          <Tooltip content={<CurveTip xLabel={xLabel} yLabel={yLabel} />} />
          {diagonal && <ReferenceLine segment={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} stroke="var(--muted-foreground)" strokeDasharray="4 4" />}
          {flat != null && <ReferenceLine y={flat} stroke="var(--muted-foreground)" strokeDasharray="4 4" />}
          <Area type="linear" dataKey="y" stroke={color} strokeWidth={2.4} fill={`url(#cv-${id})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function LearningCurve({ points, target, ceiling }: { points: { n: number; train_accuracy: number; cv_accuracy: number }[]; target: number; ceiling?: number | null }) {
  if (points.length < 2) return <div className="grid h-56 place-items-center rounded-xl border border-dashed text-sm text-muted-foreground">Not enough data for a learning curve</div>;
  const lo = Math.min(...points.map((p) => p.cv_accuracy));
  const min = Math.max(0, Math.floor((lo - 0.04) * 20) / 20);
  return (
    <div className="h-60 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 12, right: 14, left: -6, bottom: 14 }}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="n" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v) => fmtInt(v)} {...axis} label={{ value: "training leads", position: "insideBottom", offset: -8, fontSize: 11 }} />
          <YAxis type="number" domain={[min, 1]} tickFormatter={(v) => `${Math.round(v * 100)}%`} {...axis} width={44} />
          <Tooltip
            content={({ active, payload }) => {
              const d = active && (payload?.[0]?.payload as { n: number; train_accuracy: number; cv_accuracy: number } | undefined);
              if (!d) return null;
              return (
                <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
                  <p className="mb-1 font-semibold">{fmtInt(d.n)} training leads</p>
                  <p><span className="text-muted-foreground">Cross-validated</span> <span className="font-semibold tabular">{pct(d.cv_accuracy, 2)}</span></p>
                  <p><span className="text-muted-foreground">On its own training rows</span> <span className="font-semibold tabular">{pct(d.train_accuracy, 2)}</span></p>
                </div>
              );
            }}
          />
          <ReferenceLine y={target} stroke="var(--foreground)" strokeWidth={1.5} label={{ value: `Target ${Math.round(target * 100)}%`, position: "insideTopLeft", fontSize: 10, fill: "var(--foreground)" }} />
          {ceiling != null && ceiling >= min && <ReferenceLine y={ceiling} stroke="var(--c4)" strokeDasharray="5 4" label={{ value: `Estimated ceiling ${(ceiling * 100).toFixed(1)}%`, position: "insideBottomRight", fontSize: 10, fill: "var(--c4)" }} />}
          <Line type="monotone" dataKey="train_accuracy" name="Training rows" stroke="var(--c3)" strokeWidth={2} strokeDasharray="5 4" dot={{ r: 2.5 }} isAnimationActive={false} />
          <Line type="monotone" dataKey="cv_accuracy" name="Cross-validated" stroke="var(--c1)" strokeWidth={2.6} dot={{ r: 3.5 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ───────────────────────── candidate comparison (dot plot, ±1 sd) ─────────────────────────

export function CandidateDots({ candidates, target }: { candidates: Candidate[]; target: number }) {
  const sorted = [...candidates].sort((a, b) => b.cv_accuracy - a.cv_accuracy);
  const lo = Math.min(...sorted.map((c) => c.cv_accuracy - c.cv_accuracy_std));
  const min = Math.max(0, Math.floor((lo - 0.02) * 50) / 50);
  const max = Math.min(1, Math.max(target, ...sorted.map((c) => c.cv_accuracy + c.cv_accuracy_std)) + 0.01);
  const x = (v: number) => `${((Math.max(min, Math.min(max, v)) - min) / (max - min)) * 100}%`;
  return (
    <div>
      <ul className="space-y-2.5">
        {sorted.map((c, i) => (
          <li key={c.label} className="grid grid-cols-[minmax(0,13rem)_1fr_3.5rem] items-center gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-1.5" title={c.label}>
              <span className={cn("truncate", c.selected ? "font-bold" : "font-medium text-muted-foreground")}>{c.label}</span>
              {c.selected && <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold text-white" style={{ background: "var(--m-leads)" }}>chosen</span>}
            </span>
            <span className="relative h-6">
              <span className="absolute inset-x-0 top-1/2 h-px bg-border" />
              <span className="absolute top-0 h-6 w-px bg-foreground/70" style={{ left: x(target) }} />
              <span className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full opacity-45" style={{ left: x(c.cv_accuracy - c.cv_accuracy_std), width: `calc(${x(c.cv_accuracy + c.cv_accuracy_std)} - ${x(c.cv_accuracy - c.cv_accuracy_std)})`, background: `var(--c${(i % 8) + 1})` }} />
              <span className={cn("absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card shadow", c.selected ? "size-4" : "size-3")} style={{ left: x(c.cv_accuracy), background: `var(--c${(i % 8) + 1})` }} />
            </span>
            <span className="text-right font-semibold tabular">{pct(c.cv_accuracy, 1)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 grid grid-cols-[minmax(0,13rem)_1fr_3.5rem] gap-3 text-[11px] text-muted-foreground tabular">
        <span />
        <span className="flex justify-between"><span>{pct(min, 0)}</span><span>target {pct(target, 0)} │ {pct(max, 0)}</span></span>
        <span />
      </div>
    </div>
  );
}

// ───────────────────────── small pieces ─────────────────────────

export function ProbBar({ p, threshold }: { p: number; threshold?: number }) {
  const color = p >= 0.7 ? "var(--success)" : p >= (threshold ?? 0.5) ? "var(--c4)" : "var(--muted-foreground)";
  return (
    <span className="flex items-center gap-2">
      <span className="relative h-2 w-20 shrink-0 overflow-visible rounded-full bg-muted sm:w-28">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${p * 100}%`, background: color }} />
        {threshold != null && <span className="absolute -top-0.5 h-3 w-px bg-foreground/60" style={{ left: `${threshold * 100}%` }} />}
      </span>
      <span className="w-11 text-right font-semibold tabular">{(p * 100).toFixed(0)}%</span>
    </span>
  );
}

export function Kpi({ icon: Icon, label, value, sub, accent = "var(--m-leads)", className }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; accent?: string; className?: string }) {
  return (
    <div className={cn("rounded-2xl border bg-card p-4", className)}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${accent} 15%, transparent)` }}>
          <Icon className="size-4.5" style={{ color: accent }} />
        </span>
        <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      </div>
      <p className="mt-3 font-display text-2xl font-bold tracking-tight tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
