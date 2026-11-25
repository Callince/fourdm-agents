"use client";
/**
 * First-party audience funnel — the agent's visual summary, and the shared visuals the /funnel dashboard is built from.
 * Every number rendered here was computed by python/pcm/funnel (pandas) and travels with its basis
 * (observed / estimated / assumed); a missing ratio is shown as "—", never 0.
 */
import * as React from "react";
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, CircleHelp, Clock, Filter, Flame, Info, Layers, MousePointerClick, Search, Sparkles,
  Target, TrendingDown, TrendingUp, Users, XCircle, Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chart, Sparkline } from "@/components/ui/charts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { EmptyState } from "@/components/ui/states";
import { cn, compact, fmt, fmtInt, pct, signedPct } from "@/lib/utils";
import type { Activation, Analysis, Basis, Bucket, HistoryPoint, Insight, Kpi, LandingRow, Narrative, SegRow, Stage, TrendRow } from "@/server/firstparty/types";

const ACCENT = "var(--m-funnel)";
const tint = (c: string, p: number) => `color-mix(in oklab, ${c} ${p}%, transparent)`;
const STAGE_COLOR: Record<string, string> = { Awareness: "var(--c6)", Consideration: "var(--c1)", Intent: "var(--c4)", Conversion: "var(--c5)", Retention: "var(--c3)" };
const FAMILY: Record<string, { color: string; label: string }> = {
  google: { color: "var(--c5)", label: "Google" }, meta: { color: "var(--c6)", label: "Meta" }, geo: { color: "var(--c3)", label: "Geo" }, linkedin: { color: "var(--c1)", label: "LinkedIn" },
};
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const isNum = (v: unknown): v is number => typeof v === "number" && isFinite(v);
const rangeText = (lo: number, hi: number) => `${lo < 10 ? fmt(lo, 1) : fmtInt(lo)}–${hi < 10 ? fmt(hi, 1) : fmtInt(hi)}`;

export function BasisTag({ basis, className }: { basis?: Basis | string | null; className?: string }) {
  if (!basis) return null;
  const m = { observed: ["success", "Observed", "Summed from stored GA4 / Search Console rows."], estimated: ["warning", "Estimated", "Derived from aggregates with a stated approximation, or a projection."], assumed: ["info", "Assumed", "A planning range the data cannot supply."] } as const;
  const [variant, label, tip] = m[basis as Basis] ?? ["muted", String(basis), ""];
  return <Tip content={tip}><Badge variant={variant} className={cn("cursor-help", className)}>{label}</Badge></Tip>;
}

export function SectionTitle({ icon: Icon, title, sub, color = ACCENT, right }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; sub?: React.ReactNode; color?: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: tint(color, 14) }}><Icon className="size-[18px]" style={{ color }} /></span>
        <div>
          <CardTitle>{title}</CardTitle>
          {sub && <CardDescription className="mt-0.5">{sub}</CardDescription>}
        </div>
      </div>
      {right}
    </div>
  );
}

// ───────────────────────── the funnel ─────────────────────────
const BAND = ["var(--c6)", "var(--c3)", "var(--c1)", "var(--c2)", "var(--c7)", "var(--c4)", "var(--c5)", "var(--c8)"];

/** Tapered, gradient funnel. Band width is log-scaled (stated under the chart) so the smallest stage stays readable; labels are exact. */
export function FunnelVisual({ funnel, leakTo, className }: { funnel: Stage[]; leakTo?: string | null; className?: string }) {
  const stages = arr<Stage>(funnel).filter((s) => s && isNum(s.value));
  if (!stages.length) return <EmptyState icon={Filter} title="No funnel yet" body="The funnel is drawn from stored GA4 and Search Console rows — none are stored for this brand." />;
  const logs = stages.map((s) => Math.log10(Math.max(s.value, 0) + 1));
  const hi = Math.max(...logs), lo = Math.min(...logs.filter((_, i) => stages[i].value > 0), hi);
  const width = (i: number) => (hi === lo ? 100 : 20 + 80 * Math.max(0, (logs[i] - lo) / (hi - lo)));
  return (
    <div className={cn("space-y-1.5", className)}>
      {stages.map((s, i) => {
        const w = width(i);
        const next = stages[i + 1];
        const wb = next && next.comparable ? Math.min(w, width(i + 1)) : Math.max(14, w * 0.9);
        const leak = leakTo === s.key;
        const color = BAND[i % BAND.length], color2 = BAND[(i + 1) % BAND.length];
        const rate = s.rate != null ? (
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className={cn("font-display text-lg font-bold tabular sm:text-xl", leak && "text-destructive")}>{s.rate > 1 ? fmt(s.rate, 2) + "×" : pct(s.rate, s.rate < 0.1 ? 2 : 1)}</span>
            <span className="text-xs text-muted-foreground">{s.rate_label}</span>
          </span>
        ) : !s.comparable ? (
          <Tip content={s.note ?? "Different source — not a conversion step."}><Badge variant="outline" className="cursor-help"><Info /> different source</Badge></Tip>
        ) : i === 0 ? <span className="text-xs font-medium text-muted-foreground">top of the funnel</span> : <span className="text-xs text-muted-foreground">—</span>;
        return (
          <React.Fragment key={s.key}>
            {!s.comparable && i > 0 && (
              <div className="flex items-center gap-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <span className="h-px flex-1 border-t border-dashed" />Search Console above · GA4 below<span className="h-px flex-1 border-t border-dashed" />
              </div>
            )}
            <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 sm:grid-cols-[9.5rem_minmax(0,1fr)_12.5rem] animate-fade-up" style={{ animationDelay: `${i * 60}ms` }}>
              <div className="flex items-center justify-between gap-2 sm:block sm:text-right">
                <div>
                  <p className="text-sm font-semibold leading-tight">{s.stage}</p>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{s.source === "gsc" ? "Search Console" : "GA4"}</p>
                </div>
                <div className="text-right sm:hidden">{rate}</div>
              </div>
              <Tip content={<span>{s.stage}: {fmtInt(s.value)}{s.drop != null ? ` · ${fmtInt(s.drop)} lost at this step` : ""}{s.note ? ` — ${s.note}` : ""}</span>}>
                <div className="relative h-14 sm:h-[4.25rem]">
                  <div className="absolute inset-0 transition-[clip-path] duration-700"
                    style={{ clipPath: `polygon(${50 - w / 2}% 0, ${50 + w / 2}% 0, ${50 + wb / 2}% 100%, ${50 - wb / 2}% 100%)`, background: `linear-gradient(180deg, ${color}, color-mix(in oklab, ${color} 45%, ${color2}))`, filter: leak ? "saturate(1.15)" : undefined }} />
                  <div className="pointer-events-none absolute inset-0 grid place-items-center">
                    <span className="rounded-full px-2 font-display text-base font-bold tabular text-white sm:text-lg" style={{ textShadow: "0 1px 6px rgba(0,0,0,.45)", background: w < 34 ? "color-mix(in oklab, var(--foreground) 55%, transparent)" : undefined }}>{fmtInt(s.value)}</span>
                  </div>
                </div>
              </Tip>
              <div className="hidden sm:block">
                {rate}
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {s.drop != null && s.drop > 0 && <span className="tabular">−{fmtInt(s.drop)} {s.source === "gsc" ? "not clicked" : "lost"}</span>}
                  {s.rate_low != null && s.rate_high != null && s.rate != null && s.rate <= 1 && <Tip content="95% interval for this rate (Wilson)"><span className="cursor-help tabular">· {pct(s.rate_low, 1)}–{pct(s.rate_high, 1)}</span></Tip>}
                  {leak && <Badge variant="danger"><Flame /> biggest leak</Badge>}
                </div>
              </div>
              {leak && <div className="sm:hidden"><Badge variant="danger"><Flame /> biggest leak{s.drop != null ? ` · −${fmtInt(s.drop)}` : ""}</Badge></div>}
            </div>
          </React.Fragment>
        );
      })}
      <p className="pt-2 text-[11px] text-muted-foreground">Band width uses a log scale so the smallest stages stay visible — the figures on each band are exact counts from the stored rows.</p>
    </div>
  );
}

