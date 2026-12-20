"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, AlertTriangle, Bell, Bot, BrainCircuit, CheckCircle2, Clock, Database, Filter, Gauge, Info, Link2, ListChecks, MapPin, PauseCircle, PieChart, Radio, RefreshCw, Rocket, ScrollText, ShoppingCart, Target, TrendingDown, TrendingUp, Trophy, Workflow, Wrench,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/form";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { BarList, Chart, Funnel } from "@/components/ui/charts";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { KW_STATUS, WINDOWS, type WindowDays } from "@/lib/seo";
import { ago, cn, compact, dateShort, fmt, fmtInt, pct, signedPct } from "@/lib/utils";
import { mon, Tile, WS } from "../plan/parts";

type Num = number | null;
type KpiMonth = { month: string; actual: Num; actual_days: number; complete: boolean; baseline: Num; expected: Num; low: Num; high: Num; target: Num };
type Kpi = { kpi: string; unit: string | null; series: string | null; compare: string | null; target: Num; expected: Num; low: Num; high: Num; baseline: Num; gap: Num; verdict: string | null; note: string | null; source: string | null; months: KpiMonth[] };
type Board = { from: string | null; to: string | null; prev_from: string | null; prev_to: string | null; counts: Record<string, number>; tracked: number; computed_by: string; keywords: { keyword: string; cluster?: string; status: string; ai?: boolean; pos_prev?: Num; pos_now?: Num; delta?: Num; url?: string; clicks?: Num; reason?: string; action?: string; priority?: number }[] } | null;
type Alert = { id: string; kind: string; severity: "info" | "warning" | "critical"; title: string; detail: string | null; reason: string | null; action: string | null; link: string | null; created_at: string; resolved_at: string | null };
type Live = {
  campaign: { id: string; name: string; brand: string; status: string; is_demo: boolean }; live: boolean; can_go_live: boolean; built: boolean; as_of: string; gsc_lag_note: string;
  schedule: { source: string; every: string; lag: string; paid: boolean }[];
  objective: { statement: string; primary: { kpi?: string } | null; feasibility: string | null; kpis: Kpi[]; has_forecast: boolean; has_objective: boolean };
  funnel: { has_data: boolean; stages: { stage: string; label: string; value: Num; prev: Num; vs_baseline: Num; source: string }[]; window: { from: string; to: string } | null; prev: { from: string; to: string } | null; rates: Record<string, Num> | null; daily: { date: string; clicks: Num; sessions: Num; key_events: Num }[]; note: string; lag_days: Num; gsc_to: string | null; ga4_to: string | null; as_of: string | null };
  sov: { basis: string; source: string | null; overall: { domain: string; sov: Num; is_brand: boolean }[]; by_cluster: { cluster: string; leader: string | null; brand_sov?: Num; shares: Record<string, Num> }[]; as_of: string | null };
  status_board: { "30": Board; "60": Board; as_of: string | null };
  ranks: { date?: string | null; tracked?: number; ranking?: number; buckets?: { top3: number; top10: number; top20: number; beyond: number }; avg_position?: Num };
  ai: { has_data: boolean; engines: { engine: string; prompts: number; runs: number; mention_rate: Num; citation_rate: Num }[]; note: string; as_of: string | null };
  local: { available: boolean; locations: { location: string; score: Num; pack_presence: Num; avg_rank: Num; rating: Num; reviews: Num; has_page: boolean }[]; category_avg: Num };
  technical: { score: Num; score_source: string | null; open_issues: { critical: number; high: number; medium: number; low: number; total: number }; top_issues: { id: string; check: string; severity: string; urls_affected: Num; area: string }[]; pages: Num; indexable: Num; errors: Num; priority_blocked: { url: string }[]; recheck: string | null; as_of: string | null };
  backlinks: { has_data: boolean; brand: { domain: string; ref_domains: number; dofollow_share: Num; new_30d: number; lost: number; avg_dr: Num } | null; competitors: { domain: string; ref_domains: number; gap: Num }[]; monthly: { month: string; new: number; lost: number }[]; as_of: string | null };
  sales: { available: boolean; has_conversions: boolean | null; value_basis: string | null; table: { cluster: string; landing_page: string; clicks: Num; sessions: Num; key_events: Num; cvr: Num; leads: Num; revenue: Num }[]; limits: string[] };
  algorithm: { updates: { engine: string; date: string | null; title: string; url: string; kind: string; official: boolean }[]; last_checked: string | null };
  alerts: Alert[]; open_alert_count: { total: number; critical: number };
  work_plan: { total: number; done: number; doing: number; todo: number; hours_total: number; hours_done: number; by_workstream: { workstream: string; total: number; done: number; doing: number }[]; recent_done: { id: string; title: string; done_at: string; page: string; clicks_before_14d: Num; clicks_after_14d: Num; after_note: string }[] };
  ml: { models: { kind: string; status: string; algo: string | null; metrics: Record<string, unknown> | null; error: string | null; created_at: string }[]; win_probability: { status?: string; metrics?: Record<string, unknown> | null } | null; forecast_vs_actual: KpiMonth[]; primary_series: string | null; assumptions: { assumption: string; basis: string; check: string }[] };
  audit: { reports: number; passed: number; corrected: number; flagged: number } | null;
  freshness: { source: string; latest: string | null; checked_at: string | null; every: string; note: string }[];
  log: { at: string; kind: string; msg: string }[];
};

