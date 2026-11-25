"use client";
import * as React from "react";
import {
  ArrowDownRight, ArrowUpRight, BadgeCheck, CircleSlash, Clock, Compass, Eye, FileWarning, Flame, GitFork, Heart, Layers, Lightbulb, MousePointerClick, Route, Search, Smartphone, Sparkles, Target, TrendingDown, TrendingUp, Users,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList, Chart, Donut, Heatmap } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, compact, fmt, fmtInt, pct, signedPct } from "@/lib/utils";

/* ───────────── helpers shared by the brand / past / objective / sales views ───────────── */
export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
export const monthLabel = (m: unknown) => {
  const d = new Date(`${s(m)}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? s(m) : d.toLocaleString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
};
export const secs = (v: unknown) => (n(v) == null ? "—" : n(v)! >= 90 ? `${fmt(n(v)! / 60, 1)}m` : `${fmt(n(v))}s`);
export const pos = (v: unknown) => (n(v) == null ? "—" : fmt(n(v), 1));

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

export function PointList({ items, color = "var(--c1)", empty }: { items: string[]; color?: string; empty: string }) {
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

const BASIS: Record<string, { variant: "success" | "info" | "warning" | "muted"; label: string; tip: string }> = {
  observed: { variant: "success", label: "Observed", tip: "Measured in the brand's own Search Console / GA4 / crawl" },
  estimated: { variant: "info", label: "Estimated", tip: "Built on third-party volumes or a model — a range, not a fact" },
  assumed: { variant: "warning", label: "Assumed", tip: "A planning assumption or a value from the brief — not measured" },
  none: { variant: "muted", label: "Not available", tip: "No data" },
};
export function BasisBadge({ basis }: { basis: unknown }) {
  const key = s(basis).split(/[\s—-]/)[0].toLowerCase();
  const b = BASIS[key] ?? { variant: "muted" as const, label: s(basis) || "n/a", tip: "" };
  return <Badge variant={b.variant} title={b.tip}>{b.label}</Badge>;
}

export function Gaps({ output }: { output: Rec }) {
  const gaps = strs(rec(output.coverage).gaps);
  const sources = strs(rec(output.coverage).sources);
  if (!gaps.length && !sources.length) return null;
  return (
    <Section title="What was read — and what could not be" icon={FileWarning} color="var(--c4)" description={sources.length ? `Read: ${sources.join(" · ")}` : "Nothing could be read."}>
      {gaps.length ? (
        <ul className="space-y-1.5 text-sm text-muted-foreground">
          {gaps.map((g, i) => <li key={i} className="flex gap-2"><CircleSlash className="mt-0.5 size-3.5 shrink-0 text-amber-500" /><span className="min-w-0 break-words">{g}</span></li>)}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No gaps: every source this agent needs was read.</p>}
    </Section>
  );
}

export const Scroll = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn("max-h-[26rem] overflow-auto rounded-xl border", className)}>{children}</div>;
export const Num = ({ children }: { children: React.ReactNode }) => <TD className="text-right tabular whitespace-nowrap">{children}</TD>;
export const NumH = ({ children }: { children: React.ReactNode }) => <TH className="text-right whitespace-nowrap">{children}</TH>;
export const Delta = ({ v }: { v: unknown }) => {
  const x = n(v);
  if (x == null) return <span className="text-muted-foreground">—</span>;
  const up = x >= 0;
  return <span className={cn("inline-flex items-center gap-0.5 font-semibold tabular", up ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}{signedPct(x, 0)}</span>;
};
const Path = ({ path }: { path: unknown }) => (
  <span className="flex flex-wrap items-center gap-1 text-xs">
    {(Array.isArray(path) ? path : []).map((p, i) => (
      <React.Fragment key={i}>
        {i > 0 && <span className="text-muted-foreground">→</span>}
        <span className={cn("rounded-md px-1.5 py-0.5 font-mono", s(p) === "(exit)" ? "bg-rose-500/10 text-rose-600 dark:text-rose-300" : "bg-muted")}>{s(p)}</span>
      </React.Fragment>
    ))}
  </span>
);

/* ───────────── past organic performance ───────────── */
export default function View({ output }: { output: Rec; campaignId: string }) {
  const o = rec(output);
  if (!o.has_data) {
    return (
      <div className="space-y-4">
        <EmptyState icon={Search} title="No Search Console or GA4 data is stored for this brand" body="Connect Google Search Console and GA4 in Connect accounts, pull the data and run this agent again. Nothing is estimated in its place." />
        <Gaps output={o} />
      </div>
    );
  }
  const t = rec(o.totals), src = rec(o.sources), win = rec(o.window), base = rec(o.baseline), yoy = rec(o.yoy), pop = rec(o.pop), bs = rec(o.brand_split);
  const kw = rec(o.keywords), pg = rec(o.pages), fl = rec(o.flows), se = rec(o.sessions), search = rec(o.search);
  const monthly = arr(o.monthly), clusters = arr(o.clusters), landing = arr(o.landing), fav = arr(o.favourites), curve = arr(o.ctr_curve), overlay = arr(o.update_overlay), final = arr(o.final_table);
  const flowLabel = src.paths === "bigquery" ? "Exact paths · GA4 BigQuery export" : src.paths === "reconstructed" ? "Reconstructed from aggregates · approximate" : "No flow data";
  const months = monthly.map((m) => ({ month: monthLabel(m.month) + (m.partial ? "*" : ""), clicks: n(m.clicks) ?? 0, sessions: n(m.sessions) ?? 0, non_brand: n(m.non_brand_clicks) ?? 0, brand: n(m.brand_clicks) ?? 0, key_events: n(m.key_events) ?? 0 }));
  const heat = arr(se.heat).map((h) => ({ ...h, hour: String(h.hour) }));
  const kwRows = (rows: Rec[], cols: { h: string; c: (r: Rec) => React.ReactNode }[]) =>
    rows.length ? (
      <Scroll>
        <Table>
          <THead><TR><TH>Keyword</TH><TH className="hidden sm:table-cell">Cluster</TH>{cols.map((c) => <NumH key={c.h}>{c.h}</NumH>)}</TR></THead>
          <TBody>{rows.map((r, i) => <TR key={i}><TD className="max-w-[16rem]"><p className="truncate font-medium" title={s(r.keyword)}>{s(r.keyword)}</p><p className="truncate font-mono text-[11px] text-muted-foreground">{s(r.page)}</p></TD><TD className="hidden text-xs text-muted-foreground sm:table-cell">{s(r.cluster)}</TD>{cols.map((c) => <Num key={c.h}>{c.c(r)}</Num>)}</TR>)}</TBody>
        </Table>
      </Scroll>
    ) : <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">None found on the stored data.</p>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="outline">{s(win.from)} → {s(win.to)}</Badge>
        <Badge variant={src.gsc ? "success" : "danger"}>Search Console {src.gsc ? "connected" : "not connected"}</Badge>
        <Badge variant={src.ga4 ? "success" : "danger"}>GA4 {src.ga4 ? "connected" : "not connected"}</Badge>
        <Badge variant={src.paths === "bigquery" ? "success" : src.paths === "reconstructed" ? "warning" : "muted"}>{flowLabel}</Badge>
        {o.is_demo_data ? <Badge variant="info">Synthetic demo history</Badge> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={MousePointerClick} label="Organic clicks" value={compact(n(t.clicks))} sub={<>CTR {pct(n(t.ctr), 2)} · position {pos(t.position)}</>} color="var(--c1)" />
        <Kpi icon={Eye} label="Impressions" value={compact(n(t.impressions))} sub={pop.available ? <>90 days: <Delta v={rec(pop.impressions).change} /></> : "Search Console"} color="var(--c2)" />
        <Kpi icon={Users} label="Organic sessions" value={compact(n(t.sessions))} sub={<>Engagement {pct(n(t.engagement_rate), 0)} · {secs(t.avg_engagement_s)} engaged</>} color="var(--c3)" />
        <Kpi icon={Target} label="Key events" value={fmtInt(n(t.key_events))} sub={<>Conversion rate {pct(n(t.cvr), 2)}</>} color="var(--c5)" />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Section className="lg:col-span-2" title="Traffic by month" icon={TrendingUp} color="var(--c1)" description="Search Console clicks and GA4 organic sessions. * marks a partial month."
          right={<div className="hidden shrink-0 gap-3 text-xs sm:flex">{yoy.available ? <span>YoY clicks <Delta v={rec(yoy.clicks).change} /></span> : null}{pop.available ? <span>90d clicks <Delta v={rec(pop.clicks).change} /></span> : null}</div>}>
          <Chart spec={{ type: "area", data: months, x: "month", series: [{ key: "clicks", label: "Clicks", color: "var(--c1)" }, { key: "sessions", label: "Sessions", color: "var(--c3)" }], height: 260 }} />
          {!yoy.available && <p className="mt-2 text-xs text-muted-foreground">{s(yoy.reason)}</p>}
        </Section>
        <Section title="Brand vs non-brand" icon={Layers} color="var(--c2)" description={n(o.anonymised_share) != null ? `Search Console hides the query for ${pct(n(o.anonymised_share))} of clicks.` : s(o.anonymised_note) || "Clicks whose query is known."}>
          {n(bs.brand_clicks) != null ? <Donut data={[{ label: "Brand", value: n(bs.brand_clicks) ?? 0 }, { label: "Non-brand", value: n(bs.non_brand_clicks) ?? 0 }, ...(n(bs.hidden_query_clicks) ? [{ label: "Query hidden", value: n(bs.hidden_query_clicks)! }] : [])]} height={200} /> : <p className="text-sm text-muted-foreground">Search Console is not connected.</p>}
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-muted/60 p-2"><p className="text-muted-foreground">Monthly baseline · clicks</p><p className="font-semibold tabular">{fmtInt(n(base.clicks))}</p></div>
            <div className="rounded-lg bg-muted/60 p-2"><p className="text-muted-foreground">Baseline · non-brand</p><p className="font-semibold tabular">{fmtInt(n(base.non_brand_clicks))}</p></div>
          </div>
        </Section>
      </div>

      {(s(o.summary) || s(o.traffic_reading)) && (
        <Section title="What the past says" icon={Sparkles} color="var(--m-builder)" right={<Badge variant={o.narrative_mode === "llm" ? "brand" : "muted"}>{o.narrative_mode === "llm" ? "Model reading" : "Computed reading"}</Badge>}>
          <p className="text-sm leading-relaxed">{s(o.summary)}</p>
          {s(o.traffic_reading) && <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{s(o.traffic_reading)}</p>}
        </Section>
      )}

      <Section title="Clusters that attract traffic" icon={GitFork} color="var(--c6)" description={`${clusters.length} query clusters · seeded from ${s(rec(o.cluster_method).seeds) || "the site's sections"} · sessions and conversion rate are those of each cluster's landing pages`}>
        {clusters.length ? (
          <div className="grid gap-5 lg:grid-cols-5">
            <div className="lg:col-span-2"><BarList items={clusters.filter((c) => s(c.cluster) !== "brand").slice(0, 10).map((c) => ({ label: s(c.cluster), value: n(c.clicks) ?? 0, sub: `pos ${pos(c.position)}` }))} color="var(--c6)" /></div>
            <Scroll className="lg:col-span-3">
              <Table>
                <THead><TR><TH>Cluster</TH><NumH>Clicks</NumH><NumH>CTR</NumH><NumH>Position</NumH><NumH>90-day trend</NumH><NumH>Sessions</NumH><NumH>Conv. rate</NumH></TR></THead>
                <TBody>{clusters.map((c, i) => (
                  <TR key={i}><TD className="max-w-[14rem]"><p className="truncate font-medium" title={s(c.cluster)}>{s(c.cluster)}</p><p className="text-[11px] text-muted-foreground">{s(c.intent)} · {fmtInt(n(c.queries))} queries</p>{s(c.note) && <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{s(c.note)}</p>}</TD>
                    <Num>{fmtInt(n(c.clicks))}</Num><Num>{pct(n(c.ctr), 2)}</Num><Num>{pos(c.position)}</Num><Num><Delta v={c.trend_pct} /></Num><Num>{fmtInt(n(c.sessions))}</Num><Num>{pct(n(c.cvr), 2)}</Num></TR>
                ))}</TBody>
              </Table>
            </Scroll>
          </div>
        ) : <p className="text-sm text-muted-foreground">No query-level Search Console rows are stored.</p>}
      </Section>

      <Section title="Keywords that bring traffic" icon={Search} color="var(--m-keywords)" description={s(rec(kw.rules).gained_lost) ? `Gained / lost: ${s(rec(kw.rules).gained_lost)}.` : undefined}>
        <Tabs defaultValue="striking">
          <TabsList className="flex-wrap">
            <TabsTrigger value="top">Top</TabsTrigger>
            <TabsTrigger value="striking">Striking distance · {fmtInt(n(rec(kw.counts).striking))}</TabsTrigger>
            <TabsTrigger value="low">Low CTR · {fmtInt(n(rec(kw.counts).low_ctr))}</TabsTrigger>
            <TabsTrigger value="gained">Gained</TabsTrigger>
            <TabsTrigger value="lost">Lost</TabsTrigger>
          </TabsList>
          <TabsContent value="top">{kwRows(arr(kw.top), [{ h: "Clicks", c: (r) => fmtInt(n(r.clicks)) }, { h: "Impressions", c: (r) => fmtInt(n(r.impressions)) }, { h: "CTR", c: (r) => pct(n(r.ctr), 2) }, { h: "Position", c: (r) => pos(r.position) }])}</TabsContent>
          <TabsContent value="striking">
            {kwRows(arr(kw.striking), [{ h: "Position (90d)", c: (r) => pos(r.position_90d) }, { h: "Impressions (90d)", c: (r) => fmtInt(n(r.impressions_90d)) }, { h: "Clicks (90d)", c: (r) => fmtInt(n(r.clicks_90d)) }, { h: "Potential clicks", c: (r) => fmtInt(n(r.potential_clicks_90d)) }])}
            <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><BasisBadge basis="estimated" />{s(rec(kw.rules).potential)}</p>
          </TabsContent>
          <TabsContent value="low">
            {kwRows(arr(kw.low_ctr), [{ h: "Position", c: (r) => pos(r.position) }, { h: "Impressions", c: (r) => fmtInt(n(r.impressions)) }, { h: "CTR", c: (r) => pct(n(r.ctr), 2) }, { h: "Expected", c: (r) => pct(n(r.expected_ctr), 2) }, { h: "Clicks left", c: (r) => fmtInt(n(r.missed_clicks)) }])}
            <p className="mt-2 text-xs text-muted-foreground">{s(rec(kw.rules).low_ctr)}</p>
          </TabsContent>
          {(["gained", "lost"] as const).map((k) => (
            <TabsContent key={k} value={k}>{kwRows(arr(kw[k]), [{ h: "Before", c: (r) => fmtInt(n(r.clicks_prev_90d)) }, { h: "Now", c: (r) => fmtInt(n(r.clicks_90d)) }, { h: "Change", c: (r) => <span className={k === "gained" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>{(n(r.delta) ?? 0) > 0 ? "+" : ""}{fmtInt(n(r.delta))}</span> }, { h: "Position", c: (r) => `${pos(r.position_prev_90d)} → ${pos(r.position_90d)}` }])}</TabsContent>
          ))}
        </Tabs>
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Pages that earn the traffic" icon={Layers} color="var(--c3)">
          <Scroll>
            <Table>
              <THead><TR><TH>Page</TH><NumH>Clicks</NumH><NumH>CTR</NumH><NumH>Position</NumH></TR></THead>
              <TBody>{arr(pg.top).slice(0, 15).map((r, i) => <TR key={i}><TD className="max-w-[15rem]"><p className="truncate font-mono text-xs" title={s(r.page)}>{s(r.page)}</p><p className="truncate text-[11px] text-muted-foreground">{s(r.cluster)} · {fmtInt(n(r.queries))} queries</p></TD><Num>{fmtInt(n(r.clicks))}</Num><Num>{pct(n(r.ctr), 2)}</Num><Num>{pos(r.position)}</Num></TR>)}</TBody>
            </Table>
          </Scroll>
        </Section>
        <Section title="Pages that need attention" icon={TrendingDown} color="var(--c7)" description="Decayed, shown but never clicked, or competing with each other.">
          <div className="space-y-3 text-sm">
            <div>
              <p className="mb-1.5 flex items-center gap-2 font-semibold"><Flame className="size-4 text-rose-500" />Decayed · {fmtInt(n(rec(pg.counts).decayed))}</p>
              {arr(pg.decayed).length ? arr(pg.decayed).slice(0, 5).map((r, i) => <div key={i} className="flex items-center justify-between gap-3 border-b py-1.5 last:border-0"><span className="min-w-0 truncate font-mono text-xs" title={s(r.page)}>{s(r.page)}</span><span className="shrink-0 text-xs tabular">{fmtInt(n(r.clicks_peak_3m))} → {fmtInt(n(r.clicks_last_3m))} <Delta v={r.change} /></span></div>) : <p className="text-xs text-muted-foreground">None on the stored data.</p>}
            </div>
            <div>
              <p className="mb-1.5 flex items-center gap-2 font-semibold"><Eye className="size-4 text-amber-500" />Impressions, no clicks · {fmtInt(n(rec(pg.counts).zero_click))}</p>
              {arr(pg.zero_click).length ? arr(pg.zero_click).slice(0, 5).map((r, i) => <div key={i} className="flex items-center justify-between gap-3 border-b py-1.5 last:border-0"><span className="min-w-0 truncate font-mono text-xs" title={s(r.page)}>{s(r.page)}</span><span className="shrink-0 text-xs tabular">{fmtInt(n(r.impressions_90d))} impressions · pos {pos(r.position)}</span></div>) : <p className="text-xs text-muted-foreground">None.</p>}
            </div>
            <div>
              <p className="mb-1.5 flex items-center gap-2 font-semibold"><GitFork className="size-4 text-sky-500" />Competing for one query · {fmtInt(n(rec(pg.counts).cannibal))}</p>
              {arr(pg.cannibal).length ? arr(pg.cannibal).slice(0, 5).map((r, i) => <div key={i} className="border-b py-1.5 last:border-0"><p className="text-xs font-medium">“{s(r.query)}” <span className="font-normal text-muted-foreground">· {fmtInt(n(r.impressions_90d))} impressions</span></p><p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{arr(r.pages).map((p) => `${s(p.page)} (pos ${pos(p.position)})`).join("  vs  ")}</p></div>) : <p className="text-xs text-muted-foreground">None.</p>}
            </div>
          </div>
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-3" title="Audience flow into the site" icon={Compass} color="var(--c2)" description="Organic landing pages (GA4), with the query cluster and intent that lead to them.">
          {landing.length ? (
            <Scroll>
              <Table>
                <THead><TR><TH>Landing page</TH><NumH>Sessions</NumH><NumH>Engaged</NumH><NumH>Time</NumH><NumH>Key events</NumH><NumH>Conv. rate</NumH></TR></THead>
                <TBody>{landing.slice(0, 25).map((r, i) => <TR key={i}><TD className="max-w-[15rem]"><p className="truncate font-mono text-xs" title={s(r.page)}>{s(r.page)}</p><p className="truncate text-[11px] text-muted-foreground">{s(r.cluster) || "no cluster mapped"}{s(r.intent) ? ` · ${s(r.intent)}` : ""}</p></TD><Num>{fmtInt(n(r.sessions))}</Num><Num>{pct(n(r.engagement_rate), 0)}</Num><Num>{secs(r.avg_engagement_s)}</Num><Num>{fmtInt(n(r.key_events))}</Num><Num>{pct(n(r.cvr), 2)}</Num></TR>)}</TBody>
              </Table>
            </Scroll>
          ) : <p className="text-sm text-muted-foreground">GA4 is not connected — landing pages are not available.</p>}
        </Section>
        <Section className="lg:col-span-2" title="Favourite spots" icon={Heart} color="var(--c8)" description={n(o.site_avg_engagement_per_view_s) != null ? `Site average: ${secs(o.site_avg_engagement_per_view_s)} engaged per organic page view.` : undefined}>
          {fav.length ? <div className="space-y-2.5">{fav.slice(0, 6).map((r, i) => <div key={i} className="rounded-xl border p-3"><div className="flex items-center justify-between gap-2"><p className="min-w-0 truncate font-mono text-xs font-semibold" title={s(r.page)}>{s(r.page)}</p><Badge variant="info"><Clock />{secs(r.avg_engagement_s)}</Badge></div><p className="mt-1 text-xs leading-relaxed text-muted-foreground">{s(r.why)}</p></div>)}</div> : <p className="text-sm text-muted-foreground">No page-level GA4 rows are stored.</p>}
        </Section>
      </div>

      <Section title="Useful flows and not-so-useful flows" icon={Route} color="var(--c5)" description={s(fl.note) || "Paths organic visitors take after landing."} right={<Badge variant={src.paths === "bigquery" ? "success" : src.paths === "reconstructed" ? "warning" : "muted"}>{src.paths === "bigquery" ? "Exact" : src.paths === "reconstructed" ? "Reconstructed" : "No data"}</Badge>}>
        {src.paths === "none" ? <p className="text-sm text-muted-foreground">No page-to-page rows are stored for organic sessions.</p> : (
          <div className="grid gap-5 lg:grid-cols-2">
            <div>
              <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><BadgeCheck className="size-4 text-emerald-500" />End in a key event</p>
              <div className="space-y-2">{arr(fl.useful).slice(0, 8).map((r, i) => <div key={i} className="rounded-xl border p-2.5" style={{ borderLeft: "3px solid var(--c5)" }}><Path path={r.path} /><p className="mt-1.5 text-xs text-muted-foreground tabular">{fmtInt(n(r.sessions))} sessions · {fmtInt(n(r.conversions))} converting · <span className="font-semibold text-foreground">{pct(n(r.cvr), 1)}</span>{r.approx ? " · third move approximate" : ""}</p></div>)}{!arr(fl.useful).length && <p className="text-xs text-muted-foreground">No path ending in a key event is recorded.</p>}</div>
            </div>
            <div>
              <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><CircleSlash className="size-4 text-rose-500" />End in exit, loop or dead end</p>
              <div className="space-y-2">{arr(fl.not_useful).slice(0, 8).map((r, i) => <div key={i} className="rounded-xl border p-2.5" style={{ borderLeft: "3px solid var(--c7)" }}><Path path={r.path} /><p className="mt-1.5 text-xs text-muted-foreground tabular">{fmtInt(n(r.sessions))} sessions · {s(r.kind).replace("_", " ")}{n(r.exit_rate) != null ? ` · ${pct(n(r.exit_rate), 0)} leave here` : ""}</p></div>)}{!arr(fl.not_useful).length && <p className="text-xs text-muted-foreground">None recorded.</p>}</div>
            </div>
            <div className="lg:col-span-2"><p className="mb-2 text-sm font-semibold">What the movement means</p><PointList items={strs(fl.meaning)} color="var(--c5)" empty="No flow reading is available." /></div>
          </div>
        )}
      </Section>

      <div className="grid gap-5 lg:grid-cols-3">
        <Section title="Devices" icon={Smartphone} color="var(--c4)" description="GA4 organic sessions.">
          {arr(se.by_device).length ? <div className="space-y-2.5">{arr(se.by_device).map((d, i) => <div key={i} className="rounded-xl border p-3"><div className="flex items-center justify-between"><p className="text-sm font-semibold capitalize">{s(d.device)}</p><span className="text-xs text-muted-foreground tabular">{pct(n(d.share), 0)} of sessions</span></div><div className="mt-2 grid grid-cols-3 gap-2 text-[11px]"><div><p className="text-muted-foreground">Sessions</p><p className="font-semibold tabular">{compact(n(d.sessions))}</p></div><div><p className="text-muted-foreground">Engaged</p><p className="font-semibold tabular">{pct(n(d.engagement_rate), 0)}</p></div><div><p className="text-muted-foreground">Conv. rate</p><p className="font-semibold tabular">{pct(n(d.cvr), 2)}</p></div></div></div>)}</div> : <p className="text-sm text-muted-foreground">GA4 is not connected.</p>}
          {isRec(se.new_vs_returning) && <p className="mt-3 text-xs text-muted-foreground">New users {pct(n(se.new_vs_returning.new_share), 0)} · {fmt(n(se.pages_per_session), 2)} pages per session</p>}
        </Section>
        <Section title="Cities" icon={Users} color="var(--c3)" description="Organic sessions and conversion rate.">
          {arr(se.by_city).length ? <BarList items={arr(se.by_city).slice(0, 8).map((c) => ({ label: s(c.city), value: n(c.sessions) ?? 0, sub: `${pct(n(c.cvr), 2)} conv.` }))} color="var(--c3)" /> : <p className="text-sm text-muted-foreground">No city data is stored.</p>}
          {arr(search.by_country).length > 1 && <p className="mt-3 text-xs text-muted-foreground">Search Console countries: {arr(search.by_country).slice(0, 4).map((c) => `${s(c.country).toUpperCase()} ${pct(n(c.share), 0)}`).join(" · ")}</p>}
        </Section>
        <Section title="Day and hour" icon={Clock} color="var(--c6)" description={heat.length ? "Organic sessions by day and hour (days stored at hourly grain)." : "Average organic sessions by weekday."}>
          {heat.length ? <Heatmap data={heat} rows={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]} cols={Array.from({ length: 24 }, (_, i) => String(i))} rowKey="day" colKey="hour" valueKey="sessions" />
            : arr(se.by_dow).length ? <Chart spec={{ type: "bar", data: arr(se.by_dow).map((d) => ({ day: s(d.day), sessions: n(d.avg_sessions) ?? 0 })), x: "day", series: [{ key: "sessions", label: "Avg sessions", color: "var(--c6)" }], height: 200 }} /> : <p className="text-sm text-muted-foreground">GA4 is not connected.</p>}
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="The brand's own position → CTR curve" icon={MousePointerClick} color="var(--c1)" description={s(rec(o.ctr_curve_meta).note) || "Measured from Search Console; used for share of voice instead of an industry curve."} right={<BasisBadge basis={rec(o.ctr_curve_meta).basis} />}>
          {curve.length ? <Chart spec={{ type: "line", data: curve.map((c) => ({ position: `#${s(c.position)}`, measured: (n(c.ctr) ?? 0) * 100, fitted: n(c.ctr_fit) != null ? n(c.ctr_fit)! * 100 : null })), x: "position", series: [{ key: "measured", label: "Measured CTR", color: "var(--c1)" }, { key: "fitted", label: "Fitted (never rises)", color: "var(--c4)" }], unit: "%", height: 220 }} /> : <p className="text-sm text-muted-foreground">No query-level rows — the curve cannot be measured.</p>}
        </Section>
        <Section title="Algorithm updates inside the window" icon={Flame} color="var(--c7)" description="Average daily clicks 14 days after against 14 days before. A coincidence in time, not proof of cause.">
          {overlay.length ? <Scroll className="max-h-64"><Table><THead><TR><TH>Update</TH><TH>Date</TH><NumH>Before</NumH><NumH>After</NumH><NumH>Change</NumH></TR></THead><TBody>{overlay.map((u, i) => <TR key={i}><TD className="max-w-[14rem]"><p className="truncate text-xs font-medium" title={s(u.title)}>{s(u.title)}</p><p className="text-[11px] capitalize text-muted-foreground">{s(u.engine)} · {s(u.kind)}</p></TD><TD className="whitespace-nowrap text-xs">{s(u.date)}</TD><Num>{fmtInt(n(u.clicks_before))}</Num><Num>{fmtInt(n(u.clicks_after))}</Num><Num><Delta v={u.change_pct} /></Num></TR>)}</TBody></Table></Scroll> : <p className="text-sm text-muted-foreground">No tracked algorithm update falls inside the stored window, or the update log has not been built yet.</p>}
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Section title="Learnings" icon={Lightbulb} color="var(--c4)"><PointList items={strs(o.learnings)} color="var(--c4)" empty="Not enough data for a learning." /></Section>
        <Section title="Continue" icon={BadgeCheck} color="var(--c5)"><PointList items={strs(o.continue)} color="var(--c5)" empty="Nothing clears the bar for a clear ‘continue’." /></Section>
        <Section title="Drop" icon={CircleSlash} color="var(--c7)"><PointList items={strs(o.drop)} color="var(--c7)" empty="Nothing to drop on the stored data." /></Section>
      </div>

      <Section title="Final table" icon={Layers} color="var(--m-builder)" description={s(o.final_table_note) || "Cluster – keyword – landing page – Search Console – GA4."}>
        {final.length ? (
          <Scroll className="max-h-[32rem]">
            <Table>
              <THead><TR><TH>Cluster</TH><TH>Keyword</TH><TH>Landing page</TH><NumH>Clicks</NumH><NumH>Impr.</NumH><NumH>CTR</NumH><NumH>Pos.</NumH><NumH>Sessions</NumH><NumH>Time</NumH><NumH>Key events</NumH><NumH>Conv.</NumH></TR></THead>
              <TBody>{final.map((r, i) => <TR key={i}><TD className="max-w-[9rem] truncate text-xs text-muted-foreground" title={s(r.cluster)}>{s(r.cluster)}</TD><TD className="max-w-[13rem] truncate text-xs font-medium" title={s(r.keyword)}>{s(r.keyword)}</TD><TD className="max-w-[11rem] truncate font-mono text-[11px]" title={s(r.landing_page)}>{s(r.landing_page)}</TD><Num>{fmtInt(n(r.clicks))}</Num><Num>{fmtInt(n(r.impressions))}</Num><Num>{pct(n(r.ctr), 2)}</Num><Num>{pos(r.position)}</Num><Num>{fmtInt(n(r.sessions))}</Num><Num>{secs(r.avg_engagement_s)}</Num><Num>{fmtInt(n(r.key_events))}</Num><Num>{pct(n(r.cvr), 2)}</Num></TR>)}</TBody>
            </Table>
          </Scroll>
        ) : <p className="text-sm text-muted-foreground">No keyword rows are stored.</p>}
      </Section>

      <Gaps output={o} />
    </div>
  );
}
