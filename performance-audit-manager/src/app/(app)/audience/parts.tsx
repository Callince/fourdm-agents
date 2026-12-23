"use client";
import * as React from "react";
import { ResponsiveContainer, Sankey, Tooltip } from "recharts";
import { AlertTriangle, ArrowDownWideNarrow, Check, ChevronDown, Copy, Database, Download, Layers, ShieldAlert, Target, Users2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { TIERS, type Tier } from "@/lib/audit";
import { cn, compact } from "@/lib/utils";

/* ───────────── shapes (the S7 stage's output; every field may be absent on a partial result) ───────────── */
export type TierRow = { entity_key?: string; platform?: string; campaign?: string; funnel_stage?: string; audience_type?: string; sessions?: number | null; users?: number | null; ids?: number | null;
  spend?: number | null; link_clicks?: number | null; sessions_per_click?: number | null; cost_per_interested_session?: number | null } & Partial<Record<Tier, number | null>>;
export type Tiers = { method?: string; basis?: string; unit?: "sessions" | "users"; cutoffs?: Record<string, { q25?: number | null; q75?: number | null; q50?: number | null; n?: number; label?: string }>;
  overall?: TierRow | null; by_campaign?: (TierRow | null)[]; by_platform?: TierRow[]; unmatched_campaigns?: { campaign: string; platform: string; spend?: number }[]; split_available?: boolean; ids_note?: string };
export type FunnelStage = { stage: string; label: string; value: number | null; from: string | null; rate_from_prev: number | null; benchmark_own: number | null; benchmark_category: number | null; category_brands?: number | null;
  gap_pts: number | null; ci_low?: number | null; ci_high?: number | null; significant?: boolean | null; missing?: string | null };
export type FunnelData = { available?: boolean; stages?: FunnelStage[]; worst_stage?: string | null; worst_basis?: string | null; leak_index?: number | null; note?: string; scope?: string; campaign?: string | null; platform?: string | null;
  evaluation_basis?: string | null; category?: { available?: boolean; note?: string } };
export type PathsData = { source?: "bigquery" | "reconstructed" | "none"; nodes?: { name: string; step?: number; sessions?: number; conversions?: number }[]; links?: { source: number; target: number; value: number; conversions?: number }[]; note?: string; shown_share?: number | null };
export type Segment = { key: string; name: string; definition: string; ga4_definition?: Record<string, unknown> | null; size: number | null; size_basis: string; recency_days: number | null; destination: string; use_next: string;
  overlap?: { with: string; pct: number | null; rule: string | null }[]; exclusions?: string[] };

const TIER_KEYS = Object.keys(TIERS) as Tier[];
export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", youtube: "YouTube", tiktok: "TikTok Ads", bing: "Microsoft Ads" };
const nf = (d: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: d });
/** Same rounding as the numbers register, so a figure on screen is the figure in the report. */
export const pctD = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${nf(Math.abs(v * 100) < 10 ? 1 : 0).format(v * 100)}%`);
export const cnt = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : nf(0).format(v));
export const ptsD = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${nf(Math.abs(v) < 10 ? 2 : 1).format(Math.abs(v))} pts`);
const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };
export const cur = (v: number | null | undefined, c = "INR") => (v == null || !isFinite(v) ? "—" : `${SYM[c] ?? c + " "}${nf(Math.abs(v) < 100 ? 2 : 0).format(v)}`);

/* ───────────── data-depth banner ───────────── */
export function DepthBanner({ depth, note, className }: { depth?: string | null; note?: string | null; className?: string }) {
  const user = depth === "user_level";
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl border p-4", user ? "border-emerald-500/30 bg-emerald-500/5" : "border-sky-500/30 bg-sky-500/5", className)} role="status">
      <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl text-white", user ? "bg-emerald-500" : "bg-sky-500")}>{user ? <Users2 className="size-5" /> : <Database className="size-5" />}</span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-display font-bold">Data depth: {user ? "user level" : "aggregate"}
          <Badge variant={user ? "success" : "info"}>{user ? "GA4 BigQuery export" : "GA4 aggregates"}</Badge>
          {!user && <Badge variant="warning">tiers derived from aggregates</Badge>}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">{note || (user ? "Users are scored one by one." : "The tier mix is derived from aggregates; segment sizes and overlaps are estimates; Markov attribution and the conversion-driver model need the GA4 BigQuery export.")}</p>
      </div>
    </div>
  );
}

