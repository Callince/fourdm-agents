"use client";
import * as React from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend,
} from "recharts";
import { cn, compact, fmt, num } from "@/lib/utils";
import { Guard } from "./states";

/**
 * The one chart library for the whole product (§9: inconsistent chart styling reads as
 * three tools bolted together). Every chart in Campaign Manager is one of these, themed from CSS vars.
 */

export const PALETTE = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)"];

export type Series = { key: string; label?: string; color?: string };
export type ChartSpec = {
  type: "area" | "line" | "bar" | "hbar" | "stacked" | "donut" | "barlist" | "funnel" | "heatmap" | "table";
  title?: string;
  subtitle?: string;
  data: Record<string, unknown>[];
  x?: string;
  series?: Series[];
  unit?: "%" | "count" | "s" | "₹" | "";
  /** heatmap: rows/cols keys + value key */
  rows?: string[];
  cols?: string[];
  value?: string;
  ref?: string;
  height?: number;
};

const valueFmt = (unit?: string) => (v: unknown) => {
  const n = Number(v);
  if (!isFinite(n)) return String(v ?? "");
  if (unit === "%") return `${fmt(n, 1)}%`;
  if (unit === "s") return n >= 90 ? `${fmt(n / 60, 1)}m` : `${fmt(n)}s`;
  if (unit === "₹") return num(n, "money", { short: true });
  return Math.abs(n) >= 10000 ? compact(n) : fmt(n, n % 1 ? 1 : 0);
};

