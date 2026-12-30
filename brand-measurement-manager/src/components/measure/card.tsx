"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Chart, Sparkline } from "@/components/ui/charts";
import { Async, LoadingBlock, NothingYet } from "@/components/ui/states";
import { useIsClient } from "@/components/shell/app-shell";
import { useApi } from "@/lib/api";
import { periodLabel, type MeasureState } from "@/lib/period";
import { delta as change, type Basis, type Delta } from "@/lib/measure";
import { cn, num } from "@/lib/utils";
import { BasisBadge, DeltaChip, Drawer, FoldRows, GapNote, WaitingCard, type Missing } from "./perf/ui";
import { dayLabel } from "./perf/shared";
import type { CardDetail, DetailTable, DetailUnit } from "./detail-types";

type Icon = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
type Good = "up" | "down" | "none";
/** What opens when a card is clicked: the page's period state and the card's key (see DETAIL_KEYS). */
export type Opens = { m: MeasureState; k: string };

const PAGE: Record<string, string> = { "/performance": "Campaigns & spend", "/funnel": "Funnel fill", "/narratives": "Narratives", "/journeys": "Website movement", "/segments": "Segments & nurture", "/brand": "Brand connect", "/seo": "SEO achievements" };
const figure = (v: number | null | undefined, unit: DetailUnit, currency: string) =>
  unit === "secs" ? (v == null ? "—" : v >= 90 ? `${(v / 60).toFixed(1)} min` : `${Math.round(v)} s`) : num(v, unit, { currency, short: true });

/**
 * A card's label. With `opens` it is a button whose click area covers the whole card (the card must be `relative`), so
 * the card is one tab stop with a plain name; anything that must stay hoverable sits above it with `relative z-10`.
 */
export function CardLabel({ label, value, delta, good, opens }: { label: string; value: string; delta?: Delta | null; good?: Good; opens?: Opens }) {
  const [open, setOpen] = React.useState(false);
  const cut = "line-clamp-2 leading-tight";
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-muted-foreground">
      {opens ? (
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" title={label}
          className={cn(cut, "cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--ring)]")}>
          {label}<span className="sr-only">, open details</span>
        </button>
      ) : <span className={cut} title={label}>{label}</span>}
      {opens && <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 opacity-50 transition group-hover:translate-x-0.5 group-hover:opacity-100" />}
      {opens && open && <CardDrawer opens={opens} label={label} value={value} delta={delta} good={good} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** The one card surface: a tinted icon, the label, a large figure, and what is under it. */
export function CardShell({ label, value, icon: Icon, color, delta, good, basis, note, opens, aside, spark, children }: {
  label: string; value: string; icon: Icon; color: string; delta?: Delta | null; good?: Good; basis?: Basis; note?: string; opens?: Opens;
  aside?: React.ReactNode; spark?: (number | null)[]; children?: React.ReactNode;
}) {
  const line = (spark ?? []).filter((v): v is number => v != null && isFinite(v));
  return (
    <div style={{ "--accent": color } as React.CSSProperties}
      className={cn("group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card p-4 shadow-[0_1px_2px_rgba(16,16,40,0.04)] transition", opens && "hover:border-[color-mix(in_oklab,var(--accent)_55%,var(--border))] hover:shadow-md")}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="hidden size-7 shrink-0 place-items-center rounded-lg sm:grid" style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}><Icon className="size-4" style={{ color }} /></span>
        <CardLabel label={label} value={value} delta={delta} good={good} opens={opens} />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-2xl font-bold leading-tight tabular sm:text-[1.75rem]" title={value}>{value}</p>
          <div className="mt-1 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">{children}{basis && basis !== "observed" && <span className="relative z-10"><BasisBadge basis={basis} note={note} /></span>}</div>
        </div>
        {aside}
      </div>
      {line.length > 2 && <div aria-hidden className="-mx-4 -mb-4 mt-auto pt-3"><Sparkline data={line} color={color} height={36} /></div>}
    </div>
  );
}

/**
 * The headline card every page uses. `value: null` is a missing figure: a client never sees the card; staff see the
 * waiting card with the reason (and the fix, when they may edit). `was` is the comparison period's figure as text.
 */
export function KpiTile({ label, value, was, delta, good, sub, range, missing, ...shell }: {
  label: string; value: string | null; was?: string | null; delta?: Delta | null; good?: Good; icon: Icon; color: string;
  sub?: React.ReactNode; basis?: Basis; note?: string; range?: string; missing?: Missing; opens?: Opens; spark?: (number | null)[];
}) {
  const client = useIsClient();
  if (value == null) return client ? null : <WaitingCard label={label} missing={missing ?? { reason: "Not measured for this period" }} />;
  const compared = delta?.change != null && delta.before != null;
  return (
    <CardShell label={label} value={value} delta={delta} good={good} {...shell}>
      {delta && <DeltaChip d={delta} good={good} />}
      {compared && <span className="whitespace-nowrap tabular">{was ? `from ${was}` : "vs comparison"}</span>}
      {range && <span className="whitespace-nowrap tabular">{range}</span>}
      {sub}
    </CardShell>
  );
}

// ───────────── what a card opens ─────────────
function CardDrawer({ opens: { m, k }, label, value, delta, good, onClose }: { opens: Opens; label: string; value: string; delta?: Delta | null; good?: Good; onClose: () => void }) {
  const state = useApi<CardDetail>(m.withP(`/api/measure/detail?k=${k}`));
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} title={label}
      description={<span>{m.period ? periodLabel(m.period) : ""}{m.compare ? ` · against ${periodLabel(m.compare)}` : ""}</span>}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="font-display text-4xl font-bold leading-tight tabular">{value}</p>
        {delta && <DeltaChip d={delta} good={good} className="text-sm" />}
      </div>
      <Async state={state} loading={<LoadingBlock rows={6} />}>{(d) => <DetailBody d={d} m={m} />}</Async>
    </Drawer>
  );
}

