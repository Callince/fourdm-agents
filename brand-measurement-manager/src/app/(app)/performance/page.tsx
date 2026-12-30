"use client";
import * as React from "react";
import Link from "next/link";
import { Activity, BadgeIndianRupee, CalendarClock, Eye, Layers, MousePointerClick, Percent, Search, Target, TrendingDown, TrendingUp, Users, Wallet, Telescope, ArrowRight } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { BarList, Chart, Donut } from "@/components/ui/charts";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { NoCampaign } from "@/lib/campaign";
import { MeasureBar, periodLabel, useMeasure, type MeasureState } from "@/lib/period";
import { STAGES, ratio } from "@/lib/measure";
import { cn, ink } from "@/lib/utils";
import { dayLabel, platformLabel, type CampaignRow, type KpiKey, type MetricUnit, type PerfSummary } from "@/components/measure/perf/shared";
import { DeltaChip, FoldRows, Method, PlatformChip, Segmented, SortTH, show, showPacing, useSort } from "@/components/measure/perf/ui";
import { useIsClient } from "@/components/shell/app-shell";
import { KpiTile } from "@/components/measure/card";
import { CampaignDrawer } from "@/components/measure/perf/campaign-drawer";

const ACCENT = "var(--m-builder)";
const stage = (k: string) => STAGES.find((s) => s.key === k);
const stageLabel = (k: string) => stage(k)?.label ?? (k ? k : "Not classified");
function StageTag({ k }: { k: string }) {
  const c = stage(k)?.color ?? "var(--c8)";
  return <span className="ink inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold" style={ink(c, { background: `color-mix(in oklab, ${c} 12%, transparent)` })}>{stageLabel(k)}</span>;
}
type Series = "spend" | "impressions" | "clicks" | "conversions";

export default function PerformancePage() {
  const m = useMeasure();
  const state = useApi<PerfSummary>(m.withP("/api/measure/perf/summary"));
  const [sel, setSel] = React.useState<{ platform: string; campaign: string } | null>(null);
  const header = (
    <PageHeader icon={Wallet} accent={ACCENT} title="Campaigns & spend"
      description="Every campaign that ran, where the money went and what it bought — for the period you pick, against a comparison period."
      actions={<MeasureBar m={m} />} />
  );
  if (!m.loading && !m.campaign) return <>{header}<NoCampaign what="campaign measurement" /></>;
  return (
    <div>
      {header}
      <Async state={state} loading={<LoadingBlock rows={10} />}>{(d) => <Body d={d} m={m} onOpen={setSel} />}</Async>
      <CampaignDrawer m={m} sel={sel} onClose={() => setSel(null)} />
    </div>
  );
}