const A = "var(--m-live)";
const n0 = (v: Num | undefined) => (v == null || !isFinite(v) ? "—" : fmtInt(v));
const Basis = ({ children }: { children: React.ReactNode }) => <span className="rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</span>;
function Section({ id, icon: Icon, title, desc, color = A, right, children, className }: { id?: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; desc?: React.ReactNode; color?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Card id={id} className={cn("scroll-mt-20", className)}>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2"><Icon className="size-5 shrink-0" style={{ color }} /> {title}</CardTitle>
          {desc && <CardDescription className="mt-1">{desc}</CardDescription>}
        </div>
        {right}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{children}</p>;

/** Actual (bars) against the forecast band (shaded), the expected line and the target line — one KPI. */
function TrackerChart({ months }: { months: KpiMonth[] }) {
  const data = months.map((m) => ({ month: mon(m.month), band: m.low != null && m.high != null ? [m.low, m.high] : null, expected: m.expected, target: m.target, actual: m.actual, baseline: m.baseline, partial: !m.complete && m.actual != null }));
  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="month" tickLine={false} axisLine={false} fontSize={11} />
          <YAxis tickLine={false} axisLine={false} fontSize={11} width={48} tickFormatter={(v) => compact(Number(v))} />
          <Tooltip content={({ active, payload, label }) => !active || !payload?.length ? null : (
            <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
              <p className="mb-1 font-semibold">{String(label)}</p>
              {(() => { const d = payload[0].payload as (typeof data)[number]; return (<>
                <p>Actual{d.partial ? " (month to date)" : ""}: <b className="tabular">{n0(d.actual)}</b></p>
                <p>Forecast range: <b className="tabular">{d.band ? `${n0(d.band[0])} – ${n0(d.band[1])}` : "—"}</b></p>
                <p>Expected: <b className="tabular">{n0(d.expected)}</b> · baseline {n0(d.baseline)}</p>
                <p>Target: <b className="tabular">{n0(d.target)}</b></p></>); })()}
            </div>)} />
          <Area type="monotone" dataKey="band" name="Forecast range" stroke="none" fill="var(--c1)" fillOpacity={0.16} isAnimationActive={false} />
          <Bar dataKey="actual" name="Actual" fill="var(--c5)" radius={[6, 6, 0, 0]} maxBarSize={30} />
          <Line type="monotone" dataKey="expected" name="Expected" stroke="var(--c1)" strokeWidth={2.2} dot={false} />
          <Line type="monotone" dataKey="baseline" name="Baseline" stroke="var(--c4)" strokeWidth={1.6} strokeDasharray="5 4" dot={false} />
          <Line type="stepAfter" dataKey="target" name="Target" stroke="var(--c7)" strokeWidth={2} strokeDasharray="2 3" dot={{ r: 2.5 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
const Legend = () => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
    {[["var(--c5)", "Actual"], ["var(--c1)", "Forecast — expected, with its low–high range shaded"], ["var(--c4)", "Baseline (no campaign)"], ["var(--c7)", "Target"]].map(([c, l]) => <span key={l} className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: c }} />{l}</span>)}
  </div>
);
const VERDICT: Record<string, "success" | "warning" | "danger"> = { "on track": "success", "within range": "warning", short: "danger" };
const SEV: Record<string, { badge: "danger" | "warning" | "info"; color: string }> = { critical: { badge: "danger", color: "var(--c7)" }, warning: { badge: "warning", color: "var(--c4)" }, info: { badge: "info", color: "var(--c6)" } };
const KIND: Record<string, string> = { rank_drop: "Ranking drop", traffic_anomaly: "Traffic vs forecast", deindexed: "Out of the index", robots_change: "robots.txt / noindex", site_change: "Site change", ai_citation_lost: "AI citation lost", competitor_overtake: "Competitor overtook", algo_update: "Algorithm update" };

function StatusBoard({ sb }: { sb: Live["status_board"] }) {
  const [w, setW] = React.useState<WindowDays>(30);
  const [filter, setFilter] = React.useState<string>("");
  const b = sb[String(w) as "30" | "60"];
  return (
    <Tabs value={String(w)} onValueChange={(v) => setW(Number(v) as WindowDays)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>{WINDOWS.map((x) => <TabsTrigger key={x} value={String(x)}>{x} days</TabsTrigger>)}</TabsList>
        {b?.from && <p className="text-xs text-muted-foreground tabular">{b.from} → {b.to} against {b.prev_from} → {b.prev_to}</p>}
      </div>
      {WINDOWS.map((x) => (
        <TabsContent key={x} value={String(x)}>
          {!b || !b.tracked ? <Empty>No positions are stored for the tracked keywords yet, so the {x}-day board is empty. Positions are read daily once the keyword selection agent has filled the tracked list.</Empty> : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {(Object.keys(KW_STATUS) as (keyof typeof KW_STATUS)[]).map((k) => (
                  <button key={k} onClick={() => setFilter(filter === k ? "" : k)} aria-pressed={filter === k} title={KW_STATUS[k].what}
                    className={cn("cursor-pointer rounded-2xl border p-4 text-left transition-colors hover:bg-muted/40", filter === k && "bg-muted/60")} style={{ borderLeft: `5px solid ${KW_STATUS[k].color}` }}>
                    <p className="text-xs font-semibold text-muted-foreground">{KW_STATUS[k].label}</p>
                    <p className="mt-1 font-display text-3xl font-bold tabular" style={{ color: KW_STATUS[k].color }}>{n0(b.counts[k])}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">of {n0(b.tracked)} on the board</p>
                  </button>
                ))}
              </div>
              <div className="max-h-[420px] overflow-auto rounded-xl border scrollbar-thin">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Keyword</th><th className="px-3">Status</th><th className="px-3 text-right">Before</th><th className="px-3 text-right">Now</th><th className="px-3 text-right">Change</th><th className="px-3">Cluster</th></tr></thead>
                  <tbody>
                    {b.keywords.filter((k) => !filter || (filter === "ai" ? k.ai : k.status === filter)).slice(0, 120).map((k) => {
                      const st = KW_STATUS[k.status as keyof typeof KW_STATUS];
                      return (
                        <tr key={k.keyword} className="border-b last:border-0 hover:bg-muted/40">
                          <td className="px-3 py-2 font-medium">{k.keyword}{k.reason && <span className="block text-[11px] font-normal text-muted-foreground">{k.reason}</span>}</td>
                          <td className="px-3"><span className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: st?.color }}><span className="size-2 rounded-full" style={{ background: st?.color }} />{st?.label.replace("Keyword ", "") ?? k.status}{k.ai && <Badge variant="brand" className="ml-1">AI</Badge>}</span></td>
                          <td className="px-3 text-right tabular text-muted-foreground">{k.pos_prev == null ? "—" : fmt(k.pos_prev, 1)}</td>
                          <td className="px-3 text-right tabular font-semibold">{k.pos_now == null ? "not ranking" : fmt(k.pos_now, 1)}</td>
                          <td className={cn("px-3 text-right tabular", k.delta != null && k.delta < 0 && "text-emerald-600 dark:text-emerald-300", k.delta != null && k.delta > 0 && "text-rose-600 dark:text-rose-300")}>{k.delta == null ? "—" : `${k.delta < 0 ? "▲" : k.delta > 0 ? "▼" : ""} ${fmt(Math.abs(k.delta), 1)}`}</td>
                          <td className="px-3 text-xs text-muted-foreground">{k.cluster || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-muted-foreground">Computed by: {b.computed_by}. A lower position number is better; ▲ = moved up. <Link className="font-semibold text-primary hover:underline" href="/keywords">Open the full keyword board →</Link></p>
            </div>
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}

export default function LivePage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const state = useApi<Live>(campaign ? withC("/api/live") : null, { poll: 60_000 });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [showResolved, setShowResolved] = React.useState(false);
  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(String(body.id ?? body.action));
    try {
      await api.post(withC("/api/live"), body);
      toast.success(ok);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <><PageHeader icon={Radio} accent={A} title="Live dashboard" /><LoadingBlock rows={6} /></>;
  if (!campaign) return <><PageHeader icon={Radio} accent={A} title="Live dashboard" /><NoCampaign what="the live dashboard" /></>;

  return (
    <>
      <PageHeader icon={Radio} accent={A} title="Live dashboard" description="Where the campaign stands against its objective — refreshed on a schedule suited to how fresh each source is."
        actions={<>
          <Button variant="outline" size="sm" loading={busy === "refresh"} disabled={!state.data?.built} onClick={() => act({ action: "refresh" }, "Funnel and keyword board recomputed from the stored data")}><RefreshCw /> Recompute now</Button>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
        </>} />
      <Async state={state}>{(d) => {
        if (!d.built)
          return <EmptyState icon={Workflow} title="The live dashboard starts when the campaign is built" body="Tracking takes its first reading at the end of the campaign builder (agent 21). Run the builder through to the SEO campaign architect and the tracking agent."
            action={<Button asChild variant="brand"><Link href={withC("/builder")}><Workflow /> Open the campaign builder</Link></Button>} />;
        const open = d.alerts.filter((a) => !a.resolved_at);
        const brand = d.sov.overall.find((o) => o.is_brand);
        const wp = d.work_plan;
        const fm = d.ml.models.find((m) => m.kind === "forecast");
        const wm = d.ml.models.find((m) => m.kind === "win_probability");
        const mNum = (m: Record<string, unknown> | null | undefined, k: string) => (m && typeof m[k] === "number" ? (m[k] as number) : null);
        return (
          <div className="space-y-6">
            {/* Go live */}
            <div className={cn("relative overflow-hidden rounded-3xl border p-5 sm:p-6", d.live ? "border-emerald-500/40 bg-emerald-500/5" : "bg-card")}>
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-2xl" style={{ background: `color-mix(in oklab, ${d.live ? "var(--c5)" : A} 16%, transparent)` }}>{d.live ? <Rocket className="size-5 text-emerald-600 dark:text-emerald-300" /> : <PauseCircle className="size-5" style={{ color: A }} />}</span>
                  <div>
                    <p className="flex flex-wrap items-center gap-2 font-display text-lg font-bold">{d.live ? "This campaign is live" : "This campaign is built, not live"} {d.live ? <Badge variant="success"><span className="size-1.5 animate-pulse rounded-full bg-emerald-500" /> Live</Badge> : <Badge variant="muted">Paid refreshes off</Badge>}{d.campaign.is_demo && <Badge variant="outline">Demo brand — synthetic data</Badge>}</p>
                    <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
                      {d.live
                        ? "Scheduled paid refreshes are ON: the daily position check of the tracked keywords calls DataForSEO and uses its credits for as long as the campaign stays live. Pause stops it and keeps everything already stored."
                        : "Search Console, GA4 and own-site checks refresh free of charge on schedule. Going live also enables the scheduled PAID refresh — a daily DataForSEO position check of the tracked keywords — which uses DataForSEO credits for as long as the campaign stays live."}
                      {" "}Share of voice, backlinks and AI visibility are recomputed weekly from the stored rows; they are re-pulled from the paid tools only when you re-run their agents in the builder.
                    </p>
                  </div>
                </div>
                <label className="flex shrink-0 cursor-pointer items-center gap-3 rounded-2xl border bg-card px-4 py-3">
                  <span className="text-sm font-semibold">{d.live ? "Pause" : "Go live"}</span>
                  <Switch aria-label={d.live ? "Pause the campaign" : "Go live"} checked={d.live} disabled={!d.can_go_live || busy !== null} onCheckedChange={(v: boolean) => act({ action: v ? "go_live" : "pause" }, v ? "The campaign is live — scheduled paid refreshes are enabled" : "Paused — paid refreshes are off; stored readings are kept")} />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
              <Tile icon={Filter} color="var(--c1)" label="Clicks · 28 days" value={compact(d.funnel.stages.find((s) => s.stage === "clicks")?.value ?? null)} sub={`${signedPct(d.funnel.stages.find((s) => s.stage === "clicks")?.vs_baseline ?? null)} vs previous 28`} />
              <Tile icon={Target} color="var(--c2)" label="Key events · 28 days" value={compact(d.funnel.stages.find((s) => s.stage === "key_events")?.value ?? null)} sub={`${signedPct(d.funnel.stages.find((s) => s.stage === "key_events")?.vs_baseline ?? null)} vs previous 28`} />
              <Tile icon={PieChart} color="var(--c3)" label="Share of voice" value={pct(brand?.sov ?? null)} sub="estimate" />
              <Tile icon={Trophy} color="var(--c5)" label="Tracked in top 3" value={n0(d.ranks.buckets?.top3)} sub={`of ${n0(d.ranks.tracked)} tracked`} />
              <Tile icon={Wrench} color="var(--c6)" label="Technical health" value={d.technical.score == null ? "—" : fmt(d.technical.score)} sub={`${d.technical.open_issues.critical + d.technical.open_issues.high} critical / high open`} />
              <Tile icon={Bell} color={d.open_alert_count.critical > 0 ? "var(--c7)" : "var(--c4)"} label="Open alerts" value={d.open_alert_count.total} sub={`${d.open_alert_count.critical} critical`} />
            </div>

            {/* 1. Objective tracker */}
            <Section id="objective" icon={Target} title="Objective tracker" color="var(--c2)" desc={<>{d.objective.statement}{d.objective.feasibility ? <> · feasibility: <b>{d.objective.feasibility}</b></> : null}</>}>
              {!d.objective.kpis.length ? <Empty>{d.objective.has_forecast ? "The forecast holds no KPI to compare." : "The forecast agent has no finished run, so there is no forecast range to track against. Run it from the campaign builder."}</Empty> : (
                <div className="space-y-5">
                  <div className="grid gap-4 xl:grid-cols-2">
                    {d.objective.kpis.map((k) => (
                      <div key={k.kpi} className="rounded-2xl border p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div><p className="font-semibold">{k.kpi}</p><p className="text-xs text-muted-foreground">{k.source === "gsc" ? "Actual from Search Console" : k.source === "ga4" ? "Actual from GA4" : "Tracked, not forecast"}{k.compare ? ` · compared on the ${k.compare === "period_total" ? "period total" : "final month"}` : ""}</p></div>
                          {k.verdict && <Badge variant={VERDICT[k.verdict] ?? "muted"}>{k.verdict}</Badge>}
                        </div>
                        {k.months.length ? (
                          <>
                            <div className="my-3 grid grid-cols-3 gap-2 text-center">
                              {[["Target", n0(k.target), "var(--c7)"], ["Forecast", `${n0(k.low)} – ${n0(k.high)}`, "var(--c1)"], ["Actual so far", n0(k.months.reduce<number | null>((s, m) => (m.actual == null ? s : (s ?? 0) + m.actual), null)), "var(--c5)"]].map(([l, v, c]) => (
                                <div key={l} className="rounded-xl bg-muted/50 px-2 py-2"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{l}</p><p className="font-display text-sm font-bold tabular" style={{ color: c }}>{v}</p></div>
                              ))}
                            </div>
                            <TrackerChart months={k.months} />
                          </>
                        ) : <p className="mt-3 text-sm text-muted-foreground">{k.note ?? "No series to chart."}{k.target != null ? ` Target: ${fmt(k.target, k.target < 1 ? 3 : 0)}.` : ""}</p>}
                      </div>
                    ))}
                  </div>
                  <Legend />
                  <p className="text-xs text-muted-foreground">The forecast is a range, not a promise. Months still running show the actual month-to-date. {d.gsc_lag_note}</p>
                </div>
              )}
            </Section>

            {/* 2. Funnel */}
            <div className="grid gap-6 xl:grid-cols-5">
              <Section id="funnel" className="xl:col-span-2" icon={Filter} title="Organic funnel" color="var(--c1)" desc={d.funnel.window ? `${d.funnel.window.from} → ${d.funnel.window.to} — every stage covers the same 28 days.` : undefined}>
                {!d.funnel.has_data ? <Empty>Neither Search Console nor GA4 has stored organic rows. Connect them on <Link className="font-semibold text-primary hover:underline" href="/connect">Connect accounts</Link>.</Empty> : (
                  <div className="space-y-4">
                    <Funnel steps={d.funnel.stages.filter((s) => s.value != null).map((s) => ({ label: s.label, value: s.value as number }))} relative="previous" />
                    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                      {d.funnel.stages.map((s) => (
                        <div key={s.stage} className="rounded-xl border px-2.5 py-2"><p className="text-muted-foreground">{s.label}</p>
                          <p className={cn("flex items-center gap-1 font-semibold tabular", (s.vs_baseline ?? 0) < 0 ? "text-rose-600 dark:text-rose-300" : "text-emerald-600 dark:text-emerald-300")}>{(s.vs_baseline ?? 0) < 0 ? <TrendingDown className="size-3.5" /> : <TrendingUp className="size-3.5" />}{signedPct(s.vs_baseline)}</p></div>
                      ))}
                    </div>
                    <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"><Clock className="mt-0.5 size-3.5 shrink-0" /><span>{d.gsc_lag_note}{d.funnel.gsc_to ? ` Newest Search Console day on record: ${d.funnel.gsc_to}${d.funnel.lag_days != null ? ` (${d.funnel.lag_days} day(s) ago)` : ""}.` : ""}</span></p>
                  </div>
                )}
              </Section>
              <Section className="xl:col-span-3" icon={Activity} title="Clicks and sessions by day" color="var(--c3)" desc="Search Console clicks and GA4 organic sessions, last 90 days on record.">
                <Chart spec={{ type: "area", data: d.funnel.daily.map((r) => ({ ...r, label: dateShort(r.date) })), x: "label", series: [{ key: "clicks", label: "Clicks (Search Console)", color: "var(--c1)" }, { key: "sessions", label: "Organic sessions (GA4)", color: "var(--c3)" }], height: 300 }} />
                {d.funnel.rates && <p className="mt-3 text-xs text-muted-foreground tabular">CTR {pct(d.funnel.rates.ctr)} · sessions per click {d.funnel.rates.sessions_per_click == null ? "—" : fmt(d.funnel.rates.sessions_per_click, 2)} · engagement rate {pct(d.funnel.rates.engagement_rate)} · key-event rate {pct(d.funnel.rates.key_event_rate, 2)}</p>}
              </Section>
            </div>

            {/* 3. Keyword status board */}
            <Section id="keywords" icon={Trophy} title="Keyword status board" color="var(--c5)" desc="Winning, Lost, Retention and AI — over 30 days and over 60 days." right={d.status_board.as_of ? <span className="shrink-0 text-xs text-muted-foreground">read {ago(d.status_board.as_of)}</span> : undefined}>
              <StatusBoard sb={d.status_board} />
            </Section>

            {/* 4. SOV + AI */}
            <div className="grid gap-6 xl:grid-cols-2">
              <Section id="sov" icon={PieChart} title="Share of voice vs competitors" color="var(--c3)" desc={<>Share of the estimated clicks on the keyword universe. <Basis>{d.sov.basis}</Basis>{d.sov.source ? ` · ${d.sov.source}` : ""}</>}>
                {!d.sov.overall.length ? <Empty>No share-of-voice reading yet — it needs competitor ranking rows from the competitive intelligence agent.</Empty> : (
                  <div className="space-y-4">
                    <BarList items={d.sov.overall.slice(0, 8).map((o) => ({ label: o.is_brand ? `${o.domain} (brand)` : o.domain, value: (o.sov ?? 0) * 100 }))} unit="%" color="var(--c3)" />
                    {d.sov.by_cluster.length > 0 && (
                      <div className="max-h-56 overflow-auto rounded-xl border scrollbar-thin"><table className="w-full text-sm"><thead className="sticky top-0 bg-card"><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Cluster</th><th className="px-3">Leader</th><th className="px-3 text-right">Brand</th></tr></thead>
                        <tbody>{d.sov.by_cluster.map((c) => { const b = brand ? c.shares?.[brand.domain] ?? c.brand_sov ?? null : c.brand_sov ?? null; return (<tr key={c.cluster} className="border-b last:border-0"><td className="px-3 py-2">{c.cluster}</td><td className="px-3 text-muted-foreground">{c.leader ?? "—"}{brand && c.leader === brand.domain && <Badge variant="success" className="ml-1.5">brand leads</Badge>}</td><td className="px-3 text-right tabular font-semibold">{pct(b)}</td></tr>); })}</tbody></table></div>
                    )}
                  </div>
                )}
              </Section>
              <Section id="ai" icon={Bot} title="AI visibility by engine" color="var(--c4)" desc="How often the brand is mentioned and cited in AI answers. Answers vary between runs, so every figure is a rate over n runs.">
                {!d.ai.has_data ? <Empty>No AI probes are stored. The AI visibility agent runs them when AI is in the brief&apos;s scope; re-run it to probe again.</Empty> : (
                  <div className="space-y-2.5">
                    {d.ai.engines.map((e) => (
                      <div key={e.engine} className="rounded-xl border p-3">
                        <div className="flex items-baseline justify-between"><p className="font-semibold capitalize">{e.engine.replace(/_/g, " ")}</p><p className="text-[11px] text-muted-foreground tabular">n = {e.runs} runs · {e.prompts} prompts</p></div>
                        <div className="mt-2 grid grid-cols-2 gap-3 text-xs">
                          <div><div className="mb-1 flex justify-between"><span className="text-muted-foreground">Mentioned</span><span className="font-semibold tabular">{pct(e.mention_rate)}</span></div><Progress value={(e.mention_rate ?? 0) * 100} color="var(--c1)" /></div>
                          <div><div className="mb-1 flex justify-between"><span className="text-muted-foreground">Cited</span><span className="font-semibold tabular">{pct(e.citation_rate)}</span></div><Progress value={(e.citation_rate ?? 0) * 100} color="var(--c4)" /></div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            </div>

            {/* 5. Alerts + algorithm log */}
            <div className="grid gap-6 xl:grid-cols-5">
              <Section id="alerts" className="xl:col-span-3" icon={Bell} title="Alerts" color="var(--c7)" desc={`Each alert states the likely reason and the recommended action. The same condition is raised once until you resolve it.${!showResolved && d.open_alert_count.total > open.length ? ` Showing the ${open.length} most recent of ${d.open_alert_count.total} open.` : ""}`}
                right={<Button variant="ghost" size="sm" onClick={() => setShowResolved(!showResolved)}>{showResolved ? "Hide resolved" : "Show resolved"}</Button>}>
                {!(showResolved ? d.alerts : open).length ? <Empty>No alert is open. Ranking drops on priority keywords, traffic outside the forecast range, pages leaving the index, robots.txt or noindex changes, lost AI citations, a competitor overtaking on a priority cluster and new algorithm updates are raised here.</Empty> : (
                  <ul className="max-h-[640px] space-y-3 overflow-auto pr-1 scrollbar-thin">
                    {(showResolved ? d.alerts : open).map((a) => (
                      <li key={a.id} className={cn("rounded-2xl border p-4", a.resolved_at && "opacity-60")} style={{ borderLeft: `5px solid ${SEV[a.severity]?.color}` }}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0"><p className="flex flex-wrap items-center gap-1.5"><Badge variant={SEV[a.severity]?.badge}>{a.severity}</Badge><Badge variant="outline">{KIND[a.kind] ?? a.kind}</Badge><span className="text-[11px] text-muted-foreground">{ago(a.created_at)}</span></p><p className="mt-1.5 font-semibold leading-snug">{a.title}</p></div>
                          {!a.resolved_at ? <Button size="sm" variant="outline" loading={busy === a.id} onClick={() => act({ action: "resolve", id: a.id }, "Alert resolved")}><CheckCircle2 /> Resolve</Button> : <Badge variant="muted">resolved {ago(a.resolved_at)}</Badge>}
                        </div>
                        {a.detail && <p className="mt-1 text-sm text-muted-foreground">{a.detail}</p>}
                        <div className="mt-3 grid gap-2 text-sm md:grid-cols-2">
                          <div className="rounded-xl bg-muted/50 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Likely reason</p><p className="mt-1">{a.reason ?? "—"}</p></div>
                          <div className="rounded-xl bg-muted/50 p-3"><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Recommended action</p><p className="mt-1">{a.action ?? "—"}</p></div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
              <Section id="algorithm" className="xl:col-span-2" icon={ScrollText} title="Algorithm change log" color="var(--c6)" desc={d.algorithm.last_checked ? `Official search-engine sources, read daily — last ${ago(d.algorithm.last_checked)}.` : "Official search-engine sources, read daily."}>
                {!d.algorithm.updates.length ? <Empty>The change log has not been read yet. It fills on the first daily run.</Empty> : (
                  <ul className="max-h-[640px] space-y-2.5 overflow-auto pr-1 scrollbar-thin">
                    {d.algorithm.updates.map((u, i) => (
                      <li key={i} className="rounded-xl border p-3 text-sm">
                        <p className="flex flex-wrap items-center gap-1.5"><Badge variant={u.kind === "core" ? "warning" : "muted"}>{u.kind || "update"}</Badge><span className="text-xs capitalize text-muted-foreground">{u.engine} · {u.date ?? "date not published"}</span>{!u.official && <Badge variant="outline">reported, not confirmed</Badge>}</p>
                        {u.url ? <a className="mt-1 block font-medium hover:underline" href={u.url} target="_blank" rel="noreferrer">{u.title}</a> : <p className="mt-1 font-medium">{u.title}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>

            {/* 6. Technical, backlinks, location */}
            <div className="grid gap-6 xl:grid-cols-3">
              <Section id="technical" icon={Wrench} title="Technical health" color="var(--c6)" desc={d.technical.score_source ? `Score from the ${d.technical.score_source}.` : undefined}>
                {d.technical.score == null && !d.technical.pages ? <Empty>No technical reading yet — the technical agent has not crawled the site.</Empty> : (
                  <div className="space-y-4">
                    <div className="flex items-center gap-4"><p className="font-display text-5xl font-bold tabular" style={{ color: "var(--c6)" }}>{d.technical.score == null ? "—" : fmt(d.technical.score)}</p><div className="text-xs text-muted-foreground"><p>out of 100</p><p className="tabular">{n0(d.technical.indexable)} of {n0(d.technical.pages)} crawled pages indexable</p></div></div>
                    <div className="grid grid-cols-4 gap-2 text-center">{(["critical", "high", "medium", "low"] as const).map((s) => <div key={s} className="rounded-xl border py-2"><p className="font-display text-lg font-bold tabular">{d.technical.open_issues[s]}</p><p className="text-[10px] uppercase tracking-wider text-muted-foreground">{s}</p></div>)}</div>
                    {d.technical.priority_blocked.length > 0 && <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{d.technical.priority_blocked.length} priority page(s) cannot be indexed: {d.technical.priority_blocked.map((p) => p.url).join(", ")}</p>}
                    <ul className="space-y-1.5 text-sm">{d.technical.top_issues.slice(0, 6).map((i) => <li key={i.id} className="flex items-start gap-2"><Badge variant={i.severity === "critical" ? "danger" : "warning"}>{i.severity}</Badge><span className="min-w-0 flex-1">{i.check}</span><span className="shrink-0 text-xs text-muted-foreground tabular">{n0(i.urls_affected)} URLs</span></li>)}</ul>
                    {d.technical.recheck && d.technical.recheck !== "ok" && <p className="text-[11px] text-muted-foreground">Daily critical-page re-check not run: {d.technical.recheck}.</p>}
                  </div>
                )}
              </Section>
              <Section id="backlinks" icon={Link2} title="Backlinks and authority" color="var(--c2)" desc={<>Referring domains from a third-party link index. <Basis>estimated</Basis></>}>
                {!d.backlinks.has_data || !d.backlinks.brand ? <Empty>No backlink rows are stored. The backlinks agent fills them when backlinks are in scope.</Empty> : (
                  <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-2 text-center">{[["Referring domains", n0(d.backlinks.brand.ref_domains)], ["New · 30 days", n0(d.backlinks.brand.new_30d)], ["Dofollow", pct(d.backlinks.brand.dofollow_share, 0)]].map(([l, v]) => <div key={l} className="rounded-xl border py-2"><p className="font-display text-lg font-bold tabular">{v}</p><p className="text-[10px] uppercase tracking-wider text-muted-foreground">{l}</p></div>)}</div>
                    {d.backlinks.monthly.length > 0 && <Chart spec={{ type: "bar", data: d.backlinks.monthly.map((m) => ({ ...m, label: mon(m.month) })), x: "label", series: [{ key: "new", label: "New", color: "var(--c5)" }, { key: "lost", label: "Lost", color: "var(--c7)" }], height: 170 }} />}
                    <BarList items={[{ label: `${d.backlinks.brand.domain} (brand)`, value: d.backlinks.brand.ref_domains }, ...d.backlinks.competitors.slice(0, 5).map((c) => ({ label: c.domain, value: c.ref_domains }))]} color="var(--c2)" />
                  </div>
                )}
              </Section>
              <Section id="local" icon={MapPin} title="Location scorecard" color="var(--c5)" desc={d.local.category_avg != null ? `Category average: ${fmt(d.local.category_avg)}.` : undefined}>
                {!d.local.locations.length ? <Empty>{d.local.available ? "The location agent returned no locations." : "Location SEO is outside the scope selected in the brief, or its agent has no finished run."}</Empty> : (
                  <ul className="space-y-2.5">{d.local.locations.slice(0, 10).map((l) => (
                    <li key={l.location}><div className="mb-1 flex items-baseline justify-between text-sm"><span className="font-medium">{l.location}{!l.has_page && <Badge variant="warning" className="ml-1.5">no page</Badge>}</span><span className="tabular"><b>{l.score == null ? "—" : fmt(l.score)}</b><span className="ml-2 text-xs text-muted-foreground">rank {l.avg_rank == null ? "—" : fmt(l.avg_rank, 1)} · ★ {l.rating == null ? "—" : fmt(l.rating, 1)}</span></span></div>
                      <Progress value={l.score ?? 0} color={(l.score ?? 0) >= (d.local.category_avg ?? 0) ? "var(--c5)" : "var(--c4)"} /></li>))}</ul>
                )}
              </Section>
            </div>

            {/* 7. SEO to Sales */}
            <Section id="sales" icon={ShoppingCart} title="SEO to Sales" color="var(--c2)" desc={d.sales.value_basis ? `Conversions, leads and revenue by cluster and landing page. Value basis: ${d.sales.value_basis}.` : "Conversions, leads and revenue by cluster and landing page."}>
              {!d.sales.table.length ? <Empty>{d.sales.available ? "The SEO to Sales agent found no rows to show." : "The SEO to Sales agent has no finished run."}</Empty> : (
                <div className="max-h-96 overflow-auto rounded-xl border scrollbar-thin">
                  <table className="w-full min-w-[720px] text-sm">
                    <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Cluster</th><th className="px-3">Landing page</th><th className="px-3 text-right">Clicks</th><th className="px-3 text-right">Sessions</th><th className="px-3 text-right">Key events</th><th className="px-3 text-right">CVR</th><th className="px-3 text-right">Leads</th><th className="px-3 text-right">Revenue</th></tr></thead>
                    <tbody>{d.sales.table.map((r, i) => (<tr key={i} className="border-b last:border-0 hover:bg-muted/40"><td className="px-3 py-2 font-medium">{r.cluster}</td><td className="max-w-[260px] truncate px-3 text-muted-foreground">{r.landing_page}</td><td className="px-3 text-right tabular">{n0(r.clicks)}</td><td className="px-3 text-right tabular">{n0(r.sessions)}</td><td className="px-3 text-right tabular">{n0(r.key_events)}</td><td className="px-3 text-right tabular">{pct(r.cvr, 2)}</td><td className="px-3 text-right tabular">{n0(r.leads)}</td><td className="px-3 text-right tabular">{n0(r.revenue)}</td></tr>))}</tbody>
                  </table>
                </div>
              )}
              {d.sales.limits.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Limits: {d.sales.limits.join(" · ")}</p>}
            </Section>

            {/* 8. Work plan + ML */}
            <div className="grid gap-6 xl:grid-cols-2">
              <Section id="work" icon={ListChecks} title="Work plan progress" color="var(--m-plan)" right={<Button asChild size="sm" variant="outline"><Link href={withC("/plan")}>Open the plan</Link></Button>}>
                {!wp.total ? <Empty>There is no work plan yet.</Empty> : (
                  <div className="space-y-4">
                    <div><div className="mb-1.5 flex items-baseline justify-between text-sm"><span><b className="font-display text-2xl tabular">{wp.done}</b> of {wp.total} done · {wp.doing} in progress</span><span className="text-xs text-muted-foreground tabular">{fmt(wp.hours_done, 1)} of {fmt(wp.hours_total, 1)} h</span></div><Progress value={(wp.done / wp.total) * 100} color="var(--m-plan)" className="h-3" /></div>
                    <ul className="space-y-2">{wp.by_workstream.map((w) => (<li key={w.workstream} className="text-sm"><div className="mb-1 flex justify-between"><span className="flex items-center gap-2"><span className="size-2.5 rounded-full" style={{ background: WS[w.workstream]?.color }} />{WS[w.workstream]?.label ?? w.workstream}</span><span className="text-xs text-muted-foreground tabular">{w.done}/{w.total}{w.doing ? ` · ${w.doing} doing` : ""}</span></div><Progress value={w.total ? (w.done / w.total) * 100 : 0} color={WS[w.workstream]?.color} /></li>))}</ul>
                    {wp.recent_done.length > 0 && (
                      <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Finished recently, and what followed</p>
                        <ul className="space-y-2 text-sm">{wp.recent_done.slice(0, 6).map((r) => (<li key={r.id} className="rounded-xl border p-3"><p className="font-medium">{r.title}</p><p className="mt-0.5 text-xs text-muted-foreground">done {ago(r.done_at)} · {r.clicks_after_14d != null ? <>clicks on the page: <b className="tabular">{n0(r.clicks_before_14d)}</b> → <b className="tabular">{n0(r.clicks_after_14d)}</b> · </> : null}{r.after_note}</p></li>))}</ul></div>
                    )}
                  </div>
                )}
              </Section>
              <Section id="ml" icon={BrainCircuit} title="Machine learning" color="var(--c1)" desc="Measured error on data the models had not seen — not a target. Two models: keyword win probability and the organic forecast.">
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border p-4">
                      <p className="flex items-center justify-between text-sm font-semibold">Organic forecast <Badge variant={fm?.status === "ready" ? "success" : "warning"}>{fm?.status?.replace(/_/g, " ") ?? "not run"}</Badge></p>
                      {fm?.status === "ready" ? (<><p className="mt-2 font-display text-3xl font-bold tabular">{pct(mNum(fm.metrics, "mape"))}</p><p className="text-xs text-muted-foreground">error on hold-out 30-day sums ({mNum(fm.metrics, "blocks") ?? 0} blocks, {mNum(fm.metrics, "folds") ?? 0} time-based folds) · carrying the last 28 days forward: {pct(mNum(fm.metrics, "naive_mape"))} · range ±{pct(mNum(fm.metrics, "band_pct"))}</p></>)
                        : <p className="mt-2 text-xs text-muted-foreground">{fm?.error ?? "The forecast agent has no finished run."}</p>}
                      {fm && <p className="mt-2 text-[11px] text-muted-foreground">{fm.algo} · trained {ago(fm.created_at)}</p>}
                    </div>
                    <div className="rounded-2xl border p-4">
                      <p className="flex items-center justify-between text-sm font-semibold">Keyword win probability <Badge variant={(wm?.status ?? d.ml.win_probability?.status) === "ready" ? "success" : "warning"}>{(wm?.status ?? d.ml.win_probability?.status ?? "not run").replace(/_/g, " ")}</Badge></p>
                      {(() => { const m = wm?.metrics ?? d.ml.win_probability?.metrics ?? null; const keys = m ? Object.entries(m).filter(([, v]) => typeof v === "number").slice(0, 6) : []; return keys.length ? <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">{keys.map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt><dd className="font-semibold tabular">{fmt(v as number, (v as number) <= 1 ? 3 : 0)}</dd></div>)}</dl> : <p className="mt-2 text-xs text-muted-foreground">No measured metrics are stored for this model yet.</p>; })()}
                    </div>
                  </div>
                  {d.ml.forecast_vs_actual.length > 0 ? (
                    <div><p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Forecast vs actual — {(d.ml.primary_series ?? "clicks").replace(/_/g, " ")}</p><TrackerChart months={d.ml.forecast_vs_actual} />
                      <p className="mt-1 text-xs text-muted-foreground">{(() => { const done = d.ml.forecast_vs_actual.filter((m) => m.complete && m.actual != null && m.low != null && m.high != null); const inside = done.filter((m) => (m.actual as number) >= (m.low as number) && (m.actual as number) <= (m.high as number)).length; return done.length ? `${inside} of ${done.length} finished month(s) landed inside the forecast range.` : "No campaign month has finished yet, so there is no completed month to score the forecast on."; })()}</p></div>
                  ) : <Empty>No forecast is stored for this campaign.</Empty>}
                </div>
              </Section>
            </div>

            {/* 9. Freshness */}
            <Section id="freshness" icon={Database} title="Data freshness" color="var(--c8)" desc="How recent each source is, and how often it is refreshed.">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead><tr className="border-b text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="py-2 pr-3">Source</th><th className="px-3">Newest data</th><th className="px-3">Last read</th><th className="px-3">Refreshed</th><th className="px-3">Note</th></tr></thead>
                  <tbody>{d.freshness.map((f) => (<tr key={f.source} className="border-b last:border-0 align-top"><td className="py-2.5 pr-3 font-medium">{f.source}</td><td className="px-3 whitespace-nowrap tabular">{f.latest ? (/^\d{4}-\d{2}-\d{2}$/.test(f.latest) ? f.latest : ago(f.latest)) : <span className="text-muted-foreground">no data</span>}</td><td className="px-3 whitespace-nowrap text-muted-foreground">{f.checked_at ? ago(f.checked_at) : "—"}</td><td className="px-3 whitespace-nowrap">{f.every}</td><td className="px-3 text-xs text-muted-foreground">{f.note}</td></tr>))}</tbody>
                </table>
              </div>
              <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" />{d.live ? "The paid daily position check runs while the campaign is live." : "The paid daily position check (DataForSEO) is off until the campaign is live."} Share of voice, backlinks and AI visibility are recomputed from stored rows and re-pulled only when their agents are re-run.{d.log[0] ? ` Last scheduler note: ${d.log[0].msg} (${ago(d.log[0].at)}).` : ""}</p>
            </Section>
            <p className="pb-4 text-center text-xs text-muted-foreground"><Gauge className="mr-1 inline size-3.5" />Read {ago(d.as_of)} · this page re-reads every minute · the app only recommends and has changed nothing on the site.</p>
          </div>
        );
      }}</Async>
    </>
  );
}
