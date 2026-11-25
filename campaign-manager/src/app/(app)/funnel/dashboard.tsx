"use client";
/** The /funnel dashboard body — pure presentation of one stored report snapshot (no data fetching here). */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, CalendarClock, Clock, Database, Filter, Gauge, History, Layers, Lightbulb, Plug, RefreshCw, Search, Target, TrendingUp } from "lucide-react";
import type { ApiClientError } from "@/lib/api";
import { ago, cn, dateTime, until } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import {
  ActivationPlan, BasisTag, Breakdowns, BucketMap, FillPanel, FunnelVisual, HourHeat, InsightList, KpiTiles, LandingPages, NarrativeCard, SearchPanel, SectionTitle,
  SnapshotHistory, TrendTable,
} from "@/components/agents/firstparty";
import type { Analysis, FunnelPayload, HistoryPoint } from "@/server/firstparty/types";

function useNow(ms = 30_000) {
  const [, set] = React.useState(0);
  React.useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

export function PageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading the funnel">
      <Skeleton className="h-28 rounded-2xl" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}</div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]"><Skeleton className="h-[520px] rounded-2xl" /><Skeleton className="h-[520px] rounded-2xl" /></div>
      <Skeleton className="h-[440px] rounded-2xl" />
    </div>
  );
}