export function TierLegend({ className }: { className?: string }) {
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground", className)}>
      {TIER_KEYS.map((k) => <li key={k} className="flex items-center gap-1.5" title={TIERS[k].what}><span className="size-2.5 rounded-sm" style={{ background: TIERS[k].color }} />{TIERS[k].label}</li>)}
    </ul>
  );
}

/* ───────────── tier mix: 100% stacked bars, sortable ───────────── */
type SortKey = "bounced" | "interest" | "sessions" | "cost";
const SORTS: { key: SortKey; label: string }[] = [{ key: "bounced", label: "Most bounced" }, { key: "interest", label: "Most interest" }, { key: "sessions", label: "Most sessions" }, { key: "cost", label: "Cost per interested session" }];
const interest = (r: TierRow) => (r.evaluating ?? 0) + (r.high_intent ?? 0);

function TierBar({ r, thin }: { r: TierRow; thin?: boolean }) {
  return (
      <div className={cn("flex w-full overflow-hidden rounded-md bg-muted", thin ? "h-2.5" : "h-6")} role="img" aria-label={TIER_KEYS.map((k) => `${TIERS[k].label} ${pctD(r[k])}`).join(", ")}>
        {TIER_KEYS.map((k) => {
          const v = (r[k] ?? 0) * 100;
          return v > 0 ? <div key={k} title={`${TIERS[k].label}: ${pctD(r[k])}`} className="grid place-items-center overflow-hidden text-[10px] font-bold text-white/95 transition-[width]" style={{ width: `${v}%`, background: TIERS[k].color }}>{!thin && v >= 11 ? pctD(r[k]) : ""}</div> : null;
        })}
      </div>
  );
}

