"use client";
import * as React from "react";
import * as D from "@radix-ui/react-dialog";
import { ArrowDown, ArrowDownRight, ArrowUp, ArrowUpRight, ChevronDown, Info, Minus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/ui/tooltip";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useCanEdit, useIsClient } from "@/components/shell/app-shell";
import { cn, foldZero, num, ink } from "@/lib/utils";
import type { Basis, Delta } from "@/lib/measure";
import { PLATFORM_COLOR, SIG_BADGE, platformLabel, type MetricUnit, type SigRow } from "./shared";

/** One formatter for every figure on the two pages (the app-wide `num`). null → "—". */
export const show = (v: number | null | undefined, unit: MetricUnit, currency = "INR", short = false): string => num(v, unit, { currency, short });

/** Change against the comparison period, coloured by whether up is good. */
export function DeltaChip({ d, good = "up", className, compactText }: { d: Delta | null | undefined; good?: "up" | "down" | "none"; className?: string; compactText?: boolean }) {
  // A card shows no chip without a comparison; a table or list cell keeps the usual "—" for a missing value.
  if (!d || d.change == null) return compactText ? <span className={cn("text-xs text-muted-foreground", className)}>—</span> : null;
  const c = d.change, flat = Math.abs(c) < 0.0005;
  const positive = good === "none" || flat ? null : (c > 0) === (good === "up");
  const Icon = flat ? Minus : c > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 whitespace-nowrap text-xs font-semibold tabular", positive == null ? "text-muted-foreground" : positive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400", className)}>
      <Icon className="size-3.5" />{c > 0 ? "+" : ""}{(c * 100).toFixed(Math.abs(c) < 0.1 ? 1 : 0)}%
    </span>
  );
}

export function BasisBadge({ basis, note }: { basis?: Basis; note?: string }) {
  if (!basis || basis === "observed") return null;
  const b = <Badge variant={basis === "estimated" ? "warning" : "muted"}>{basis === "estimated" ? "Estimated" : "Assumed"}</Badge>;
  return note ? <Tip content={<span className="block max-w-xs">{note}</span>}><span className="cursor-help">{b}</span></Tip> : b;
}

/** Budget pacing is shown to a client only when it was worked out; otherwise the card is a staff note pointing at the brief. */
export const showPacing = (p: { planned: number | null; pct: number | null }, client: boolean) => !client || (p.planned != null && p.pct != null);

export type Missing = { reason: string; action?: { label: string; href?: string; onClick?: () => void } };

/**
 * The headline card every page uses. `value: null` is a missing figure: a client never sees the card; staff see the
 * waiting card with the reason (and the fix, when they may edit).
 */
export function KpiTile({ label, value, delta, good, icon: Icon, color, sub, basis, note, range, missing }: {
  label: string; value: string | null; delta?: Delta | null; good?: "up" | "down" | "none"; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string;
  sub?: React.ReactNode; basis?: Basis; note?: string; range?: string; missing?: Missing;
}) {
  const client = useIsClient();
  if (value == null) return client ? null : <WaitingCard label={label} missing={missing ?? { reason: "Not measured for this period" }} />;
  return (
    <div className="glow-card flex min-w-0 items-start gap-3 rounded-2xl border bg-card p-4">
      {/* On a phone the icon gives way so two cards fit side by side. */}
      <span className="hidden size-10 shrink-0 place-items-center rounded-xl sm:grid" style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground"><span className="truncate" title={label}>{label}</span><BasisBadge basis={basis} note={note} /></p>
        <p className="whitespace-nowrap font-display text-2xl font-bold leading-tight tabular">{value}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {delta && <DeltaChip d={delta} good={good} />}
          {delta?.change != null && delta.before != null && <span className="truncate">vs comparison</span>}
          {range && <span className="whitespace-nowrap tabular">{range}</span>}
          {sub}
        </div>
      </div>
    </div>
  );
}

/** Staff only: a figure that cannot be shown yet, why, and the button that fixes it (for those who may edit). */
export function WaitingCard({ label, missing, dense }: { label: string; missing: Missing; dense?: boolean }) {
  const canEdit = useCanEdit();
  const a = canEdit ? missing.action : undefined;
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-1.5 border border-dashed bg-muted/30 text-muted-foreground", dense ? "h-full rounded-none border-0 px-4 py-3" : "rounded-2xl p-4")}>
      <p className="line-clamp-2 w-full text-xs font-medium" title={label}>{label}</p>
      <p className="text-xs leading-snug">{missing.reason}</p>
      {a && (a.href
        ? <Button asChild size="sm" variant="outline"><Link href={a.href}>{a.label}</Link></Button>
        : <Button size="sm" variant="outline" onClick={a.onClick}>{a.label}</Button>)}
    </div>
  );
}

/**
 * A ranked list or table whose zero rows fold under "Show N with nothing recorded" (0 may mean the source sent
 * nothing). `children` draws the rows it is given: the non-zero ones, then the folded ones once opened.
 */
export function FoldRows<T>({ rows, measure, children }: { rows: T[]; measure: (r: T) => number | null | undefined; children: (visible: T[]) => React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const { shown, folded } = foldZero(rows, measure);
  return (
    <>
      {children(open ? [...shown, ...folded] : shown)}
      {folded.length > 0 && (
        <button type="button" className="mt-2 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide the rows with nothing recorded" : `Show ${folded.length} with nothing recorded`}
        </button>
      )}
    </>
  );
}