// ───────────────────────── KPI tiles ─────────────────────────
const KPI_META: Record<string, { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string }> = {
  sessions: { icon: Users, color: "var(--c1)" }, engagement_rate: { icon: Activity, color: "var(--c2)" }, leads: { icon: Target, color: "var(--c5)" },
  lead_rate: { icon: Zap, color: "var(--c4)" }, search_clicks: { icon: MousePointerClick, color: "var(--c6)" }, ctr: { icon: Search, color: "var(--c3)" },
};

export function KpiTiles({ kpis, trendDays, className }: { kpis: Kpi[]; trendDays?: number; className?: string }) {
  const list = arr<Kpi>(kpis);
  if (!list.length) return null;
  return (
    <div className={cn("grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6", className)}>
      {list.map((k, i) => {
        const m = KPI_META[k.key] ?? { icon: Activity, color: "var(--c1)" };
        const up = (k.change ?? 0) > 0;
        return (
          <div key={k.key} className="glow-card overflow-hidden rounded-2xl border animate-fade-up" style={{ ["--glow" as string]: m.color, animationDelay: `${i * 50}ms` }}>
            <div className="flex items-start justify-between gap-2 p-4 pb-1">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-muted-foreground">{k.label}</p>
                <p className="mt-1 font-display text-2xl font-bold tabular">{k.value == null ? "—" : k.unit === "rate" ? pct(k.value, k.value < 0.1 ? 2 : 1) : k.value >= 100000 ? compact(k.value) : fmtInt(k.value)}</p>
              </div>
              <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: tint(m.color, 16) }}><m.icon className="size-[18px]" style={{ color: m.color }} /></span>
            </div>
            <div className="px-4">
              {k.change == null ? (
                <Tip content="No like-for-like previous period in the stored data."><span className="cursor-help text-xs text-muted-foreground">no comparison yet</span></Tip>
              ) : (
                <Tip content={`Last ${trendDays ?? ""} complete days vs the ${trendDays ?? ""} before. ${k.small_sample ? "Small sample — do not act on it." : k.significant ? "Statistically clear change." : "Within normal variation."}`}>
                  <span className={cn("inline-flex cursor-help items-center gap-1 text-xs font-semibold", !k.significant ? "text-muted-foreground" : up ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
                    {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}{signedPct(k.change)}
                    <span className="font-normal text-muted-foreground">{k.small_sample ? "small sample" : k.significant ? "clear" : "noise"}</span>
                  </span>
                </Tip>
              )}
            </div>
            <Sparkline data={arr<number | null>(k.spark).map((v) => (isNum(v) ? v : 0))} color={m.color} height={40} />
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────── audience buckets: area ∝ real size ─────────────────────────
type Rect = { x: number; y: number; w: number; h: number; i: number };
/** Squarified treemap (Bruls et al.) — rectangles whose AREA is exactly proportional to value. */
export function squarify(values: number[], W: number, H: number): Rect[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (!total || W <= 0 || H <= 0) return [];
  const items = values.map((v, i) => ({ a: (Math.max(0, v) / total) * W * H, i })).filter((d) => d.a > 0).sort((p, q) => q.a - p.a);
  const out: Rect[] = [];
  let x = 0, y = 0, w = W, h = H;
  let row: typeof items = [];
  const worst = (r: typeof items, side: number) => {
    const s = r.reduce((t, d) => t + d.a, 0), mx = Math.max(...r.map((d) => d.a)), mn = Math.min(...r.map((d) => d.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const flush = () => {
    const s = row.reduce((t, d) => t + d.a, 0);
    if (w >= h) {
      const cw = s / h; let yy = y;
      for (const d of row) { out.push({ x, y: yy, w: cw, h: d.a / cw, i: d.i }); yy += d.a / cw; }
      x += cw; w -= cw;
    } else {
      const rh = s / w; let xx = x;
      for (const d of row) { out.push({ x: xx, y, w: d.a / rh, h: rh, i: d.i }); xx += d.a / rh; }
      y += rh; h -= rh;
    }
    row = [];
  };
  for (const d of items) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, d], side) <= worst(row, side)) row.push(d);
    else { flush(); row.push(d); }
  }
  if (row.length) flush();
  return out;
}

function useWidth<T extends HTMLElement>() {
  const ref = React.useRef<T>(null);
  const [w, setW] = React.useState(0);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const isSearchBucket = (b: Bucket) => b.unit === "impressions" || b.unit === "clicks";

export function BucketDetail({ b }: { b: Bucket }) {
  const color = STAGE_COLOR[b.stage] ?? "var(--c1)";
  return (
    <div className="rounded-2xl border p-4" style={{ background: `linear-gradient(180deg, ${tint(color, 9)}, transparent 55%)`, borderColor: tint(color, 35) }}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge style={{ background: tint(color, 18), color }}>{b.stage}</Badge>
        <BasisTag basis={b.basis} />
        <span className="text-[11px] text-muted-foreground">last {b.window_days} days</span>
      </div>
      <p className="mt-2 font-display text-base font-semibold leading-snug">{b.name}</p>
      <p className="mt-1 flex items-baseline gap-2"><span className="font-display text-3xl font-bold tabular" style={{ color }}>{fmtInt(b.size)}</span><span className="text-sm text-muted-foreground">{b.unit}</span></p>
      {isNum(b.users_upper) && <p className="text-xs text-muted-foreground">≤ {fmtInt(b.users_upper)} users (upper bound on unique people)</p>}
      <p className="mt-3 text-sm">{b.definition}</p>
      {b.caveat && <p className="mt-2 flex gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" />{b.caveat}</p>}
      {arr<Bucket["platform_details"][number]>(b.platform_details).length > 0 && (
        <div className="mt-3 space-y-2 border-t pt-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Where it can be targeted</p>
          {b.platform_details.map((p) => (
            <div key={p.platform + p.method} className="text-sm">
              <p className="flex flex-wrap items-center gap-1.5 font-semibold"><PlatformPill family={p.family} label={p.platform} /><Ready ready={p.ready} note={p.ready_note} /></p>
              <p className="mt-0.5 text-xs text-muted-foreground">{p.method}. <span className="font-medium text-foreground/80">Needs:</span> {p.requires}</p>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 border-t pt-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Expected if activated</p>
        <p className="mt-0.5 text-sm font-medium">{b.expected}</p>
        {b.expected_detail?.arithmetic && <p className="mt-1 text-xs text-muted-foreground">{b.expected_detail.arithmetic}</p>}
      </div>
    </div>
  );
}

export function BucketMap({ buckets, note, className }: { buckets: Bucket[]; note?: string | null; className?: string }) {
  const all = arr<Bucket>(buckets).filter((b) => b && isNum(b.size) && b.size > 0);
  const site = all.filter((b) => !isSearchBucket(b));
  const search = all.filter(isSearchBucket);
  const [ref, w] = useWidth<HTMLDivElement>();
  const [sel, setSel] = React.useState<string | null>(null);
  const h = w && w < 520 ? 360 : 400;
  const rects = squarify(site.map((b) => b.size), w, h);
  const active = all.find((b) => b.key === sel) ?? site[0] ?? search[0];
  if (!all.length) return <EmptyState icon={Layers} title="No audience buckets" body="Buckets are sized from GA4 sessions — no GA4 rows are stored for this brand." />;
  return (
    <div className={cn("grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_23rem]", className)}>
      <div className="min-w-0">
        <div ref={ref} className="relative w-full overflow-hidden rounded-2xl bg-muted" style={{ height: h }} role="list" aria-label="Audience buckets, area proportional to size">
          {rects.map((r) => {
            const b = site[r.i];
            const color = STAGE_COLOR[b.stage] ?? "var(--c1)";
            const on = active?.key === b.key;
            const roomy = r.w > 96 && r.h > 54, tiny = r.w < 44 || r.h < 22;
            return (
              <Tip key={b.key} content={<span><b>{b.name}</b> — {fmtInt(b.size)} {b.unit} ({b.basis}). {b.definition}</span>}>
                <button type="button" role="listitem" onClick={() => setSel(b.key)} onMouseEnter={() => setSel(b.key)} onFocus={() => setSel(b.key)}
                  className={cn("absolute overflow-hidden rounded-[10px] p-2 text-left text-white outline-none transition-[filter,box-shadow] duration-150 cursor-pointer", on ? "z-10 ring-2 ring-foreground/80" : "hover:brightness-110")}
                  style={{ left: r.x + 1.5, top: r.y + 1.5, width: Math.max(0, r.w - 3), height: Math.max(0, r.h - 3), background: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 62%, #0b0b1e))` }}>
                  {!tiny && (
                    <>
                      <span className={cn("block truncate font-semibold leading-tight", roomy ? "text-[13px]" : "text-[11px]")}>{b.name.replace(/ · .*/, "")}</span>
                      <span className={cn("block font-display font-bold tabular leading-tight", roomy ? "text-xl" : "text-xs")}>{compact(b.size)}</span>
                      {roomy && <span className="block truncate text-[11px] opacity-85">{b.unit} · {b.window_days}d · {b.basis}</span>}
                    </>
                  )}
                </button>
              </Tip>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {Object.entries(STAGE_COLOR).filter(([s]) => site.some((b) => b.stage === s)).map(([s, c]) => <span key={s} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: c }} />{s}</span>)}
          <span className="basis-full sm:basis-auto">Area is proportional to size. {note ?? "Buckets overlap — sizes do not add up."}</span>
        </div>
        {search.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Search demand — reached with keywords, not lists (different unit, so not in the map)</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {search.map((b) => (
                <button key={b.key} type="button" onClick={() => setSel(b.key)} className={cn("flex items-center gap-3 rounded-xl border p-3 text-left transition-colors hover:bg-muted cursor-pointer", active?.key === b.key && "ring-2 ring-foreground/70")}>
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: tint("var(--c6)", 16) }}><Search className="size-[18px]" style={{ color: "var(--c6)" }} /></span>
                  <span className="min-w-0"><span className="block truncate text-sm font-semibold">{b.name}</span><span className="block text-xs text-muted-foreground"><span className="font-semibold tabular text-foreground">{fmtInt(b.size)}</span> {b.unit}</span></span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {active && <BucketDetail b={active} />}
    </div>
  );
}

// ───────────────────────── activation plan ─────────────────────────
export function PlatformPill({ family, label }: { family?: string; label: string }) {
  const f = FAMILY[family ?? ""] ?? { color: "var(--c1)", label };
  return <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ background: tint(f.color, 16), color: f.color }}><span className="size-1.5 rounded-full" style={{ background: f.color }} />{label}</span>;
}
function Ready({ ready, note }: { ready: boolean | null | undefined; note?: string }) {
  const el = ready === true ? <Badge variant="success"><CheckCircle2 /> ready</Badge> : ready === false ? <Badge variant="danger"><XCircle /> blocked</Badge> : <Badge variant="muted"><CircleHelp /> not checked</Badge>;
  return note ? <Tip content={note}><span className="cursor-help">{el}</span></Tip> : el;
}

export function ActivationPlan({ activation, currency = "INR", limit, className }: { activation: Activation[]; currency?: string | null; limit?: number; className?: string }) {
  const list = arr<Activation>(activation).filter((a) => a && a.bucket);
  if (!list.length) return <EmptyState icon={Target} title="No activation plan yet" body="Routes are projected from audience bucket sizes and the brand's own measured rates — both need GA4 rows." />;
  const max = Math.max(1, ...list.map((a) => a.expected?.high ?? 0));
  const shown = limit ? list.slice(0, limit) : list;
  return (
    <div className={cn("grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3", className)}>
      {shown.map((a, i) => {
        const f = FAMILY[a.platform_family] ?? { color: "var(--c1)", label: a.platform };
        return (
          <div key={a.id ?? i} className="glow-card flex flex-col rounded-2xl border p-4 animate-fade-up" style={{ ["--glow" as string]: f.color, animationDelay: `${i * 40}ms` }}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="grid size-7 place-items-center rounded-full font-display text-sm font-bold text-white" style={{ background: f.color }}>{a.priority ?? i + 1}</span>
              <PlatformPill family={a.platform_family} label={a.platform} />
              <Badge variant="outline">{a.stage}</Badge>
              <span className="ml-auto"><Ready ready={a.ready} note={a.ready_note} /></span>
            </div>
            <p className="mt-3 font-display text-[15px] font-semibold leading-snug">{a.tactic}</p>
            <p className="mt-0.5 text-xs font-medium text-muted-foreground">{a.bucket} · {fmtInt(a.bucket_size)} {a.bucket_unit}</p>
            <p className="mt-2 text-sm text-muted-foreground">{a.how}</p>
            <div className="mt-3 rounded-xl p-3" style={{ background: tint(f.color, 8) }}>
              {a.expected ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-display text-2xl font-bold tabular" style={{ color: f.color }}>{rangeText(a.expected.low, a.expected.high)}</span>
                    <span className="text-sm font-medium">{a.expected.metric} / {a.period_days} days</span>
                    <Tip content="A projection, not a measurement: bucket size × an assumed share × the brand's own measured rate."><Badge variant="warning" className="ml-auto cursor-help">Projection</Badge></Tip>
                  </div>
                  <div className="relative mt-2 h-2 rounded-full bg-muted">
                    <div className="absolute inset-y-0 rounded-full" style={{ left: `${(a.expected.low / max) * 100}%`, width: `${Math.max(1.5, ((a.expected.high - a.expected.low) / max) * 100)}%`, background: `linear-gradient(90deg, ${tint(f.color, 55)}, ${f.color})` }} />
                    <div className="absolute -top-0.5 h-3 w-0.5 rounded bg-foreground" style={{ left: `${(a.expected.mid / max) * 100}%` }} title={`mid-point ${fmt(a.expected.mid, 1)}`} />
                  </div>
                </>
              ) : <p className="text-sm font-medium">{a.expected_text}</p>}
            </div>
            <details className="group mt-3 text-xs">
              <summary className="cursor-pointer select-none font-semibold text-muted-foreground hover:text-foreground">How this was computed · what it needs</summary>
              <div className="mt-2 space-y-2 text-muted-foreground">
                {a.arithmetic && <p className="rounded-lg bg-muted p-2 font-mono text-[11px] leading-relaxed text-foreground/85">{a.arithmetic}</p>}
                {arr<Activation["assumptions"][number]>(a.assumptions).length > 0 && (
                  <ul className="space-y-1">{a.assumptions.map((x) => <li key={x.name} className="flex flex-wrap items-center gap-1.5"><BasisTag basis={x.basis} />{x.what}{x.low != null && x.high != null ? `: ${pct(x.low, x.low < 0.1 ? 2 : 0)}–${pct(x.high, x.high < 0.1 ? 2 : 0)}` : x.value != null ? `: ${pct(x.value, 2)}` : ""}</li>)}</ul>
                )}
                <p><span className="font-semibold text-foreground/80">Method:</span> {a.method}. <span className="font-semibold text-foreground/80">Needs:</span> {a.requires}</p>
                {a.ready_note && <p>{a.ready_note}</p>}
              </div>
            </details>
            <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3 text-[11px] text-muted-foreground">
              {a.cost_ref?.cpl != null && <Tip content={a.cost_ref.note}><Badge variant="muted" className="cursor-help">own CPL on {a.cost_ref.platform}: {currency === "INR" ? "₹" : `${currency ?? ""} `}{fmtInt(a.cost_ref.cpl)}</Badge></Tip>}
              {arr<string>(a.plan_fit).length > 0 && <Tip content={`Fits media-plan line: ${a.plan_fit.join("; ")}`}><Badge variant="success" className="cursor-help">in the media plan</Badge></Tip>}
              {a.plan_note && <Tip content={a.plan_note}><Badge variant="outline" className="cursor-help">not in the plan</Badge></Tip>}
              {a.in_brief_mediums === false && <Badge variant="outline">platform not in the brief</Badge>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────── breakdowns ─────────────────────────
function SegTable({ rows, label }: { rows: SegRow[]; label: string }) {
  const list = arr<SegRow>(rows);
  if (!list.length) return <EmptyState title={`No ${label.toLowerCase()} data`} body="No sessions with this dimension in the last 30 days." />;
  const maxS = Math.max(1, ...list.map((r) => r.sessions));
  const maxR = Math.max(1e-9, ...list.map((r) => r.lead_rate_high ?? r.lead_rate ?? 0));
  return (
    <div className="overflow-x-auto scrollbar-thin">
      <table className="w-full min-w-[600px] text-sm">
        <thead>
          <tr className="border-b text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            <th className="py-2 pr-3">{label}</th><th className="px-3">Sessions</th><th className="px-3 text-right">Engaged</th><th className="px-3 text-right">Leads</th><th className="px-3">Lead rate · 95% interval</th><th className="pl-3 text-right">Read</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r, i) => {
            const color = r.other ? "var(--muted-foreground)" : BAND[(i + 2) % BAND.length];
            return (
              <tr key={r.label} className="border-b last:border-0">
                <td className="max-w-[170px] truncate py-2.5 pr-3 font-medium" title={r.label}>{r.label}</td>
                <td className="px-3">
                  <div className="flex items-center gap-2">
                    <div className="h-2 w-14 shrink-0 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${(r.sessions / maxS) * 100}%`, background: color }} /></div>
                    <span className="tabular">{fmtInt(r.sessions)}</span><span className="text-xs text-muted-foreground">{pct(r.share, 0)}</span>
                  </div>
                </td>
                <td className="px-3 text-right tabular">{pct(r.engagement_rate, 1)}</td>
                <td className="px-3 text-right tabular font-semibold">{fmtInt(r.leads)}</td>
                <td className="px-3">
                  <div className="flex items-center gap-2">
                    <span className="w-14 tabular font-semibold">{pct(r.lead_rate, 2)}</span>
                    <div className="relative h-2 w-20 shrink-0 rounded-full bg-muted">
                      {r.lead_rate_low != null && r.lead_rate_high != null && <div className="absolute inset-y-0 rounded-full" style={{ left: `${(r.lead_rate_low / maxR) * 100}%`, width: `${Math.max(2, ((r.lead_rate_high - r.lead_rate_low) / maxR) * 100)}%`, background: tint(color, 45) }} />}
                      {r.lead_rate != null && <div className="absolute -top-0.5 h-3 w-0.5 rounded" style={{ left: `${(r.lead_rate / maxR) * 100}%`, background: color }} />}
                    </div>
                  </div>
                </td>
                <td className="pl-3 text-right">
                  {r.small_sample ? <Badge variant="muted">small sample</Badge> : r.significant ? <Badge variant={(r.vs_overall ?? 0) > 0 ? "success" : "danger"}>{signedPct(r.vs_overall, 0)} vs rest</Badge> : <Badge variant="outline">no clear difference</Badge>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Breakdowns({ breakdowns }: { breakdowns: Analysis["breakdowns"] }) {
  if (!breakdowns) return <EmptyState title="No breakdowns" body="Breakdowns need GA4 rows." />;
  const tabs: [string, string, SegRow[]][] = [["channel", "Channel", breakdowns.channel], ["device", "Device", breakdowns.device], ["city", "City", breakdowns.city], ["landing_page", "Landing page", breakdowns.landing_page]];
  return (
    <Tabs defaultValue="channel">
      <TabsList>{tabs.map(([k, l]) => <TabsTrigger key={k} value={k}>{l}</TabsTrigger>)}</TabsList>
      {tabs.map(([k, l, rows]) => <TabsContent key={k} value={k}><SegTable rows={rows} label={l} /></TabsContent>)}
    </Tabs>
  );
}

export function LandingPages({ lp }: { lp: Analysis["landing_pages"] }) {
  const leaders = arr<LandingRow>(lp?.leaders), laggards = arr<LandingRow>(lp?.laggards);
  if (!leaders.length && !laggards.length) return <EmptyState title="No landing-page read yet" body="Needs GA4 sessions by landing page." />;
  const col = (title: string, rows: LandingRow[], good: boolean) => (
    <div>
      <p className={cn("mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider", good ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{good ? <TrendingUp className="size-4" /> : <TrendingDown className="size-4" />}{title}</p>
      <ul className="space-y-1.5">
        {rows.slice(0, 5).map((r) => (
          <li key={r.page} className="rounded-xl border p-2.5">
            <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold" title={r.page}>{r.page}</span><span className="tabular text-sm font-bold">{pct(r.lead_rate, 2)}</span></div>
            <p className="mt-0.5 text-[11px] text-muted-foreground"><span className="tabular">{fmtInt(r.sessions)}</span> sessions · {fmtInt(r.leads)} leads{r.arithmetic ? <> · <Tip content={r.arithmetic}><span className="cursor-help underline decoration-dotted">{r.leads_gap_vs_average != null ? `${r.leads_gap_vs_average > 0 ? "−" : "+"}${fmtInt(Math.abs(r.leads_gap_vs_average))} leads vs average` : ""}</span></Tip></> : null}</p>
          </li>
        ))}
        {!rows.length && <li className="rounded-xl border border-dashed p-3 text-xs text-muted-foreground">None at material volume.</li>}
      </ul>
    </div>
  );
  return (
    <div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{col("Leaders", leaders, true)}{col("Losing leads", laggards, false)}</div>
      {lp?.method && <p className="mt-3 text-[11px] text-muted-foreground">{lp.method}</p>}
    </div>
  );
}

// ───────────────────────── hour × day ─────────────────────────
export function HourHeat({ heatmap }: { heatmap: Analysis["heatmap"] }) {
  const [mode, setMode] = React.useState<"sessions" | "rate">("sessions");
  if (!heatmap?.available) return <EmptyState icon={Clock} title="Hour-of-day view not available" body={heatmap?.reason ?? "GA4 rows are stored at daily grain only."} />;
  const cells = arr<NonNullable<Analysis["heatmap"]>["cells"][number]>(heatmap.cells);
  const map = new Map(cells.map((c) => [`${c.dow}|${c.hour}`, c]));
  const val = (c?: (typeof cells)[number]) => (!c ? null : mode === "sessions" ? c.avg_sessions : c.small_sample ? null : c.lead_rate);
  const max = Math.max(1e-9, ...cells.map((c) => val(c) ?? 0));
  const color = mode === "sessions" ? "var(--c1)" : "var(--c5)";
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-muted p-1 text-xs font-semibold">
          {(["sessions", "rate"] as const).map((m) => <button key={m} type="button" onClick={() => setMode(m)} className={cn("rounded-lg px-3 py-1.5 cursor-pointer", mode === m ? "bg-card shadow-sm" : "text-muted-foreground")}>{m === "sessions" ? "Sessions" : "Lead rate"}</button>)}
        </div>
        <span className="text-[11px] text-muted-foreground">{heatmap.from} → {heatmap.to} · {heatmap.days} days of hourly rows</span>
      </div>
      <div className="overflow-x-auto scrollbar-thin">
        <div className="grid min-w-[620px] gap-[3px]" style={{ gridTemplateColumns: "2.5rem repeat(24, minmax(0, 1fr))" }}>
          <span />
          {Array.from({ length: 24 }, (_, hh) => <span key={hh} className="text-center text-[10px] font-semibold text-muted-foreground">{hh % 3 === 0 ? String(hh).padStart(2, "0") : ""}</span>)}
          {days.map((d) => (
            <React.Fragment key={d}>
              <span className="self-center text-[11px] font-semibold text-muted-foreground">{d}</span>
              {Array.from({ length: 24 }, (_, hh) => {
                const c = map.get(`${d}|${hh}`);
                const v = val(c);
                return (
                  <Tip key={hh} content={c ? <span>{d} {String(hh).padStart(2, "0")}:00 — {fmt(c.avg_sessions, 0)} sessions on average, {fmtInt(c.leads)} leads in total, lead rate {pct(c.lead_rate, 2)}{c.small_sample ? " (small sample)" : ""}</span> : `${d} ${hh}:00 — no rows`}>
                    <div className="h-7 rounded-[5px] transition-transform hover:scale-110" style={{ background: v == null ? "var(--muted)" : `color-mix(in oklab, ${color} ${Math.round(8 + (v / max) * 92)}%, var(--muted))` }} />
                  </Tip>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>low</span><span className="h-2 w-28 rounded-full" style={{ background: `linear-gradient(90deg, var(--muted), ${color})` }} /><span>high</span>
        <span className="ml-auto">{mode === "sessions" ? "Average sessions per weekday-hour." : "Lead rate per weekday-hour; cells under 100 sessions are blank."}</span>
      </div>
      {arr(heatmap.dayparts).length > 0 && (
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {heatmap.dayparts!.map((d) => (
            <div key={d.daypart} className="rounded-xl border p-2.5">
              <p className="truncate text-[11px] font-semibold text-muted-foreground">{d.daypart}</p>
              <p className="font-display text-lg font-bold tabular">{pct(d.lead_rate, 2)}</p>
              <p className="text-[11px] text-muted-foreground">{pct(d.share, 0)} of sessions{d.small_sample ? " · small sample" : d.significant ? " · differs" : ""}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── search ─────────────────────────
export function SearchPanel({ search }: { search: Analysis["search"] }) {
  if (!search?.available || !search.current) return <EmptyState icon={Search} title="Search Console is not connected" body={search?.reason ?? "The top of the funnel and the brand / non-brand split are empty until it is."} />;
  const c = search.current;
  const side = (label: string, s: typeof c.brand, color: string, chg?: number | null) => (
    <div className="rounded-2xl border p-3.5" style={{ background: `linear-gradient(180deg, ${tint(color, 10)}, transparent 70%)`, borderColor: tint(color, 30) }}>
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider" style={{ color }}><span className="size-2 rounded-full" style={{ background: color }} />{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular">{fmtInt(s.clicks)} <span className="text-sm font-medium text-muted-foreground">clicks</span></p>
      <p className="text-xs text-muted-foreground"><span className="tabular">{fmtInt(s.impressions)}</span> impressions · CTR {pct(s.ctr, 1)} · position {s.position != null ? fmt(s.position, 1) : "—"}</p>
      <p className="mt-1 text-xs">{chg == null ? <span className="text-muted-foreground">no previous 30 days stored</span> : <span className={cn("font-semibold", chg >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{signedPct(chg)} clicks vs previous 30 days</span>}</p>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{side("Brand", c.brand, "var(--c1)", search.change?.brand_clicks)}{side("Non-brand", c.non_brand, "var(--c3)", search.change?.non_brand_clicks)}</div>
      <Chart spec={{ type: "area", data: arr<Record<string, unknown>>(search.series).map((d) => ({ ...d, label: String(d.date).slice(5) })), x: "label", series: [{ key: "brand_clicks", label: "Brand clicks", color: "var(--c1)" }, { key: "non_brand_clicks", label: "Non-brand clicks", color: "var(--c3)" }], height: 230 }} />
      <p className="text-[11px] text-muted-foreground">{search.brand_terms_note} Search Console data to {search.latest_date}{search.lag_days ? ` (${search.lag_days} day${search.lag_days > 1 ? "s" : ""} behind GA4 — normal)` : ""}.</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Query intent groups · last 30 days</p>
          <ul className="space-y-1.5">
            {arr<NonNullable<NonNullable<Analysis["search"]>["intents"]>[number]>(search.intents).map((g, i) => (
              <li key={g.intent} className="relative overflow-hidden rounded-xl border p-2.5">
                <div className="absolute inset-y-0 left-0 opacity-15" style={{ width: `${(g.impression_share ?? 0) * 100}%`, background: BAND[(i + 1) % BAND.length] }} />
                <div className="relative flex items-center gap-2 text-sm"><span className="font-semibold">{g.intent}</span><span className="ml-auto tabular">{fmtInt(g.clicks)} clicks</span><span className="w-20 shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground tabular">CTR {pct(g.ctr, 1)}</span></div>
                <p className="relative mt-0.5 truncate text-[11px] text-muted-foreground">{fmtInt(g.impressions)} impressions · {g.top_queries.join(" · ")}</p>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground">{search.intent_note}</p>
        </div>
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Non-brand queries in striking distance (position 4–20)</p>
          {arr(search.striking_distance).length ? (
            <ul className="space-y-1.5">
              {search.striking_distance!.slice(0, 7).map((q) => (
                <li key={q.query} className="flex items-center gap-2 rounded-xl border p-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium" title={q.query}>{q.query}</span>
                  <Badge variant="outline">pos {q.position != null ? fmt(q.position, 1) : "—"}</Badge>
                  <span className="w-20 text-right tabular text-xs text-muted-foreground">{compact(q.impressions)} impr.</span>
                </li>
              ))}
            </ul>
          ) : <p className="rounded-xl border border-dashed p-3 text-xs text-muted-foreground">No non-brand query between positions 4 and 20 with at least 50 impressions.</p>}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── trend, fill, history, narrative ─────────────────────────
export function TrendTable({ trend }: { trend: Analysis["trend"] }) {
  if (!trend) return null;
  const rows = [...arr<TrendRow>(trend.metrics), ...arr<TrendRow>(trend.rates)];
  if (trend.previous_available === false || !rows.some((r) => r.previous != null)) return <EmptyState icon={Clock} title="No like-for-like comparison yet" body={trend.note ?? "Stored data does not reach back a full previous period."} />;
  return (
    <div>
      <div className="overflow-x-auto scrollbar-thin">
        <table className="w-full min-w-[520px] text-sm">
          <thead><tr className="border-b text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground"><th className="py-2 pr-3">Metric</th><th className="px-3 text-right">Last {trend.days} days</th><th className="px-3 text-right">Previous {trend.days}</th><th className="px-3 text-right">Change</th><th className="pl-3 text-right">Read</th></tr></thead>
          <tbody>
            {rows.map((t) => {
              const isRate = "diff_pp" in t && t.diff_pp !== undefined;
              const f = (v: number | null) => (v == null ? "—" : isRate ? pct(v, 2) : fmtInt(v));
              return (
                <tr key={t.key} className="border-b last:border-0">
                  <td className="py-2 pr-3 font-medium">{t.label}</td><td className="px-3 text-right tabular font-semibold">{f(t.current)}</td><td className="px-3 text-right tabular text-muted-foreground">{f(t.previous)}</td>
                  <td className={cn("px-3 text-right tabular font-semibold", t.change == null || !t.significant ? "text-muted-foreground" : t.change > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{signedPct(t.change)}</td>
                  <td className="pl-3 text-right">{t.small_sample ? <Badge variant="muted">small sample</Badge> : t.significant ? <Badge variant="info">statistically clear</Badge> : <Badge variant="outline">normal variation</Badge>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">{trend.method}</p>
    </div>
  );
}

export function FillPanel({ fill, windowLabel }: { fill: Analysis["fill"]; windowLabel?: string }) {
  const cum = arr<NonNullable<Analysis["fill"]>["cumulative"][number]>(fill?.cumulative);
  const today = arr<NonNullable<Analysis["fill"]>["today"][number]>(fill?.today);
  if (!cum.length) return <EmptyState title="Nothing to chart yet" body="The fill-up chart needs GA4 rows inside the campaign window." />;
  const data = cum.map((d) => ({ ...d, label: d.date.slice(5) }));
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <div>
        <p className="mb-1 text-xs font-semibold text-muted-foreground">Sessions and engaged sessions — cumulative, {windowLabel?.toLowerCase() ?? "window"}</p>
        <Chart spec={{ type: "area", data, x: "label", series: [{ key: "sessions", label: "Sessions", color: "var(--c1)" }, { key: "engaged_sessions", label: "Engaged sessions", color: "var(--c2)" }], height: 210 }} />
      </div>
      <div>
        <p className="mb-1 text-xs font-semibold text-muted-foreground">Key events and leads — cumulative</p>
        <Chart spec={{ type: "area", data, x: "label", series: [{ key: "key_events", label: "Key events", color: "var(--c4)" }, { key: "leads", label: "Leads", color: "var(--c5)" }], height: 210 }} />
      </div>
      {today.length > 1 && (
        <div className="lg:col-span-2">
          <p className="mb-1 text-xs font-semibold text-muted-foreground">Today so far ({fill?.today_date}) — sessions per hour, with leads</p>
          <Chart spec={{ type: "bar", data: today.map((d) => ({ label: `${String(d.hour).padStart(2, "0")}h`, sessions: d.sessions, leads: d.leads })), x: "label", series: [{ key: "sessions", label: "Sessions", color: "var(--c6)" }, { key: "leads", label: "Leads", color: "var(--c5)" }], height: 180 }} />
        </div>
      )}
    </div>
  );
}

export function SnapshotHistory({ points }: { points: HistoryPoint[] }) {
  const list = arr<HistoryPoint>(points);
  if (!list.length) return <EmptyState icon={Clock} title="No snapshots yet" body="A snapshot is stored every hour while the campaign runs; the last 14 days are kept." />;
  const t = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const data = list.map((p) => ({ label: t(p.at), sessions: p.values.sessions ?? null, engaged: p.values.engaged_sessions ?? null, leads: p.values.leads ?? null }));
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div>
        {list.length >= 3 ? (
          <>
            <p className="mb-1 text-xs font-semibold text-muted-foreground">Leads in the funnel at each snapshot</p>
            <Chart spec={{ type: "area", data, x: "label", series: [{ key: "leads", label: "Leads", color: "var(--c5)" }], height: 200 }} />
            <p className="mb-1 mt-3 text-xs font-semibold text-muted-foreground">Sessions and engaged sessions at each snapshot</p>
            <Chart spec={{ type: "line", data, x: "label", series: [{ key: "sessions", label: "Sessions", color: "var(--c1)" }, { key: "engaged", label: "Engaged", color: "var(--c2)" }], height: 200 }} />
          </>
        ) : (
          <div className="grid h-full min-h-40 place-items-center rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {list.length} snapshot{list.length > 1 ? "s" : ""} stored so far. The line fills in as the hourly analysis keeps running — nothing is back-filled.
          </div>
        )}
      </div>
      <div className="max-h-[440px] overflow-auto scrollbar-thin rounded-2xl border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground"><th className="p-2.5">Snapshot</th><th className="p-2.5 text-right">Sessions</th><th className="p-2.5 text-right">Engaged</th><th className="p-2.5 text-right">Leads</th></tr></thead>
          <tbody>
            {[...list].reverse().slice(0, 60).map((p) => (
              <tr key={p.id} className="border-b last:border-0">
                <td className="p-2.5"><span className="block whitespace-nowrap text-xs font-medium">{t(p.at)}</span><Badge variant={p.kind === "report" ? "info" : "muted"}>{p.kind === "report" ? "dashboard refresh" : "hourly"}</Badge></td>
                <td className="p-2.5 text-right tabular">{fmtInt(p.values.sessions)}</td><td className="p-2.5 text-right tabular">{fmtInt(p.values.engaged_sessions)}</td><td className="p-2.5 text-right tabular font-semibold">{fmtInt(p.values.leads)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SEV: Record<string, { color: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }> }> = {
  good: { color: "var(--c5)", icon: TrendingUp }, warn: { color: "var(--c4)", icon: AlertTriangle }, bad: { color: "var(--c7)", icon: TrendingDown }, info: { color: "var(--c6)", icon: Info },
};
export function InsightList({ insights, limit, className }: { insights: Insight[]; limit?: number; className?: string }) {
  const list = arr<Insight>(insights).filter((i) => i && i.title);
  if (!list.length) return null;
  return (
    <ul className={cn("grid grid-cols-1 gap-2.5 md:grid-cols-2", className)}>
      {(limit ? list.slice(0, limit) : list).map((it, i) => {
        const s = SEV[it.severity] ?? SEV.info;
        return (
          <li key={it.key + i} className="flex gap-3 rounded-2xl border p-3.5" style={{ borderColor: tint(s.color, 30), background: tint(s.color, 5) }}>
            <span className="grid size-8 shrink-0 place-items-center rounded-xl" style={{ background: tint(s.color, 18) }}><s.icon className="size-4" style={{ color: s.color }} /></span>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">{it.title}{it.basis !== "observed" && <BasisTag basis={it.basis} />}</p>
              <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{it.detail}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function NarrativeCard({ narrative }: { narrative?: Narrative | null }) {
  if (!narrative || !arr(narrative.paragraphs).length) return null;
  return (
    <div className="glow-card rounded-2xl border p-5" style={{ ["--glow" as string]: "var(--c2)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="grid size-9 place-items-center rounded-xl brand-gradient text-white"><Sparkles className="size-[18px]" /></span>
        <p className="font-display text-base font-semibold">Analyst reading</p>
        <Tip content={narrative.mode === "llm" ? "Written by the first-party model from the computed fact sheet. Any paragraph citing a figure that is not in the sheet is discarded before it reaches this page." : "Assembled in code from the computed numbers — no model was used (no key, or model calls are off)."}>
          <Badge variant={narrative.mode === "llm" ? "brand" : "muted"} className="cursor-help">{narrative.mode === "llm" ? `model · ${narrative.model ?? "OpenRouter"}` : "written from the numbers"}</Badge>
        </Tip>
        {!!narrative.dropped && <Badge variant="warning">{narrative.dropped} unverified line{narrative.dropped > 1 ? "s" : ""} removed</Badge>}
      </div>
      <p className="mt-3 font-display text-lg font-semibold leading-snug">{narrative.headline}</p>
      <div className="mt-2 space-y-2.5 text-[14.5px] leading-relaxed text-foreground/85">{narrative.paragraphs.map((p, i) => <p key={i}>{p}</p>)}</div>
      {arr(narrative.actions).length > 0 && (
        <div className="mt-4 border-t pt-3">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Do next</p>
          <ol className="space-y-1.5 text-sm">{narrative.actions.map((a, i) => <li key={i} className="flex gap-2.5"><span className="grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold text-secondary-foreground">{i + 1}</span><span>{a}</span></li>)}</ol>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── the agent view (builder) ─────────────────────────
export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const o = (output ?? {}) as Partial<Analysis>;
  if (!o || typeof o !== "object" || !("has_data" in o)) return null;
  if (!o.has_data) {
    return <EmptyState icon={Filter} title="No first-party data connected" body={<>{typeof o.reason === "string" ? o.reason : "No GA4 or Search Console rows are stored for this brand."} Nothing has been estimated in its place.</>} />;
  }
  const funnel = arr<Stage>(o.funnel);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {o.window && <Badge variant="info">{o.window.label}: {o.window.from} → {o.window.to}</Badge>}
        {o.sources?.ga4 && <Badge variant="outline">GA4 to {o.sources.ga4_latest}{o.sources.hourly ? " · hourly" : " · daily"}</Badge>}
        {o.sources?.gsc ? <Badge variant="outline">Search Console to {o.sources.gsc_latest}</Badge> : <Badge variant="warning">Search Console not connected</Badge>}
      </div>
      <KpiTiles kpis={arr<Kpi>(o.kpis)} trendDays={o.trend?.days} />
      <Card><CardHeader><SectionTitle icon={Filter} title="The funnel" sub={o.leak?.text} /></CardHeader><CardContent><FunnelVisual funnel={funnel} leakTo={o.leak?.to} /></CardContent></Card>
      <Card><CardHeader><SectionTitle icon={Layers} color="var(--c1)" title="Audience buckets — area proportional to real size" sub="Counted from stored aggregate rows over the stated window. Hover or tap a bucket for its definition." /></CardHeader><CardContent><BucketMap buckets={arr<Bucket>(o.buckets)} note={o.bucket_note} /></CardContent></Card>
      <Card><CardHeader><SectionTitle icon={Target} color="var(--c5)" title="Activate now" sub="Ordered by expected leads. Every range is a projection with its arithmetic attached." /></CardHeader><CardContent><ActivationPlan activation={arr<Activation>(o.activation)} currency={o.currency} limit={6} /></CardContent></Card>
      <InsightList insights={arr<Insight>(o.insights)} limit={6} />
    </div>
  );
}