export function TierBars({ rows, overall, unit = "sessions", currency = "INR", limit, compactRows }: { rows: (TierRow | null)[]; overall?: TierRow | null; unit?: string; currency?: string; limit?: number; compactRows?: boolean }) {
  const [sort, setSort] = React.useState<SortKey>("bounced");
  const clean = rows.filter((r): r is TierRow => !!r && r.bounced != null);
  const sorted = React.useMemo(() => {
    const by: Record<SortKey, (r: TierRow) => number> = { bounced: (r) => -(r.bounced ?? 0), interest: (r) => -interest(r), sessions: (r) => -(r.sessions ?? 0), cost: (r) => r.cost_per_interested_session ?? Number.POSITIVE_INFINITY };
    return [...clean].sort((a, b) => by[sort](a) - by[sort](b)).slice(0, limit ?? clean.length);
  }, [clean, sort, limit]);
  if (!clean.length) return <EmptyState icon={Layers} title="No tier mix yet" body="No campaign has GA4 sessions matched to it. Check that the ad URLs carry utm_campaign and that GA4 is connected, then run the audit again." />;
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <TierLegend />
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Sort campaigns">
          <ArrowDownWideNarrow className="size-4 text-muted-foreground" />
          {SORTS.map((s) => <button key={s.key} type="button" onClick={() => setSort(s.key)} aria-pressed={sort === s.key} className={cn("rounded-full px-2.5 py-1 text-xs font-semibold transition", sort === s.key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-secondary")}>{s.label}</button>)}
        </div>
      </div>
      {overall && overall.bounced != null && (
        <div className="rounded-xl border border-dashed p-3">
          <div className="mb-1.5 flex items-baseline justify-between gap-2 text-xs"><span className="font-semibold">All paid traffic — the brand&apos;s own mix</span><span className="tabular text-muted-foreground">{cnt(overall.sessions)} sessions</span></div>
          <TierBar r={overall} thin />
        </div>
      )}
      <ul className="space-y-2.5">
        {sorted.map((r) => {
          const cheap = overall?.bounced != null && (r.bounced ?? 0) > overall.bounced && TIER_KEYS.every((k) => (r.bounced ?? 0) >= (r[k] ?? 0));
          const bought = overall?.bounced != null && interest(r) > (r.bounced ?? 0) + (r.browsing ?? 0) && interest(r) > interest(overall);
          return (
            <li key={r.entity_key ?? r.campaign}>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-semibold" title={r.campaign}>{r.campaign}</span>
                  {cheap && <Badge variant="danger">cheap clicks</Badge>}
                  {bought && <Badge variant="success">bought interest</Badge>}
                </span>
                {!compactRows && (
                  <span className="flex flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground tabular">
                    <span>{PLATFORM_LABEL[r.platform ?? ""] ?? r.platform}</span>
                    <span>{cnt(r.sessions)} sessions{unit === "users" ? ` · ${cnt(r.users)} users` : ""}</span>
                    {r.sessions_per_click != null && <span title="GA4 sessions per link click">{nf(2).format(r.sessions_per_click)} sessions / click</span>}
                    {r.cost_per_interested_session != null && <span title="Spend ÷ evaluating and high-intent sessions">{cur(r.cost_per_interested_session, currency)} per interested session</span>}
                  </span>
                )}
              </div>
              <TierBar r={r} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ───────────── the funnel, with both benchmarks and the worst stage marked ───────────── */
export function FunnelChart({ funnel, dense }: { funnel: FunnelData | null | undefined; dense?: boolean }) {
  const stages = funnel?.stages ?? [];
  if (!stages.length) return <EmptyState icon={Target} title="No funnel for this selection" body={funnel?.note || "The stage has no ad or GA4 rows to build a funnel from."} />;
  const top = Math.max(1, ...stages.map((s) => s.value ?? 0));
  // widths on a log scale: a funnel spans five orders of magnitude and the last stages must stay visible
  const width = (v: number | null) => (v == null || v <= 0 ? 0 : Math.max(4, (Math.log10(v + 1) / Math.log10(top + 1)) * 100));
  return (
    <div className="space-y-1.5">
      {stages.map((s, i) => {
        const worst = s.stage === funnel?.worst_stage;
        const scale = Math.max(s.rate_from_prev ?? 0, s.benchmark_own ?? 0, s.benchmark_category ?? 0) * 1.15 || 1;
        const pos = (v: number | null) => (v == null ? null : Math.min(100, (v / scale) * 100));
        const fromLabel = stages.find((x) => x.stage === s.from)?.label.toLowerCase();
        return (
          <div key={s.stage} className={cn("rounded-xl border p-3 transition", worst ? "border-rose-500/50 bg-rose-500/5 ring-1 ring-rose-500/30" : "bg-card", s.missing && "border-dashed")}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="flex items-center gap-2 text-sm font-semibold"><span className="grid size-5 place-items-center rounded-full bg-muted text-[10px] font-bold text-muted-foreground">{i + 1}</span>{s.label}
                {worst && <Badge variant="danger"><AlertTriangle /> worst stage</Badge>}
                {s.stage === "evaluation" && funnel?.evaluation_basis && <Badge variant="warning" title={funnel.evaluation_basis}>estimated</Badge>}
              </p>
              <p className="font-display text-lg font-bold tabular">{s.missing ? "—" : cnt(s.value)}</p>
            </div>
            {s.missing ? (
              <p className="mt-1 text-xs text-muted-foreground">Not available — {s.missing}. Nothing is filled in for it.</p>
            ) : (
              <>
                <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${width(s.value)}%`, background: worst ? "var(--c7)" : `var(--c${(i % 6) + 1})` }} /></div>
                {s.rate_from_prev != null && !dense && (
                  <div className="mt-2.5 grid gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <div className="relative h-4" aria-hidden>
                      <div className="absolute inset-y-1 left-0 right-0 rounded-full bg-muted" />
                      <div className="absolute inset-y-1 left-0 rounded-full" style={{ width: `${pos(s.rate_from_prev)}%`, background: worst ? "var(--c7)" : "var(--c1)" }} />
                      {s.benchmark_own != null && <div className="absolute inset-y-0 w-0.5 rounded bg-foreground" style={{ left: `${pos(s.benchmark_own)}%` }} title={`Own history ${pctD(s.benchmark_own)}`} />}
                      {s.benchmark_category != null && <div className="absolute inset-y-0 w-0.5 rounded" style={{ left: `${pos(s.benchmark_category)}%`, background: "var(--c4)" }} title={`Category median ${pctD(s.benchmark_category)}`} />}
                    </div>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular">
                      <span><b className="text-sm">{pctD(s.rate_from_prev)}</b> <span className="text-muted-foreground">of {fromLabel}</span></span>
                      <span className="text-muted-foreground"><span className="mr-1 inline-block h-3 w-0.5 translate-y-0.5 rounded bg-foreground" />own history {pctD(s.benchmark_own)}</span>
                      <span className="text-muted-foreground"><span className="mr-1 inline-block h-3 w-0.5 translate-y-0.5 rounded" style={{ background: "var(--c4)" }} />category {s.benchmark_category != null ? pctD(s.benchmark_category) : "not available"}</span>
                      {s.gap_pts != null && <Badge variant={s.significant === false ? "muted" : s.gap_pts < 0 ? "danger" : "success"} title={s.ci_low != null && s.ci_high != null ? `95% interval ${ptsD(s.ci_low)} to ${ptsD(s.ci_high)}` : "no interval for this selection"}>{ptsD(s.gap_pts)}{s.significant === false ? " · not significant" : ""}</Badge>}
                    </p>
                  </div>
                )}
                {s.rate_from_prev != null && dense && <p className="mt-1 text-xs text-muted-foreground tabular">{pctD(s.rate_from_prev)} of {fromLabel}{s.benchmark_own != null ? ` · own history ${pctD(s.benchmark_own)}` : ""}</p>}
              </>
            )}
          </div>
        );
      })}
      <p className="pt-1 text-[11px] text-muted-foreground">Bar length is on a log scale so the last stages stay visible. {funnel?.worst_basis ? `Worst stage: ${funnel.worst_basis}. ` : ""}{funnel?.category?.available === false ? funnel.category.note : ""}</p>
    </div>
  );
}

/* ───────────── paths: Sankey ───────────── */
const short = (s: string, n = 26) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
type NodeP = { x?: number; y?: number; width?: number; height?: number; index?: number; payload?: { name?: string; step?: number; value?: number } };
export function PathSankey({ paths, height = 380 }: { paths: PathsData | null | undefined; height?: number }) {
  const nodes = paths?.nodes ?? [], links = (paths?.links ?? []).filter((l) => l.value > 0 && nodes[l.source] && nodes[l.target]);
  if (!nodes.length || !links.length) return <EmptyState icon={Layers} title="No path data" body={paths?.note || "Page-to-page paths need the GA4 BigQuery export, or a reconstruction from page aggregates."} />;
  const maxStep = Math.max(...nodes.map((n) => n.step ?? 1));
  const renderNode = (p: NodeP) => {
    const { x = 0, y = 0, width = 0, height: h = 0, payload } = p;
    const step = payload?.step ?? 1, exit = payload?.name === "(exit)", last = step >= maxStep;
    return (
      <g>
        <rect x={x} y={y} width={width} height={Math.max(2, h)} rx={3} fill={exit ? "var(--c8)" : `var(--c${((step - 1) % 6) + 1})`} />
        <text x={last ? x - 6 : x + width + 6} y={y + Math.max(2, h) / 2} textAnchor={last ? "end" : "start"} dominantBaseline="middle" fontSize={11} fill="currentColor" className="fill-foreground">{short(payload?.name ?? "")}</text>
      </g>
    );
  };
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={paths?.source === "bigquery" ? "success" : "warning"}>{paths?.source === "bigquery" ? "exact · GA4 BigQuery export" : "reconstructed · an approximation"}</Badge>
        {paths?.shown_share != null && <span className="text-muted-foreground tabular">{pctD(paths.shown_share)} of the session flow shown</span>}
      </div>
      <div className="overflow-x-auto">
        <div style={{ height, minWidth: 620 }} className="text-foreground">
          <ResponsiveContainer width="100%" height="100%">
            <Sankey data={{ nodes: nodes.map((n) => ({ ...n })), links: links.map((l) => ({ ...l })) }} nodePadding={14} nodeWidth={10} iterations={48} margin={{ top: 8, right: 150, bottom: 8, left: 8 }}
              node={renderNode as never} link={{ stroke: "var(--c2)", strokeOpacity: 0.22 }}>
              <Tooltip content={({ active, payload }) => {
                type Hit = { source?: { name: string }; target?: { name: string }; name?: string; value?: number; conversions?: number };
                const raw = active ? (payload?.[0]?.payload as (Hit & { payload?: Hit }) | undefined) : undefined;
                const x: Hit | undefined = raw?.payload ?? raw;
                if (!x) return null;
                return <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur"><p className="font-semibold">{x.source && x.target ? `${x.source.name} → ${x.target.name}` : x.name}</p><p className="tabular text-muted-foreground">{cnt(x.value)} sessions{x.conversions ? ` · ${cnt(x.conversions)} conversions` : ""}</p></div>;
              }} />
            </Sankey>
          </ResponsiveContainer>
        </div>
      </div>
      {paths?.note && <p className="mt-2 text-[11px] text-muted-foreground">{paths.note}</p>}
    </div>
  );
}

/* ───────────── segment explorer ───────────── */
export function SegmentExplorer({ segments, depth, exportBase, namesOnly }: { segments: Segment[]; depth?: string | null; exportBase?: string; namesOnly?: boolean }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState<string | null>(null);
  const names = new Map(segments.map((s) => [s.key, s.name]));
  if (!segments.length) return <EmptyState icon={Users2} title="No segments yet" body="Segments are written when the Audience & funnel stage of the audit has run." />;
  const copy = async (s: Segment) => {
    const text = JSON.stringify({ name: s.name, definition: s.definition, recency_days: s.recency_days, ...(s.ga4_definition ?? {}) }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(s.key);
      toast.success(`Definition of “${s.name}” copied`);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      toast.error("Could not copy — open the definition and copy it by hand.");
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">Recommend-only: nothing is pushed to GA4 or to an ad platform. {depth === "user_level" ? "Sizes are observed users." : "Sizes are estimates from aggregates — each states its basis."}</p>
        {exportBase && (
          <div className="flex shrink-0 gap-2">
            <Button asChild size="sm" variant="outline"><a href={`${exportBase}${exportBase.includes("?") ? "&" : "?"}format=xlsx`} download><Download /> .xlsx</a></Button>
            <Button asChild size="sm" variant="outline"><a href={`${exportBase}${exportBase.includes("?") ? "&" : "?"}format=csv`} download><Download /> .csv</a></Button>
          </div>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {segments.map((s, i) => {
          const rules = (s.overlap ?? []).filter((o) => o.rule);
          return (
            <Card key={s.key} className="glow-card flex flex-col" style={{ "--glow": `var(--c${(i % 6) + 1})` } as React.CSSProperties}>
              <CardContent className="flex flex-1 flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><p className="font-display font-bold">{s.name}</p><p className="mt-0.5 text-xs text-muted-foreground">{s.definition}</p></div>
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, var(--c${(i % 6) + 1}) 16%, transparent)` }}><Users2 className="size-4" style={{ color: `var(--c${(i % 6) + 1})` }} /></span>
                </div>
                <div>
                  <p className="flex items-baseline gap-2"><span className="font-display text-2xl font-bold tabular">{s.size == null ? "—" : compact(s.size)}</span>
                    {s.size == null ? <Badge variant="muted">size not available</Badge> : depth === "user_level" && !/proxy|estimate/i.test(s.size_basis) ? <Badge variant="success">observed</Badge> : <Badge variant="warning">estimate</Badge>}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{s.size_basis}</p>
                </div>
                {!namesOnly && (
                  <>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg bg-muted/60 p-2"><dt className="text-muted-foreground">Recency</dt><dd className="font-semibold tabular">{s.recency_days ?? "—"} days</dd></div>
                      <div className="rounded-lg bg-muted/60 p-2"><dt className="text-muted-foreground">Destination</dt><dd className="font-semibold">{s.destination.split("+").map((d) => PLATFORM_LABEL[d.trim()] ?? d.trim()).join(" + ")}</dd></div>
                    </dl>
                    <p className="text-sm"><span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Use next · </span>{s.use_next}</p>
                    {rules.length > 0 && (
                      <ul className="space-y-1.5 rounded-xl border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
                        {rules.map((o) => <li key={o.with} className="flex gap-2"><ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-300" /><span><b>Overlaps {names.get(o.with) ?? o.with}{o.pct != null ? ` (${pctD(o.pct / 100)}${depth === "user_level" ? "" : ", estimated"})` : ""}.</b> {o.rule}</span></li>)}
                      </ul>
                    )}
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                      <Button size="sm" variant="secondary" onClick={() => copy(s)}>{copied === s.key ? <Check /> : <Copy />} Copy the definition</Button>
                      <button type="button" onClick={() => setOpen(open === s.key ? null : s.key)} aria-expanded={open === s.key} className="flex items-center gap-1 text-xs font-semibold text-primary">How to build it <ChevronDown className={cn("size-3.5 transition", open === s.key && "rotate-180")} /></button>
                    </div>
                    {open === s.key && (
                      <div className="space-y-1.5">
                        {typeof s.ga4_definition?.tool === "string" && <p className="text-xs"><span className="font-semibold">Where:</span> {s.ga4_definition.tool}</p>}
                        <pre className="max-h-64 overflow-auto rounded-xl bg-muted p-3 text-[11px] leading-relaxed">{JSON.stringify(s.ga4_definition ?? {}, null, 2)}</pre>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

/* ───────────── KPI tile ───────────── */
export function Kpi({ icon: Icon, color, label, value, sub, badge }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <Card><CardContent className="flex items-start gap-3 p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 15%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="flex flex-wrap items-center gap-2 font-display text-xl font-bold tabular">{value}{badge}</p>{sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}</div>
    </CardContent></Card>
  );
}