function StatusHero({ p, onRefresh, busy }: { p: FunnelPayload; onRefresh: () => void; busy: boolean }) {
  useNow();
  const a = p.snapshot;
  const live = p.campaign.running;
  const stat = (icon: React.ReactNode, label: string, value: React.ReactNode, tip?: string) => (
    <Tip content={tip ?? label}>
      <div className="min-w-0 cursor-help rounded-xl bg-white/12 px-3.5 py-2.5 backdrop-blur">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/75">{icon}{label}</p>
        <p className="mt-0.5 truncate font-display text-base font-bold text-white">{value}</p>
      </div>
    </Tip>
  );
  return (
    <div className="hero-gradient relative overflow-hidden rounded-3xl p-5 text-white shadow-lg shadow-violet-500/15 sm:p-6 animate-fade-up">
      <div className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-white/10 blur-3xl" />
      <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-bold">
              <span className={cn("size-2 rounded-full", live ? "bg-emerald-300 pulse-dot" : "bg-white/50")} />
              {busy || p.refreshing ? "Analysing now…" : live ? "Live — analysed every hour" : "Campaign not running — analysed on demand"}
            </span>
            {p.campaign.is_demo && <Tip content="Voltra Motors is a synthetic brand. Its GA4 and Search Console rows are generated (source = demo) and run through the real pipeline."><span className="cursor-help rounded-full bg-black/20 px-3 py-1 text-xs font-bold">Demo data</span></Tip>}
            {a?.window && <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold">{a.window.label} · {a.window.from} → {a.window.to}</span>}
          </div>
          <h2 className="mt-3 font-display text-xl font-bold leading-snug sm:text-2xl">{a?.narrative?.headline ?? `${p.campaign.brand} — first-party audience funnel`}</h2>
          {a?.sources && (
            <p className="mt-1 text-sm text-white/80">
              GA4 {a.sources.ga4 ? `to ${a.sources.ga4_latest}${a.sources.latest_hour != null ? `, ${String(a.sources.latest_hour).padStart(2, "0")}:00 hour` : ""} (${a.sources.hourly ? "hourly grain" : "daily grain"})` : "not connected"} · Search Console {a.sources.gsc ? `to ${a.sources.gsc_latest}` : "not connected"}
            </p>
          )}
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:w-[30rem]">
          {stat(<Gauge className="size-3.5" />, "Last analysed", p.analysed_at ? ago(p.analysed_at) : "never", p.analysed_at ? `Hourly analysis last ran ${dateTime(p.analysed_at)}` : "No analysis has run yet")}
          {stat(<Clock className="size-3.5" />, "Dashboard updated", p.report_at ? ago(p.report_at) : "never", p.report_at ? `This page shows the report snapshot stored ${dateTime(p.report_at)}` : undefined)}
          {stat(<CalendarClock className="size-3.5" />, "Next refresh", live ? (p.next_report_at ? until(p.next_report_at).replace(/^(.*) overdue$/, "due now") : "on the next hour") : "not scheduled",
            live ? "Expected: the dashboard snapshot is rewritten every 2 hours while the campaign runs; the analysis itself runs hourly." : "The scheduler only runs for campaigns inside their start–end dates. Use Refresh now.")}
        </div>
      </div>
      <div className="relative mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={onRefresh} loading={busy} className="bg-white text-violet-700 shadow-none hover:bg-white/90"><RefreshCw /> Refresh now</Button>
        <span className="text-xs text-white/75">Pulls the last 3 days of GA4 and Search Console, re-runs the pandas analysis and rewrites this dashboard.</span>
      </div>
    </div>
  );
}

export function NothingConnected({ p, onRefresh, busy }: { p: FunnelPayload; onRefresh: () => void; busy: boolean }) {
  const hasRows = p.rows.ga4 + p.rows.gsc > 0;
  return (
    <div className="mesh rounded-3xl border p-2">
      <EmptyState className="border-0 py-16" icon={Plug}
        title={p.campaign.is_demo ? "The demo brand has no first-party rows yet" : hasRows ? "No usable first-party rows for this campaign" : "GA4 and Search Console are not connected"}
        body={<>
          {p.snapshot?.reason ?? "This dashboard is built only from GA4 and Search Console rows stored for this brand. There are none, so there is no funnel to show — nothing is estimated in its place."}
          {!p.campaign.is_demo && <span className="mt-2 block">Connect the GA4 property and the Search Console site, pull data, then come back: the funnel, audience buckets and activation plan are computed from those rows.</span>}
        </>}
        action={<div className="flex flex-wrap justify-center gap-2">
          {!p.campaign.is_demo && <Button asChild variant="brand"><Link href={`/connect?c=${p.campaign.id}`}><Plug /> Connect GA4 &amp; Search Console</Link></Button>}
          <Button variant="outline" onClick={onRefresh} loading={busy}><RefreshCw /> Check again</Button>
        </div>} />
    </div>
  );
}

export function Dashboard({ p, a, history, onRefresh, busy }: { p: FunnelPayload; a: Analysis; history: { data: { points: HistoryPoint[] } | null; error: ApiClientError | null; loading: boolean; reload: () => void }; onRefresh: () => void; busy: boolean }) {
  const drops = a.rate_drops?.drops ?? [];
  return (
    <div className="space-y-5">
      <StatusHero p={p} onRefresh={onRefresh} busy={busy} />

      {drops.length > 0 && (
        <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-4 animate-fade-up">
          <p className="flex items-center gap-2 text-sm font-bold text-rose-700 dark:text-rose-300"><AlertTriangle className="size-4" /> Sharp drop in a stage rate</p>
          <ul className="mt-1.5 space-y-1 text-sm">{drops.slice(0, 3).map((d, i) => <li key={i}>{d.text}</li>)}</ul>
          <p className="mt-1.5 text-[11px] text-muted-foreground">Basis: {a.rate_drops?.basis}. Flagged only when the fall is ≥ 30%, statistically clear (z ≤ −2.58) and the sample is not small.</p>
        </div>
      )}

      {a.sources && (!a.sources.ga4 || !a.sources.gsc) && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          <Plug className="size-4 text-amber-600" />
          <span className="min-w-0 flex-1">{!a.sources.ga4 ? "GA4 is not connected — sessions, leads, audience buckets and the activation plan are empty." : "Search Console is not connected — the top of the funnel (impressions → clicks) and the brand / non-brand split are empty."}</span>
          <Button asChild size="sm" variant="outline"><Link href={`/connect?c=${p.campaign.id}`}>Connect</Link></Button>
        </div>
      )}

      <KpiTiles kpis={a.kpis ?? []} trendDays={a.trend?.days} />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden">
          <CardHeader>
            <SectionTitle icon={Filter} title="Audience funnel" sub={<>{a.window?.label} · {a.window?.days} days{a.window?.includes_partial_day ? " · today is still filling" : ""}</>} right={<BasisTag basis="observed" />} />
          </CardHeader>
          <CardContent><FunnelVisual funnel={a.funnel} leakTo={a.leak?.to} /></CardContent>
        </Card>
        <div className="space-y-4">
          <NarrativeCard narrative={a.narrative} />
          {a.leak && (
            <Card>
              <CardHeader><SectionTitle icon={TrendingUp} color="var(--c7)" title="Where it leaks" sub={a.leak.text} /></CardHeader>
              <CardContent>
                {a.leak.worst_segments?.length ? (
                  <ul className="space-y-2">
                    {a.leak.worst_segments.map((w) => (
                      <li key={w.dim + w.segment} className="rounded-xl border p-3 text-sm">
                        <p className="font-semibold"><span className="text-muted-foreground">{w.dim.replace("_", " ")}</span> · {w.segment}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">{w.arithmetic}</p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">No segment is below the site average at this step by a statistically clear margin.</p>}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <Card>
        <CardHeader>
          <SectionTitle icon={Layers} color="var(--c1)" title="Audience buckets — area is proportional to real size"
            sub="Each bucket is counted from stored aggregate rows over its stated window. GA4 exports are not user-level, so a size is sessions or events unless it says otherwise. Hover or tap for the definition." />
        </CardHeader>
        <CardContent><BucketMap buckets={a.buckets} note={a.bucket_note} /></CardContent>
      </Card>

      <Card>
        <CardHeader>
          <SectionTitle icon={Target} color="var(--c5)" title="Activate now — who, where, and what to expect"
            sub="Ordered by expected leads in 30 days. Each range = bucket size × an assumed share × the brand's own measured rate (95% interval) — a projection, with the arithmetic on every card."
            right={<Badge variant="warning">Projections</Badge>} />
        </CardHeader>
        <CardContent><ActivationPlan activation={a.activation} currency={p.campaign.currency} /></CardContent>
      </Card>

      {a.insights.length > 0 && (
        <Card>
          <CardHeader><SectionTitle icon={Lightbulb} color="var(--c4)" title="What the data says" sub="Computed findings, strongest first. Differences are marked when they are not statistically clear." /></CardHeader>
          <CardContent><InsightList insights={a.insights} /></CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader><SectionTitle icon={BarChart3} color="var(--c2)" title="The funnel by segment" sub={a.breakdowns ? `Last 30 days (${a.breakdowns.window.from} → ${a.breakdowns.window.to}) so every segment has volume to read.` : undefined} /></CardHeader>
          <CardContent><Breakdowns breakdowns={a.breakdowns} /></CardContent>
        </Card>
        <Card>
          <CardHeader><SectionTitle icon={Database} color="var(--c3)" title="Landing pages" sub="Leaders and laggards on a volume-weighted lead rate." /></CardHeader>
          <CardContent><LandingPages lp={a.landing_pages} /></CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><SectionTitle icon={Clock} color="var(--c1)" title="Hour of day × day of week" sub="When the audience arrives, and when it converts." /></CardHeader>
          <CardContent><HourHeat heatmap={a.heatmap} /></CardContent>
        </Card>
        <Card>
          <CardHeader><SectionTitle icon={TrendingUp} color="var(--c6)" title="Against the previous period" sub="Whole weeks on both sides; small samples are flagged, not hidden." /></CardHeader>
          <CardContent><TrendTable trend={a.trend} /></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><SectionTitle icon={Search} color="var(--c3)" title="Search demand — brand vs non-brand" sub="Search Console clicks by day, split on the brand name." /></CardHeader>
        <CardContent><SearchPanel search={a.search} /></CardContent>
      </Card>

      <Card>
        <CardHeader><SectionTitle icon={TrendingUp} color="var(--c5)" title="The funnel filling up" sub="Cumulative volume through the window, from the stored rows." /></CardHeader>
        <CardContent><FillPanel fill={a.fill} windowLabel={a.window?.label} /></CardContent>
      </Card>

      <Card>
        <CardHeader><SectionTitle icon={History} color="var(--c6)" title="Snapshot history" sub="What each hourly analysis and 2-hourly dashboard refresh recorded — the last 14 days are kept." /></CardHeader>
        <CardContent>
          {history.loading && !history.data ? <Skeleton className="h-40" /> : history.error && !history.data ? <ErrorState error={history.error} onRetry={history.reload} compact /> : <SnapshotHistory points={history.data?.points ?? []} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><SectionTitle icon={Database} color="var(--muted-foreground)" title="How to read these numbers" /></CardHeader>
        <CardContent>
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li className="flex items-start gap-2"><BasisTag basis="observed" className="mt-0.5 shrink-0" /><span>Summed from stored GA4 / Search Console rows.</span></li>
            <li className="flex items-start gap-2"><BasisTag basis="estimated" className="mt-0.5 shrink-0" /><span>Derived from aggregates with a stated approximation, or a projection.</span></li>
            <li className="flex items-start gap-2"><BasisTag basis="assumed" className="mt-0.5 shrink-0" /><span>A planning range the data cannot supply{a.assumptions?.return_share ? `: ${Math.round(a.assumptions.return_share.low * 100)}–${Math.round(a.assumptions.return_share.high * 100)}% of a remarketing list returns in 30 days; an ad shows on ${Math.round((a.assumptions.paid_capture?.low ?? 0) * 100)}–${Math.round((a.assumptions.paid_capture?.high ?? 0) * 100)}% of unclicked non-brand impressions; ${Math.round((a.assumptions.geo_uplift?.low ?? 0) * 100)}–${Math.round((a.assumptions.geo_uplift?.high ?? 0) * 100)}% more sessions can be bought in a city.` : "."}</span></li>
            <li>The list an ad platform actually builds is smaller than a GA4 count (consent, cookie loss, sign-in match), and each platform has a minimum list size.</li>
            {(a.notes ?? []).map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