export function PlatformChip({ platform, className }: { platform: string; className?: string }) {
  const c = PLATFORM_COLOR[platform] ?? "var(--c8)";
  return (
    <span className={cn("ink inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold", className)} style={ink(c, { background: `color-mix(in oklab, ${c} 12%, transparent)` })}>
      <span className="size-1.5 rounded-full" style={{ background: c }} />{platformLabel(platform)}
    </span>
  );
}

export function SigBadge({ row, metric }: { row: SigRow | undefined; metric?: string }) {
  if (!row) return <span className="text-xs text-muted-foreground">—</span>;
  const b = SIG_BADGE[row.verdict];
  const unit = metric === "cpa" ? "%" : " pts";
  const n = (x: number) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(Math.abs(x) >= 0.1 ? 0 : 2)}${unit}`;
  const range = row.low != null && row.high != null ? `95% interval of the difference: ${n(row.low)} to ${n(row.high)}.` : "";
  return (
    <Tip content={<span className="block max-w-xs">{row.verdict === "thin" ? `Too little data to compare${row.sample ? ` (${row.sample})` : ""}.` : `Against all other rows. ${range} ${row.sample}`}</span>}>
      <span className="cursor-help"><Badge variant={b.badge}>{b.label}</Badge></span>
    </Tip>
  );
}

/** A sortable column header. */
export function SortTH({ label, k, sort, dir, onSort, align = "right", className }: { label: React.ReactNode; k: string; sort: string; dir: "asc" | "desc"; onSort: (k: string) => void; align?: "left" | "right"; className?: string }) {
  const on = sort === k;
  return (
    <th className={cn("h-9 whitespace-nowrap px-3 align-middle text-[11px] font-bold uppercase tracking-wider text-muted-foreground", align === "right" ? "text-right" : "text-left", className)} aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex cursor-pointer items-center gap-1 hover:text-foreground", on && "text-foreground")}>
        {label}{on && (dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
}
/** Client-side sorting state: numbers largest first, text A→Z, missing values always last. */
export function useSort<T>(rows: T[], initial: string, initialDir: "asc" | "desc" = "desc") {
  const [sort, setSort] = React.useState(initial);
  const [dir, setDir] = React.useState<"asc" | "desc">(initialDir);
  const onSort = React.useCallback((k: string) => { if (k === sort) setDir((d) => (d === "asc" ? "desc" : "asc")); else { setSort(k); setDir("desc"); } }, [sort]);
  const sorted = React.useMemo(() => {
    const get = (r: T) => (r as Record<string, unknown>)[sort];
    return [...rows].sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;
      if (y == null || y === "") return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
      return typeof x === "number" ? (dir === "asc" ? c : -c) : (dir === "desc" ? c : -c);
    });
  }, [rows, sort, dir]);
  return { sorted, sort, dir, onSort, setSort, setDir };
}

/** "How this is measured": the method text and what could not be measured. */
export function Method({ method, gaps, className }: { method: string; gaps: string[]; className?: string }) {
  return (
    <details className={cn("group rounded-2xl border bg-card", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <Info className="size-4 text-muted-foreground" /> How this is measured
        {gaps.length > 0 && <Badge variant="warning">{gaps.length} {gaps.length === 1 ? "gap" : "gaps"}</Badge>}
        <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 border-t p-4 text-sm leading-relaxed text-muted-foreground">
        <p>{method}</p>
        {gaps.length > 0 && (
          <div>
            <p className="mb-1 font-semibold text-foreground">What could not be measured</p>
            <ul className="list-disc space-y-1 pl-5">{gaps.map((g) => <li key={g}>{g}</li>)}</ul>
          </div>
        )}
      </div>
    </details>
  );
}

export function GapNote({ gaps, className }: { gaps: string[]; className?: string }) {
  if (!gaps.length) return null;
  return (
    <div className={cn("rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-muted-foreground", className)}>
      <ul className="space-y-1">{gaps.map((g) => <li key={g} className="flex gap-2"><Info className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" /><span>{g}</span></li>)}</ul>
    </div>
  );
}

/** A wide panel sliding in from the right (the campaign detail). */
export function Drawer({ open, onOpenChange, title, description, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
        <D.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l bg-background shadow-2xl outline-none">
          <div className="flex items-start justify-between gap-3 border-b p-4 sm:p-5">
            <div className="min-w-0">
              <D.Title className="break-words font-display text-lg font-semibold leading-snug">{title}</D.Title>
              {description ? <D.Description asChild><div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">{description}</div></D.Description> : <D.Description className="sr-only">Campaign detail</D.Description>}
            </div>
            <D.Close className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" aria-label="Close"><X className="size-4" /></D.Close>
          </div>
          <div className="flex-1 space-y-5 overflow-y-auto p-4 scrollbar-thin sm:p-5">{children}</div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** A small segmented control. */
export function Segmented<T extends string>({ value, onChange, options, className, label }: { value: T; onChange: (v: T) => void; options: { key: T; label: React.ReactNode }[]; className?: string; label?: string }) {
  return (
    <div role="tablist" aria-label={label} className={cn("inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl bg-muted p-1 scrollbar-thin", className)}>
      {options.map((o) => (
        <button key={o.key} type="button" role="tab" aria-selected={value === o.key} onClick={() => onChange(o.key)}
          className={cn("cursor-pointer whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold text-muted-foreground transition-all hover:text-foreground", value === o.key && "bg-card text-foreground shadow-sm")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