function ChartTooltip({ active, payload, label, unit }: { active?: boolean; payload?: { name?: string; value?: unknown; color?: string }[]; label?: unknown; unit?: string }) {
  if (!active || !payload?.length) return null;
  const f = valueFmt(unit);
  return (
    <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      {label != null && <p className="mb-1 font-semibold">{String(label)}</p>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto pl-3 font-semibold tabular">{f(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

const axis = { tickLine: false, axisLine: false, fontSize: 11 } as const;

/** A chart that fails to draw shows a short message in its own box; it never takes the screen down. */
export function Chart(p: { spec: ChartSpec; className?: string }) {
  return <Guard what="This chart" compact resetKey={p.spec}><ChartInner {...p} /></Guard>;
}

function ChartInner({ spec, className }: { spec: ChartSpec; className?: string }) {
  const h = spec.height ?? 240;
  const series = spec.series?.length ? spec.series : [{ key: "value", label: "Value" }];
  const x = spec.x ?? "label";
  const f = valueFmt(spec.unit);
  if (!spec.data?.length) {
    return <div className={cn("grid place-items-center rounded-xl border border-dashed text-sm text-muted-foreground", className)} style={{ height: h }}>No data in this period</div>;
  }
  if (spec.type === "barlist") return <BarList className={className} items={spec.data.map((d) => ({ label: String(d[x]), value: Number(d[series[0].key]) || 0, sub: d.sub as string | undefined }))} unit={spec.unit} />;
  if (spec.type === "funnel") return <Funnel className={className} steps={spec.data.map((d) => ({ label: String(d[x]), value: Number(d[series[0].key]) || 0 }))} />;
  if (spec.type === "heatmap") return <Heatmap className={className} data={spec.data} rows={spec.rows ?? []} cols={spec.cols ?? []} rowKey={spec.x ?? "row"} colKey="col" valueKey={spec.value ?? "value"} unit={spec.unit} />;
  if (spec.type === "table") return <MiniTable className={className} data={spec.data} unit={spec.unit} />;
  if (spec.type === "donut") return <Donut className={className} data={spec.data.map((d) => ({ label: String(d[x]), value: Number(d[series[0].key]) || 0 }))} unit={spec.unit} height={h} />;

  return (
    <div className={cn("w-full", className)} style={{ height: h }}>
      <ResponsiveContainer width="100%" height="100%">
        {spec.type === "area" ? (
          <AreaChart data={spec.data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <defs>
              {series.map((s, i) => (
                <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color ?? PALETTE[i]} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={s.color ?? PALETTE[i]} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey={x} {...axis} minTickGap={24} />
            <YAxis {...axis} tickFormatter={f} width={48} />
            <Tooltip content={<ChartTooltip unit={spec.unit} />} />
            {series.map((s, i) => (
              <Area key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={s.color ?? PALETTE[i]} strokeWidth={2.2} fill={`url(#g-${s.key})`} />
            ))}
          </AreaChart>
        ) : spec.type === "line" ? (
          <LineChart data={spec.data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey={x} {...axis} minTickGap={24} />
            <YAxis {...axis} tickFormatter={f} width={48} />
            <Tooltip content={<ChartTooltip unit={spec.unit} />} />
            {series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />}
            {series.map((s, i) => (
              <Line key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={s.color ?? PALETTE[i]} strokeWidth={2.2} dot={false} />
            ))}
          </LineChart>
        ) : spec.type === "hbar" ? (
          <BarChart data={spec.data} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 0 }}>
            <CartesianGrid horizontal={false} strokeDasharray="3 3" />
            <XAxis type="number" {...axis} tickFormatter={f} />
            <YAxis type="category" dataKey={x} {...axis} width={120} />
            <Tooltip content={<ChartTooltip unit={spec.unit} />} />
            {series.map((s, i) => (
              <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={s.color ?? PALETTE[i]} radius={[0, 6, 6, 0]} maxBarSize={22} />
            ))}
          </BarChart>
        ) : (
          <BarChart data={spec.data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey={x} {...axis} minTickGap={8} />
            <YAxis {...axis} tickFormatter={f} width={48} />
            <Tooltip content={<ChartTooltip unit={spec.unit} />} />
            {series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />}
            {series.map((s, i) => (
              <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={s.color ?? PALETTE[i]} radius={spec.type === "stacked" ? 0 : [6, 6, 0, 0]} stackId={spec.type === "stacked" ? "a" : undefined} maxBarSize={36} />
            ))}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

export function Sparkline({ data, color = "var(--c1)", height = 36 }: { data: number[]; color?: string; height?: number }) {
  const id = React.useId().replace(/:/g, "");
  if (!data.length) return <div style={{ height }} />;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data.map((v, i) => ({ i, v }))} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`sp-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area type="monotone" dataKey="v" stroke={color} strokeWidth={2} fill={`url(#sp-${id})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** The slices a donut can draw (only positive ones) and its centre total, which counts every row, refunds included,
 *  so it matches the card that shows the same figure. */
export function donutParts<T extends { value: number }>(all: T[]) {
  return { slices: all.filter((d) => d.value > 0), total: all.reduce((s, d) => s + (isFinite(d.value) ? d.value : 0), 0) };
}

export function Donut({ data: all, unit, height = 220, className }: { data: { label: string; value: number }[]; unit?: string; height?: number; className?: string }) {
  const { slices: data, total } = donutParts(all);
  return (
    <div className={cn("@container", className)}>
    <div className="flex flex-col items-center gap-4 @md:flex-row">
      <div style={{ height, width: height, maxWidth: "100%" }} className="relative shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} dataKey="value" nameKey="label" innerRadius="62%" outerRadius="100%" paddingAngle={2} stroke="none" isAnimationActive={false}>
              {data.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
            </Pie>
            <Tooltip content={<ChartTooltip unit={unit} />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="whitespace-nowrap font-display text-xl font-bold tabular">{valueFmt(unit)(total)}</p>
            <p className="text-[11px] text-muted-foreground">total</p>
          </div>
        </div>
      </div>
      <ul className="w-full space-y-1.5 text-sm">
        {data.map((d, i) => (
          <li key={d.label} className="flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />
            <span className="min-w-0 truncate">{d.label}</span>
            <span className="ml-auto tabular font-semibold">{total ? `${((d.value / total) * 100).toFixed(1)}%` : "—"}</span>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}

export function BarList({ items, unit, className, color = "var(--c1)", max }: { items: { label: string; value: number; sub?: string }[]; unit?: string; className?: string; color?: string; max?: number }) {
  const m = max ?? Math.max(1, ...items.map((i) => i.value));
  const f = valueFmt(unit);
  return (
    <ul className={cn("space-y-1.5", className)}>
      {items.map((it) => (
        <li key={it.label} className="relative overflow-hidden rounded-lg">
          <div className="absolute inset-y-0 left-0 rounded-lg opacity-15" style={{ width: `${(it.value / m) * 100}%`, background: color }} />
          <div className="relative flex items-center gap-3 px-2.5 py-1.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{it.label}</span>
              {it.sub && <span className="block truncate text-[11px] text-muted-foreground">{it.sub}</span>}
            </span>
            <span className="shrink-0 tabular font-semibold">{f(it.value)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Funnel({ steps, className, relative }: { steps: { label: string; value: number }[]; className?: string; relative?: "previous" | "total" }) {
  // A true funnel never grows step to step; if it does, these are stage counts, so show share of total.
  const mode = relative ?? (steps.some((s, i) => i > 0 && s.value > steps[i - 1].value) ? "total" : "previous");
  const total = steps.reduce((a, s) => a + s.value, 0);
  const top = Math.max(1, mode === "total" ? Math.max(...steps.map((s) => s.value)) : steps[0]?.value ?? 1);
  return (
    <div className={cn("space-y-2", className)}>
      {steps.map((s, i) => {
        const prev = i ? steps[i - 1].value : s.value;
        const conv = mode === "total" ? (total ? s.value / total : 0) : prev ? s.value / prev : 0;
        return (
          <div key={s.label}>
            <div className="mb-1 flex items-baseline justify-between text-sm">
              <span className="font-medium">{s.label}</span>
              <span className="tabular">
                <span className="font-semibold">{compact(s.value)}</span>
                {mode === "total" ? (
                  <span className="ml-2 text-xs text-muted-foreground">{(conv * 100).toFixed(1)}% of all</span>
                ) : (
                  i > 0 && <span className={cn("ml-2 text-xs", conv < 0.3 ? "text-destructive" : "text-muted-foreground")}>{(conv * 100).toFixed(1)}% of previous</span>
                )}
              </span>
            </div>
            <div className="h-7 overflow-hidden rounded-lg bg-muted">
              <div className="h-full rounded-lg" style={{ width: `${Math.max(2, (s.value / top) * 100)}%`, background: `linear-gradient(90deg, var(--c1), var(--c2))`, opacity: 1 - i * 0.08 }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Heatmap({ data, rows, cols, rowKey, colKey, valueKey, unit, className }: { data: Record<string, unknown>[]; rows: string[]; cols: string[]; rowKey: string; colKey: string; valueKey: string; unit?: string; className?: string }) {
  const map = new Map(data.map((d) => [`${d[rowKey]}|${d[colKey]}`, Number(d[valueKey]) || 0]));
  const max = Math.max(1, ...map.values());
  const f = valueFmt(unit);
  return (
    <div className={cn("overflow-x-auto scrollbar-thin", className)}>
      <table className="w-full border-separate border-spacing-1 text-[11px]">
        <thead>
          <tr>
            <th />
            {cols.map((c) => <th key={c} className="px-1 font-semibold text-muted-foreground">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <td className="whitespace-nowrap pr-2 font-semibold text-muted-foreground">{r}</td>
              {cols.map((c) => {
                const v = map.get(`${r}|${c}`) ?? 0;
                return (
                  <td key={c} title={`${r} · ${c}: ${f(v)}`} className="h-7 min-w-7 rounded-md text-center tabular" style={{ background: `color-mix(in oklab, var(--c1) ${Math.round((v / max) * 85)}%, var(--muted))`, color: v / max > 0.55 ? "white" : undefined }}>
                    {v ? f(v) : ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MiniTable({ data, unit, className }: { data: Record<string, unknown>[]; unit?: string; className?: string }) {
  const cols = Object.keys(data[0] ?? {});
  const f = valueFmt(unit);
  return (
    <div className={cn("overflow-x-auto scrollbar-thin", className)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b">{cols.map((c) => <th key={c} className="px-2 py-1.5 text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{c.replace(/_/g, " ")}</th>)}</tr>
        </thead>
        <tbody>
          {data.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              {cols.map((c) => <td key={c} className="px-2 py-1.5 tabular">{typeof r[c] === "number" ? f(r[c]) : String(r[c] ?? "—")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
