"use client";
import * as React from "react";
import { Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tip } from "@/components/ui/tooltip";
import { cn, num } from "@/lib/utils";
import { WaitingCard } from "@/components/measure/perf/ui";
import { useIsClient } from "@/components/shell/app-shell";
import type { Basis, Delta, Period } from "@/lib/measure";
import type { Sig, Two } from "./types";

export const ACCENT = "var(--m-plan)";
export const day = (iso: string | null | undefined, year = true) => {
  if (!iso) return "—";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
};
export const span = (p: Period | null | undefined) => (p ? `${day(p.from)} – ${day(p.to)}` : "—");
export const int = (v: number | null | undefined, short = false) => num(v, "int", { short });
export const rate = (v: number | null | undefined, digits = 1) => (v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`);
export const pos = (v: number | null | undefined) => (v == null || !isFinite(v) ? "not ranking" : Number.isInteger(v) ? String(v) : v.toFixed(1));
export const cash = (v: number | null | undefined, currency: string, short = true) => num(v, "money", { currency, short });
export const pathOf = (u: string) => u.replace(/^https?:\/\/[^/]+/i, "") || "/";

/** A change as a signed percentage, coloured by whether up is good. null → an em dash, never zero. */
export function Change({ d, good = "up", label }: { d: Delta | null | undefined; good?: "up" | "down" | "none"; label?: string }) {
  if (!d || d.change == null) return <span className="text-xs text-muted-foreground">{label ? `${label}: ` : ""}—</span>;
  const c = d.change, flat = Math.abs(c) < 0.0005;
  const positive = good === "none" || flat ? null : (c > 0) === (good === "up");
  return (
    <span className="whitespace-nowrap text-xs">
      <span className={cn("font-semibold tabular", positive == null ? "text-muted-foreground" : positive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
        {c > 0 ? "+" : ""}{(c * 100).toFixed(Math.abs(c) < 0.1 ? 1 : 0)}%
      </span>
      {label && <span className="text-muted-foreground"> {label}</span>}
    </span>
  );
}

export function EstBadge({ basis, note }: { basis?: Basis | "third-party"; note?: string }) {
  if (!basis || basis === "observed") return null;
  const b = <Badge variant={basis === "assumed" ? "warning" : "info"} className="cursor-help">{basis}</Badge>;
  return note ? <Tip content={<span className="block max-w-xs">{note}</span>}>{b}</Tip> : b;
}

/**
 * A hero tile: the figure, against the comparison period and against the pre-campaign baseline. `value: null` is a
 * missing figure: hidden from a client, a waiting card with `missing` (the reason) for staff.
 */
export function Tile({ label, value, two, cmp, base, good = "up", icon: Icon, color, basis, note, range, sub, hasCompare = true, hasBaseline = true, missing }: {
  label: string; value: string | null; missing?: string; two?: Two | null; cmp?: Delta | null; base?: Delta | null; good?: "up" | "down" | "none";
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; basis?: Basis | "third-party"; note?: string; range?: string; sub?: React.ReactNode;
  hasCompare?: boolean; hasBaseline?: boolean;
}) {
  const c = two?.vs_compare ?? cmp, b = two?.vs_baseline ?? base;
  const client = useIsClient();
  if (value == null) return client ? null : <WaitingCard label={label} missing={{ reason: missing ?? "Not measured for this period" }} />;
  return (
    <div className="glow-card flex min-w-0 items-start gap-3 rounded-2xl border bg-card p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><span className="truncate" title={label}>{label}</span><EstBadge basis={basis} note={note} /></p>
        <p className="whitespace-nowrap font-display text-2xl font-bold leading-tight tabular">{value}</p>
        {range && <p className="text-xs text-muted-foreground tabular">{range}</p>}
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
          {hasCompare && c !== undefined && <Change d={c} good={good} label="vs comparison" />}
          {hasBaseline && b !== undefined && <Change d={b} good={good} label="vs pre-campaign" />}
        </div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

/** How sure the change is: the interval, or why there is none. */
export function SigLine({ s, what }: { s: Sig | null | undefined; what: string }) {
  if (!s) return null;
  const pc = (v: number | null) => (v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
  const tone = s.verdict === "up" ? "success" : s.verdict === "down" ? "danger" : "muted";
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Badge variant={tone}>{s.verdict === "up" ? "significant rise" : s.verdict === "down" ? "significant fall" : s.verdict}</Badge>
      <span>{what}:{" "}
        {s.verdict === "too little data" ? (s.note ?? `needs at least 14 days on each side (${s.n_now} and ${s.n_before} stored).`)
          : <>daily mean {pc(s.delta)}, 95% interval {pc(s.low)} to {pc(s.high)} ({s.n_now} days against {s.n_before}).</>}
      </span>
    </p>
  );
}

export function Section({ title, description, right, children, className }: { title: React.ReactNode; description?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><CardTitle>{title}</CardTitle>{description && <CardDescription>{description}</CardDescription>}</div>
        {right}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** A plain sentence for something that was not measured, with what it needs. */
export function NotMeasured({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("flex gap-2 rounded-xl border border-dashed px-3 py-2.5 text-sm text-muted-foreground", className)}><Info className="mt-0.5 size-4 shrink-0" /><span>{children}</span></p>;
}

export function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-muted/30 px-3 py-2.5">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="font-display text-lg font-bold leading-tight tabular">{value}</p>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}
