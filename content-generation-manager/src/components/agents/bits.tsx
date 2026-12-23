"use client";
import * as React from "react";
import { CircleSlash, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn, fmt, fmtInt } from "@/lib/utils";

/* Guards: an agent's output is whatever the run managed to produce, so every read goes through one of these. */
export type Rec = Record<string, unknown>;
export type AgentViewProps = { agent: string; output: Rec; campaignId?: string | null };
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
export const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
/** A list of strings; objects contribute their most name-like field. */
export const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (isRec(x) ? str(x.term ?? x.text ?? x.keyword ?? x.label ?? x.opener ?? x.name) : str(x))).map((x) => x.trim()).filter(Boolean) : [];
export const int = (v: unknown) => fmtInt(num(v));
export const dec = (v: unknown, digits = 1) => fmt(num(v), digits);
export const share = (v: unknown, digits = 0) => (num(v) == null ? "—" : `${(num(v)! * 100).toFixed(digits)}%`);
export const host = (u: unknown) => str(u).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
export const withCampaign = (url: string, campaignId?: string | null) => (campaignId ? `${url}?c=${campaignId}` : url);

export function Kpi({ icon: Icon, label, value, sub, color = "var(--c1)" }: { icon: LucideIcon; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="glow-card min-w-0 rounded-2xl border p-4" style={{ "--glow": color } as React.CSSProperties}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 65%, var(--c2)))` }}>
          <Icon className="size-[18px]" />
        </span>
        <p className="min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      </div>
      <p className="mt-3 truncate font-display text-2xl font-bold tabular leading-none">{value}</p>
      {sub && <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function Section({ title, description, icon: Icon, color = "var(--m-builder)", children, right, className }: { title: string; description?: React.ReactNode; icon?: LucideIcon; color?: string; children: React.ReactNode; right?: React.ReactNode; className?: string }) {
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
      <CardContent className="min-w-0">{children}</CardContent>
    </Card>
  );
}

export function PointList({ items, color = "var(--c1)", empty = "Not available." }: { items: string[]; color?: string; empty?: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ol className="space-y-2.5">
      {items.map((t, i) => (
        <li key={i} className="flex gap-3 text-sm leading-relaxed">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-bold text-white tabular" style={{ background: color }}>{i + 1}</span>
          <span className="min-w-0 break-words">{t}</span>
        </li>
      ))}
    </ol>
  );
}

/** Label and value pairs; rows with no value are left out. */
export function Facts({ rows }: { rows: [string, unknown][] }) {
  const shown = rows.filter(([, v]) => (typeof v === "string" ? v.trim() : v != null && v !== false));
  if (!shown.length) return <p className="text-sm text-muted-foreground">Not available.</p>;
  return (
    <dl className="space-y-2.5 text-sm">
      {shown.map(([k, v]) => (
        <div key={k} className="grid gap-1 sm:grid-cols-[9.5rem_1fr]">
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words leading-relaxed">{React.isValidElement(v) ? v : str(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Words as chips, capped, with "show all". */
export function Chips({ items, cap = 24, variant = "muted", empty = "None." }: { items: string[]; cap?: number; variant?: "muted" | "info" | "success" | "warning" | "danger" | "default" | "outline"; empty?: string }) {
  const [all, setAll] = React.useState(false);
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const shown = all ? items : items.slice(0, cap);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {shown.map((t, i) => <Badge key={`${t}-${i}`} variant={variant} className="max-w-full whitespace-normal break-words text-left">{t}</Badge>)}
      {items.length > cap && <Button variant="ghost" size="sm" className="h-6 px-2" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${items.length}`}</Button>}
    </div>
  );
}

/** A plain table from cells. `right` lists the column indexes that hold numbers. */
export function Grid({ head, rows, right = [], wide = [], empty = "Nothing to show.", cap }: { head: string[]; rows: React.ReactNode[][]; right?: number[]; wide?: number[]; empty?: string; cap?: number }) {
  const [all, setAll] = React.useState(false);
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const shown = cap && !all ? rows.slice(0, cap) : rows;
  return (
    <div className="min-w-0">
      <Table>
        <THead><TR>{head.map((h, i) => <TH key={i} className={cn(right.includes(i) && "text-right")}>{h}</TH>)}</TR></THead>
        <TBody>
          {shown.map((r, i) => (
            <TR key={i}>{r.map((c, j) => <TD key={j} className={cn("align-top", right.includes(j) && "text-right tabular whitespace-nowrap", wide.includes(j) && "min-w-[14rem]")}>{c == null || c === "" ? "—" : c}</TD>)}</TR>
          ))}
        </TBody>
      </Table>
      {cap != null && rows.length > cap && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${rows.length} rows`}</Button>}
    </div>
  );
}

/** What the agent could not do, in its own words. */
export function Gaps({ gaps }: { gaps: unknown }) {
  const g = strs(gaps);
  if (!g.length) return null;
  return (
    <div className="rounded-2xl border border-dashed bg-muted/40 p-4">
      <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><CircleSlash className="size-3.5" /> Not available</p>
      <ul className="space-y-1.5 text-sm text-muted-foreground">{g.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
    </div>
  );
}

export function StatusBadge({ status }: { status: unknown }) {
  const s = str(status).toLowerCase();
  return <Badge variant={s === "confirmed" ? "success" : s === "inferred" ? "warning" : "muted"}>{s || "not stated"}</Badge>;
}

export function SourceLink({ source }: { source: unknown }) {
  const s = str(source);
  if (!s) return <span className="text-muted-foreground">—</span>;
  if (!/^https?:\/\//.test(s)) return <span className="text-xs text-muted-foreground">{s}</span>;
  return <a href={s} target="_blank" rel="noreferrer noopener" className="break-all text-xs font-medium text-primary underline-offset-2 hover:underline">{host(s).slice(0, 48)}</a>;
}

export function Ext({ href, children }: { href: unknown; children: React.ReactNode }) {
  const u = str(href);
  if (!/^https?:\/\//.test(u)) return <>{children}</>;
  return <a href={u} target="_blank" rel="noreferrer noopener" className="font-medium text-primary underline-offset-2 hover:underline">{children}</a>;
}
