"use client";
import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/* Small shared pieces for the Keywords slice: the keyword board page and the four agent views. */
export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
export const pathOf = (u: string) => u.replace(/^https?:\/\/[^/]+/i, "") || (u ? "/" : "");
export const posFmt = (v: unknown) => { const x = n(v); return x == null ? "—" : x % 1 ? x.toFixed(1) : String(x); };
export const share = (v: unknown, d = 1) => { const x = n(v); return x == null ? "—" : `${(x * 100).toFixed(d)}%`; };

export function Kpi({ icon: Icon, label, value, sub, color = "var(--c1)", active, onClick }: { icon: LucideIcon; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string; active?: boolean; onClick?: () => void }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag onClick={onClick} className={cn("glow-card rounded-2xl border p-4 text-left transition", onClick && "cursor-pointer hover:-translate-y-0.5 hover:shadow-md", active && "ring-2 ring-offset-2 ring-offset-background")} style={{ "--glow": color, "--tw-ring-color": color } as React.CSSProperties}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 65%, var(--c2)))` }}>
          <Icon className="size-[18px]" />
        </span>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      </div>
      <p className="mt-3 font-display text-2xl font-bold tabular leading-none">{value}</p>
      {sub && <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>}
    </Tag>
  );
}

export function Section({ title, description, icon: Icon, color = "var(--m-keywords)", children, right, className }: { title: string; description?: React.ReactNode; icon?: LucideIcon; color?: string; children: React.ReactNode; right?: React.ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader className="flex-row items-start gap-3">
        {Icon && (
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)`, color }}>
            <Icon className="size-4" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription className="mt-1">{description}</CardDescription>}
        </div>
        {right}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

const BASIS: Record<string, { variant: "success" | "info" | "warning" | "muted"; label: string; tip: string }> = {
  observed: { variant: "success", label: "Observed", tip: "Measured on the brand's own data" },
  evidence: { variant: "success", label: "Evidence", tip: "A check fired on stored data" },
  estimated: { variant: "info", label: "Estimate", tip: "Third-party estimate or model output" },
  inferred: { variant: "warning", label: "Inferred", tip: "No check fired — the cause is not established" },
  assumed: { variant: "warning", label: "Assumed", tip: "A stated assumption, not a measurement" },
};
export function Basis({ basis, className }: { basis: unknown; className?: string }) {
  const b = BASIS[s(basis)];
  if (!b) return null;
  return <Badge variant={b.variant} className={className} title={b.tip}>{b.label}</Badge>;
}

export function Note({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "warn" }) {
  return (
    <div className={cn("rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed", tone === "warn" ? "border-amber-500/30 bg-amber-500/8 text-amber-900 dark:text-amber-200" : "border-sky-500/25 bg-sky-500/6 text-foreground/80")}>
      {children}
    </div>
  );
}

export function Gaps({ coverage }: { coverage: unknown }) {
  const c = rec(coverage);
  const sources = strs(c.sources), gaps = strs(c.gaps);
  if (!sources.length && !gaps.length) return null;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="rounded-xl border p-3.5">
        <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">What was read</p>
        {sources.length ? <ul className="mt-2 space-y-1 text-[13px]">{sources.map((x, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-500" />{x}</li>)}</ul> : <p className="mt-2 text-[13px] text-muted-foreground">Nothing could be read.</p>}
      </div>
      <div className="rounded-xl border p-3.5">
        <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">What is missing</p>
        {gaps.length ? <ul className="mt-2 space-y-1 text-[13px]">{gaps.map((x, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />{x}</li>)}</ul> : <p className="mt-2 text-[13px] text-muted-foreground">Nothing was missing.</p>}
      </div>
    </div>
  );
}

/** Client-side pager for long tables. */
export function usePager<T>(rows: T[], size = 25) {
  const [page, setPage] = React.useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(page, pages - 1);
  return { slice: rows.slice(p * size, p * size + size), page: p, pages, setPage, from: rows.length ? p * size + 1 : 0, to: Math.min(rows.length, p * size + size), total: rows.length };
}
export function Pager({ p }: { p: { page: number; pages: number; setPage: (n: number) => void; from: number; to: number; total: number } }) {
  if (p.pages <= 1) return <p className="mt-3 text-xs text-muted-foreground tabular">{p.total} rows</p>;
  const btn = "rounded-lg border px-2.5 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-40 cursor-pointer";
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="tabular">{p.from}–{p.to} of {p.total}</span>
      <span className="flex items-center gap-1.5">
        <button className={btn} disabled={p.page === 0} onClick={() => p.setPage(p.page - 1)}>Previous</button>
        <span className="tabular">{p.page + 1} / {p.pages}</span>
        <button className={btn} disabled={p.page >= p.pages - 1} onClick={() => p.setPage(p.page + 1)}>Next</button>
      </span>
    </div>
  );
}