function DetailBody({ d, m }: { d: CardDetail; m: MeasureState }) {
  const client = useIsClient(), here = usePathname();
  // A client reads only what was measured: a row with no figure carries a staff reason.
  const tables = client ? d.tables.map((t) => ({ ...t, rows: t.rows.filter((r) => r.now != null || r.text) })).filter((t) => t.rows.length) : d.tables;
  const s = d.series, by = s?.unit === "pct" ? 100 : 1;
  const hasPrev = !!s?.points.some((p) => p.prev != null);
  const scale = (v: number | null | undefined) => (v == null ? null : v * by);
  return (
    <>
      <p className="text-sm leading-relaxed text-muted-foreground">{d.how}</p>
      {s && (
        <section>
          <h3 className="mb-2 font-display text-sm font-semibold">{s.title}</h3>
          <Chart spec={{
            type: hasPrev ? "line" : "area", height: 210, unit: s.unit === "pct" ? "%" : s.unit === "secs" ? "s" : s.unit === "money" && d.currency === "INR" ? "₹" : "",
            data: s.points.map((p) => ({ label: dayLabel(p.date, false), now: scale(p.now), ...(hasPrev ? { prev: scale(p.prev) } : {}) })),
            series: [{ key: "now", label: "This period", color: "var(--c1)" }, ...(hasPrev ? [{ key: "prev", label: "Comparison period", color: "var(--muted-foreground)" }] : [])],
          }} />
        </section>
      )}
      {tables.map((t) => <Breakdown key={t.title} t={t} currency={d.currency} />)}
      {!s && !tables.length && (client ? <NothingYet /> : !d.gaps.length && <p className="text-sm text-muted-foreground">Nothing is stored to break this figure down for these dates.</p>)}
      {!client && <GapNote gaps={d.gaps} />}
      {here !== d.href && <Button asChild variant="outline"><Link href={m.href(d.href)}>Open {PAGE[d.href] ?? "the full page"} <ArrowRight /></Link></Button>}
    </>
  );
}

function Breakdown({ t, currency }: { t: DetailTable; currency: string }) {
  const max = Math.max(0, ...t.rows.map((r) => Math.abs(r.now ?? 0)));
  const list = (rows: DetailTable["rows"]) => (
    <ul className="divide-y rounded-xl border">
      {rows.map((r, i) => (
        <li key={`${r.label}|${r.sub ?? ""}|${i}`} className="px-3 py-2">
          <div className="flex items-center gap-3 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={r.label}>{r.label}</span>
              {r.sub && <span className="block text-xs text-muted-foreground">{r.sub}</span>}
            </span>
            <span className="shrink-0 text-right">
              <span className="block font-semibold tabular">{r.text ?? figure(r.now, t.unit, currency)}</span>
              {r.now != null && r.before != null && <span className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground tabular">from {figure(r.before, t.unit, currency)} <DeltaChip d={change(r.now, r.before)} good={t.good} /></span>}
            </span>
          </div>
          {r.now != null && max > 0 && <span aria-hidden className="mt-1.5 block h-1 rounded-full bg-muted"><span className="block h-full rounded-full bg-[var(--c1)]" style={{ width: `${(Math.abs(r.now) / max) * 100}%` }} /></span>}
        </li>
      ))}
    </ul>
  );
  return (
    <section>
      <h3 className="font-display text-sm font-semibold">{t.title}</h3>
      {t.note && <p className="text-xs text-muted-foreground">{t.note}</p>}
      <div className="mt-2">
        {t.unit === "money" || t.unit === "int" ? <FoldRows rows={t.rows} measure={(r) => r.now}>{(rows) => (rows.length ? list(rows) : null)}</FoldRows> : list(t.rows)}
        {!!t.more && <p className="mt-2 text-xs text-muted-foreground">The {t.rows.length} largest are shown; {t.more} more {t.more === 1 ? "is" : "are"} not listed.</p>}
      </div>
    </section>
  );
}