function Body({ d, m, onOpen }: { d: PerfSummary; m: MeasureState; onOpen: (c: { platform: string; campaign: string }) => void }) {
  const client = useIsClient();
  const cur = d.currency, k = d.kpis;
  const [series, setSeries] = React.useState<Series>("spend");
  const unit = cur === "INR" ? "₹" : "";
  if (!d.coverage.days_with_data) {
    return (
      <div className="space-y-4">
        <EmptyState icon={CalendarClock} title="No paid delivery in this period" body={d.gaps[0] ?? "Nothing is stored for these dates."}
          action={client ? undefined : <Button asChild variant="outline"><Link href={m.href("/builder")}>Open Refresh data</Link></Button>} />
        <Method method={d.method} gaps={d.gaps} />
      </div>
    );
  }
  const hasCmp = d.compare_daily.length > 0;
  const chart = d.daily.map((x, i) => ({ label: dayLabel(x.date, false), now: x[series], ...(hasCmp ? { prev: d.compare_daily[i]?.[series] ?? null } : {}) }));
  const reachRange = k.reach.basis === "estimated" && k.reach.high != null && k.reach.high !== k.reach.now ? `at least · up to ${show(k.reach.high, "int", cur, true)}` : undefined;
  const C = d.campaigns_run;
  return (
    <div className="space-y-5">
      {/* KPI tiles: a missing figure is null, so the card rule applies (hidden for clients, a waiting card for staff) */}
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
        {([
          ["spend", "Spend", "money", BadgeIndianRupee, "var(--c1)", { good: "none", spark: d.daily.map((x) => x.spend) }],
          ["reach", "Reach", "int", Users, "var(--c2)", { basis: k.reach.basis, note: k.reach.note, range: reachRange, missing: { reason: "Not reported for these dates" } }],
          ["impressions", "Impressions", "int", Eye, "var(--c3)", { spark: d.daily.map((x) => x.impressions) }],
          ["clicks", "Clicks", "int", MousePointerClick, "var(--c4)", { spark: d.daily.map((x) => x.clicks) }],
          ["ctr", "CTR", "pct", Percent, "var(--c5)", { spark: d.daily.map((x) => ratio(x.clicks, x.impressions)) }],
          ["conversions", "Conversions", "int", Target, "var(--c6)", { spark: d.daily.map((x) => x.conversions) }],
          ["cpa", "Cost per conversion", "money", TrendingDown, "var(--c7)", { good: "down", spark: d.daily.map((x) => ratio(x.spend, x.conversions)) }],
          ["roas", "ROAS", "x", TrendingUp, "var(--c8)", { missing: { reason: "No revenue recorded by the platforms" } }],
        ] as [KpiKey, string, MetricUnit, typeof Users, string, Partial<React.ComponentProps<typeof KpiTile>>][]).map(([key, label, unit, icon, color, rest]) => {
          const v = k[key], short = key !== "cpa";
          return <KpiTile key={key} label={label} icon={icon} color={color} opens={{ m, k: `perf.${key}` }} value={v.now == null ? null : show(v.now, unit, cur, short)}
            was={v.before == null ? null : show(v.before, unit, cur, short)} delta={key === "reach" && v.basis !== "observed" ? undefined : v} {...rest} />;
        })}
      </div>

      {/* Campaigns run + pacing */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className={cn(!showPacing(d.pacing, client) && "lg:col-span-3")}>
          <CardHeader><CardTitle>Campaigns run</CardTitle><CardDescription>{periodLabel(d.period)}</CardDescription></CardHeader>
          <CardContent>
            <p className="ink font-display text-4xl font-bold tabular" style={ink(ACCENT)}>{C.count}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge variant="success">{C.active_now} live at the end</Badge>
              {C.started_in_period > 0 && <Badge variant="info">{C.started_in_period} started</Badge>}
              {C.ended_in_period > 0 && <Badge variant="muted">{C.ended_in_period} stopped</Badge>}
            </div>
            <p className="mt-3 text-sm text-muted-foreground">Across {d.platforms.length} {d.platforms.length === 1 ? "platform" : "platforms"} and {d.mediums.length} {d.mediums.length === 1 ? "medium" : "mediums"}.
              {k.sessions.now != null && <> They brought {show(k.sessions.now, "int")} GA4 sessions ({show(k.engaged_rate.now, "pct")} engaged).</>}</p>
          </CardContent>
        </Card>
        {showPacing(d.pacing, client) && <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Budget pacing</CardTitle><CardDescription>{d.pacing.window ? `Measurement window ${periodLabel(d.pacing.window)}` : "The brief has no measurement window"}</CardDescription></CardHeader>
          <CardContent>
            {d.pacing.planned == null || d.pacing.pct == null ? (
              <p className="text-sm text-muted-foreground">{d.pacing.note} <Link className="font-semibold text-primary underline-offset-2 hover:underline" href={m.href("/brief")}>Open the brief</Link></p>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-display text-2xl font-bold tabular">{show(d.pacing.spent, "money", cur, true)} <span className="text-sm font-medium text-muted-foreground">of {show(d.pacing.planned, "money", cur, true)} planned</span></p>
                  <Pace pct={d.pacing.pct} expected={d.pacing.expected_pct} />
                </div>
                <div className="relative mt-3 h-4 rounded-full bg-muted" role="img" aria-label={`${show(d.pacing.pct, "pct")} of the budget spent, ${show(d.pacing.expected_pct, "pct")} of the window elapsed`}>
                  <div className="h-full rounded-full" style={{ width: `${Math.min(100, d.pacing.pct * 100)}%`, background: `linear-gradient(90deg, var(--c1), ${ACCENT})` }} />
                  {d.pacing.expected_pct != null && <div className="absolute -top-1 h-6 w-0.5 rounded bg-foreground" style={{ left: `${Math.min(100, d.pacing.expected_pct * 100)}%` }} title="Time elapsed" />}
                </div>
                <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span><span className="font-semibold text-foreground tabular">{show(d.pacing.pct, "pct")}</span> of the budget spent</span>
                  <span><span className="inline-block h-3 w-0.5 translate-y-0.5 rounded bg-foreground" /> <span className="font-semibold text-foreground tabular">{show(d.pacing.expected_pct, "pct")}</span> of the window elapsed</span>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{d.pacing.note}{d.pacing.pct > 1 ? " Spend is over the planned budget." : ""}</p>
              </>
            )}
          </CardContent>
        </Card>}
      </div>

      {/* Over time */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <div><CardTitle>Over time</CardTitle><CardDescription>{hasCmp && d.compare ? `Day by day against ${periodLabel(d.compare)}, lined up from the first day` : "Day by day"}</CardDescription></div>
          <Segmented label="Series" value={series} onChange={setSeries} options={[{ key: "spend", label: "Spend" }, { key: "impressions", label: "Impressions" }, { key: "clicks", label: "Clicks" }, { key: "conversions", label: "Conversions" }]} />
        </CardHeader>
        <CardContent>
          <Chart spec={{ type: hasCmp ? "line" : "area", data: chart, series: [{ key: "now", label: "This period", color: ACCENT }, ...(hasCmp ? [{ key: "prev", label: "Comparison period", color: "var(--muted-foreground)" }] : [])], unit: series === "spend" ? (unit as "₹" | "") : "", height: 260 }} />
        </CardContent>
      </Card>

      {/* Platform + medium */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <CardHeader><CardTitle>Spend by platform</CardTitle><CardDescription>Share, efficiency and change against the comparison period</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <Donut data={d.platforms.map((p) => ({ label: p.label, value: p.spend }))} unit={unit} height={180} />
            <div className="rounded-xl border">
              <Table>
                <THead><TR><TH>Platform</TH><TH className="text-right">Spend</TH><TH className="text-right">Share</TH><TH className="text-right">CPM</TH><TH className="text-right">CTR</TH><TH className="text-right">Cost / conv.</TH><TH className="text-right">Spend change</TH></TR></THead>
                <TBody>{d.platforms.map((p) => (
                  <TR key={p.key}>
                    <TD><PlatformChip platform={p.key} /></TD>
                    <TD className="text-right tabular font-semibold">{show(p.spend, "money", cur, true)}</TD><TD className="text-right tabular">{show(p.spend_share, "pct")}</TD>
                    <TD className="text-right tabular">{show(p.cpm, "money", cur)}</TD>
                    <TD className="text-right tabular">{show(p.ctr, "pct")} <DeltaChip d={p.d.ctr} compactText className="ml-1" /></TD>
                    <TD className="text-right tabular">{show(p.cpa, "money", cur)} <DeltaChip d={p.d.cpa} good="down" compactText className="ml-1" /></TD>
                    <TD className="text-right"><DeltaChip d={p.d.spend} good="none" compactText /></TD>
                  </TR>))}</TBody>
              </Table>
            </div>
          </CardContent>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader><CardTitle>Spend by medium</CardTitle><CardDescription>Where the ads appeared</CardDescription></CardHeader>
          <CardContent>
            {d.mediums.length ? (
              <FoldRows rows={d.mediums.slice(0, 12)} measure={(x) => x.spend}>
                {(rows) => <BarList color="var(--c3)" unit={unit} items={rows.map((x) => ({ label: x.label, value: x.spend, sub: `${show(x.spend_share, "pct")} of spend · CTR ${show(x.ctr, "pct")} · ${show(x.cpa, "money", cur)} per conversion` }))} />}
              </FoldRows>
            )
              : <EmptyState title="No medium breakdown" body="The platforms' breakdown rows hold no medium for these campaigns." />}
          </CardContent>
        </Card>
      </div>

      {/* Funnel stage split */}
      <Card>
        <CardHeader><CardTitle>Funnel-stage split by platform</CardTitle><CardDescription>How each platform's spend divides between awareness, consideration, conversion and retargeting</CardDescription></CardHeader>
        <CardContent>
          <Chart spec={{ type: "stacked", x: "label", unit: unit as "₹" | "", height: 220,
            // A platform with nothing in any stage (a feed that sent no spend) is an empty column: left out.
            data: d.stage_split.rows.filter((r) => d.stage_split.stages.some((s) => r.by[s])).map((r) => ({ label: r.label, ...Object.fromEntries(d.stage_split.stages.map((s) => [s || "none", r.by[s] ?? 0])) })),
            series: d.stage_split.stages.map((s) => ({ key: s || "none", label: stageLabel(s), color: stage(s)?.color ?? "var(--c8)" })) }} />
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {d.stage_split.stages.map((s) => { const t = d.stage_split.rows.reduce((a, r) => a + (r.by[s] ?? 0), 0), all = d.stage_split.rows.reduce((a, r) => a + r.total, 0); return <span key={s}><StageTag k={s} /> <span className="tabular font-semibold text-foreground">{show(all ? t / all : null, "pct")}</span> of spend</span>; })}
          </div>
        </CardContent>
      </Card>

      <CampaignTable rows={d.campaigns} cur={cur} onOpen={onOpen} />

      {/* Trend, unusual days, movers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Trend and unusual days</CardTitle><CardDescription>Direction inside the period, and days that the trend and the weekday pattern do not explain</CardDescription></CardHeader>
          <CardContent>
            {!d.trend ? <p className="text-sm text-muted-foreground">The trend statistics are not available for this period.</p> : (
              <ul className="divide-y">
                {d.trend.metrics.map((t) => (
                  <li key={t.metric} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{t.label}</span>
                      {t.direction === "thin" ? <Badge variant="muted">Too little data ({t.n} of {d.trend!.min_days} days)</Badge>
                        : t.direction === "flat" ? <Badge variant="outline">No clear direction</Badge>
                        : <Badge variant={(t.direction === "up") === (t.metric !== "cpa") ? (t.metric === "spend" ? "info" : "success") : (t.metric === "spend" ? "info" : "danger")}>{t.direction === "up" ? <TrendingUp /> : <TrendingDown />}Trending {t.direction}{t.change != null ? ` ${t.change > 0 ? "+" : ""}${(t.change * 100).toFixed(0)}%` : ""}</Badge>}
                    </div>
                    {t.anomalies.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                        {t.anomalies.slice(0, 3).map((a) => {
                          const u = t.metric === "spend" || t.metric === "cpa" ? "money" : t.metric === "ctr" ? "pct" : "int";
                          return <li key={a.date}><span className="font-semibold text-foreground">{dayLabel(a.date)}</span>: {show(a.value, u, cur)} against an expected {show(a.expected, u, cur)} ({a.direction === "high" ? "unusually high" : "unusually low"})</li>;
                        })}
                        {t.anomalies.length > 3 && <li>and {t.anomalies.length - 3} more unusual {t.anomalies.length - 3 === 1 ? "day" : "days"}</li>}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Biggest movers</CardTitle><CardDescription>The largest changes against the comparison period{d.concentration?.effective_n != null ? ` · spend behaves like ${d.concentration.effective_n.toFixed(1)} equal campaigns` : ""}</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            {!d.movers.spend.length && !d.movers.cpa.length ? <p className="text-sm text-muted-foreground">No comparison period is available, so there are no movers to show.</p> : (
              <>
                <Movers title="Spend" rows={d.movers.spend} cur={cur} good="none" onOpen={onOpen} />
                <Movers title="Cost per conversion" rows={d.movers.cpa} cur={cur} good="down" onOpen={onOpen} />
              </>
            )}
            {d.concentration && d.concentration.top3_share != null && d.concentration.n >= 3 && (
              <p className="text-xs text-muted-foreground"><Layers className="mr-1 inline size-3.5" />The three largest campaigns take <span className="font-semibold text-foreground tabular">{show(d.concentration.top3_share, "pct")}</span> of spend
                ({d.concentration.level === "concentrated" ? "concentrated" : d.concentration.level === "moderate" ? "moderately concentrated" : "well spread"}).</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-4">
        <div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--m-keywords) 14%, transparent)" }}><Telescope className="size-5" style={{ color: "var(--m-keywords)" }} /></span>
          <div><p className="font-display font-semibold">Look at it any other way</p><p className="text-sm text-muted-foreground">Group by audience, creative, narrative, device, week — and cross any two.</p></div></div>
        <Button asChild variant="outline"><Link href={m.href("/explorer")}>Open the explorer <ArrowRight /></Link></Button>
      </div>

      <Method method={d.method} gaps={d.gaps} />
    </div>
  );
}

function Pace({ pct, expected }: { pct: number; expected: number | null }) {
  if (expected == null) return null;
  const gap = pct - expected;
  return <Badge variant={Math.abs(gap) <= 0.1 ? "success" : "warning"}><Activity />{Math.abs(gap) <= 0.1 ? "On plan" : gap > 0 ? `Ahead of plan by ${(gap * 100).toFixed(0)} points` : `Behind plan by ${(-gap * 100).toFixed(0)} points`}</Badge>;
}

function Movers({ title, rows, cur, good, onOpen }: { title: string; rows: PerfSummary["movers"]["spend"]; cur: string; good: "down" | "none"; onOpen: (c: { platform: string; campaign: string }) => void }) {
  if (!rows.length) return null;
  return (
    <div>
      <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{title}</p>
      <ul className="space-y-1">
        {rows.slice(0, 4).map((r) => (
          <li key={r.key}>
            <button type="button" onClick={() => onOpen({ platform: r.platform, campaign: r.label })} className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted">
              <span className="min-w-0 flex-1 truncate" title={r.label}>{r.label}</span>
              <span className="shrink-0 text-xs tabular text-muted-foreground">{show(r.delta.before, "money", cur, true)} → <span className="font-semibold text-foreground">{show(r.delta.now, "money", cur, true)}</span></span>
              <DeltaChip d={r.delta} good={good} compactText className="w-14 shrink-0 justify-end" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CampaignTable({ rows, cur, onOpen }: { rows: CampaignRow[]; cur: string; onOpen: (c: { platform: string; campaign: string }) => void }) {
  const [q, setQ] = React.useState("");
  const [plat, setPlat] = React.useState("all");
  const platforms = React.useMemo(() => [...new Set(rows.map((r) => r.platform))], [rows]);
  const filtered = React.useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows.filter((r) => (plat === "all" || r.platform === plat) && (!t || [r.campaign, platformLabel(r.platform), r.funnel_stage, r.campaign_type, r.objective, ...r.mediums].join(" ").toLowerCase().includes(t)));
  }, [rows, q, plat]);
  const flat = React.useMemo(() => filtered.map((r) => ({ ...r, spend_change: r.d.spend.change })), [filtered]);
  const { sorted, sort, dir, onSort } = useSort(flat, "spend");
  const hasRoas = rows.some((r) => r.roas != null);
  const sp = { sort, dir, onSort };
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
        <div><CardTitle>Every campaign that ran</CardTitle><CardDescription>{rows.length} campaigns with delivery in the period. Select one for its trend, ad sets, creatives and landing behaviour.</CardDescription></div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {platforms.length > 1 && <Segmented label="Platform" value={plat} onChange={setPlat} options={[{ key: "all", label: "All" }, ...platforms.map((p) => ({ key: p, label: platformLabel(p) }))]} />}
          <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search campaigns" aria-label="Search campaigns" className="h-9 pl-9" /></div>
        </div>
      </CardHeader>
      <CardContent>
        {!sorted.length ? <EmptyState icon={Search} title="No campaign matches" body="Clear the search or the platform filter." forClients /> : (
          <div className="rounded-xl border">
            <Table>
              <thead className="[&_tr]:border-b"><tr>
                <SortTH label="Campaign" k="campaign" align="left" {...sp} /><SortTH label="Stage" k="funnel_stage" align="left" {...sp} /><SortTH label="Flight" k="first_date" align="left" {...sp} /><SortTH label="Days live" k="days" {...sp} />
                <SortTH label="Spend" k="spend" {...sp} /><SortTH label="Share" k="spend_share" {...sp} /><SortTH label="Impressions" k="impressions" {...sp} /><SortTH label="CTR" k="ctr" {...sp} />
                <SortTH label="Conv." k="conversions" {...sp} /><SortTH label="Cost / conv." k="cpa" {...sp} />{hasRoas && <SortTH label="ROAS" k="roas" {...sp} />}<SortTH label="Spend change" k="spend_change" {...sp} />
              </tr></thead>
              <TBody>{sorted.map((r) => (
                <TR key={r.key} className="cursor-pointer" tabIndex={0} role="button" aria-label={`Open ${r.campaign}`} onClick={() => onOpen({ platform: r.platform, campaign: r.campaign })}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen({ platform: r.platform, campaign: r.campaign }); } }}>
                  <TD className="min-w-56 max-w-80">
                    <p className="truncate font-medium" title={r.campaign}>{r.campaign}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5"><PlatformChip platform={r.platform} />
                      <span className="truncate text-[11px] text-muted-foreground">{[r.mediums.slice(0, 2).join(", ") + (r.mediums.length > 2 ? ` +${r.mediums.length - 2}` : ""), r.campaign_type.replace(/_/g, " ")].filter(Boolean).join(" · ")}</span></div>
                  </TD>
                  <TD><StageTag k={r.funnel_stage} /></TD>
                  <TD className="whitespace-nowrap text-xs tabular text-muted-foreground">{r.first_date ? dayLabel(r.first_date, false) : "—"} – {r.last_date ? dayLabel(r.last_date) : "—"}
                    <span className="ml-1.5">{r.started && <Badge variant="info">started</Badge>}{r.ended && <Badge variant="muted">stopped</Badge>}</span></TD>
                  <TD className="text-right tabular">{r.days}</TD>
                  <TD className="text-right tabular font-semibold">{show(r.spend, "money", cur, true)}</TD><TD className="text-right tabular">{show(r.spend_share, "pct")}</TD>
                  <TD className="text-right tabular">{show(r.impressions, "int", cur, true)}</TD><TD className="text-right tabular">{show(r.ctr, "pct")}</TD>
                  <TD className="text-right tabular">{show(r.conversions, "int")}</TD><TD className="text-right tabular">{show(r.cpa, "money", cur)}</TD>
                  {hasRoas && <TD className="text-right tabular">{show(r.roas, "x")}</TD>}
                  <TD className={cn("text-right")}><DeltaChip d={r.d.spend} good="none" compactText /></TD>
                </TR>))}</TBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
