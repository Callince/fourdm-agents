"use client";
import * as React from "react";
import Link from "next/link";
import { Bar, CartesianGrid, ComposedChart, Layer, Line, Rectangle, ResponsiveContainer, Sankey, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, Coins, Filter, Gauge, GitFork, Info, Layers, MousePointerClick, Search, Table2, Target, Users, Workflow, X } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { Funnel } from "@/components/ui/charts";
import { useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { PLATFORMS, TIERS, VERDICTS, type Tier, type Verdict } from "@/lib/audit";
import { cn, compact, fmt, fmtInt, money } from "@/lib/utils";

type Num = number | null;
type Camp = { entity_key: string; platform: string; campaign: string; funnel_stage: string; audience_type: string; spend: number; impressions: number; clicks: number; results: number; cpa: Num; ctr: Num; cpm: Num; sessions: Num; key_events: Num; verdict: Verdict | null; confidence: string | null; score: Num; lever: string | null };
type Dash = {
  campaign: { id: string; name: string; brand: string; start_date: string | null; end_date: string | null; currency: string; is_demo: boolean }; built: boolean; has_facts: boolean; as_of: string | null; result: { key: string; label: string; cost: string };
  filters: { platforms: { key: string; label: string }[]; campaigns: { entity_key: string; platform: string; campaign: string }[]; audiences: string[]; applied: { platform: string | null; campaign: string | null; audience: string | null }; filtered: boolean };
  score: { value: number; display: string; pillars: { pillar: string; label: string; score: number; weight: Num }[] } | null;
  kpis: { spend: number; impressions: number; clicks: number; results: number; cpa: Num; ctr: Num; cpm: Num; cvr: Num; sessions: Num; key_events: Num; days: number };
  trend: { week: string; spend: number; results: number; cpa: Num; clicks: number }[];
  funnel: { stages: { stage: string; label: string; value: Num; rate_from_prev: Num; benchmark_own: Num; gap_pts: Num }[]; worst_stage: string | null; source: "stage" | "facts" | "none"; note: string; depth: string | null };
  paths: { source: string; nodes: { name: string }[]; links: { source: number; target: number; value: number }[]; note: string; filtered_note: string | null };
  campaigns: Camp[];
  tiers: { overall: Record<string, number> | null; rows: { campaign: string; platform: string; sessions: Num; bounced: number; browsing: number; evaluating: number; high_intent: number }[]; method: string };
  segments: { key: string; name: string; definition: string; size: Num; size_basis: string; recency_days: Num; destination: string; use_next: string; exclusions: string[] }[];
  indices: { index_key: string; label: string; display: string; status: string; tells: string; reason_na: string | null }[]; notes: string[];
};
const A = "var(--m-live)";
const PCOL = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.color])) as Record<string, string>;
const PLAB = Object.fromEntries(PLATFORMS.map((p) => [p.key, p.label])) as Record<string, string>;
const TK = ["bounced", "browsing", "evaluating", "high_intent"] as const;
const STATUS: Record<string, string> = { good: "var(--c5)", watch: "var(--c4)", poor: "var(--c7)", na: "var(--c8)" };
const Empty = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{children}</p>;

function Tile({ icon: Icon, label, value, sub, color = A }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="glow-card rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2.5"><span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-[18px]" style={{ color }} /></span><span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span></div>
      <p className="mt-2.5 font-display text-2xl font-bold tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function ScoreRing({ value, display }: { value: number; display: string }) {
  const r = 44, c = 2 * Math.PI * r, pct = Math.max(0, Math.min(100, value)) / 100;
  const col = value >= 67 ? "var(--c5)" : value >= 40 ? "var(--c4)" : "var(--c7)";
  return (
    <div className="relative size-28 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90"><circle cx="50" cy="50" r={r} fill="none" stroke="var(--muted)" strokeWidth="9" /><circle cx="50" cy="50" r={r} fill="none" stroke={col} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} /></svg>
      <div className="absolute inset-0 grid place-items-center text-center"><div><p className="font-display text-3xl font-bold tabular leading-none">{display}</p><p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">of 100</p></div></div>
    </div>
  );
}

function SankeyNode({ x = 0, y = 0, width = 0, height = 0, index = 0, payload, containerWidth = 600 }: { x?: number; y?: number; width?: number; height?: number; index?: number; payload?: { name?: string; value?: number }; containerWidth?: number }) {
  const out = x + width + 6 > containerWidth - 120;
  const name = payload?.name ?? "";
  return (
    <Layer key={`n${index}`}>
      <Rectangle x={x} y={y} width={width} height={height} fill={`var(--c${(index % 8) + 1})`} fillOpacity={0.95} radius={3} />
      <text x={out ? x - 6 : x + width + 6} y={y + height / 2} textAnchor={out ? "end" : "start"} dominantBaseline="middle" fontSize={11} fill="var(--foreground)">{name.length > 26 ? `${name.slice(0, 25)}…` : name}</text>
      <text x={out ? x - 6 : x + width + 6} y={y + height / 2 + 13} textAnchor={out ? "end" : "start"} dominantBaseline="middle" fontSize={10} fill="var(--muted-foreground)">{fmtInt(payload?.value ?? 0)}</text>
    </Layer>
  );
}

export default function DashboardPage() {
  const { campaign, campaigns, loading, withC } = useCampaign();
  const [f, setF] = React.useState({ platform: "all", campaign: "all", audience: "all" });
  const [sort, setSort] = React.useState<{ key: keyof Camp; dir: 1 | -1 }>({ key: "spend", dir: -1 });
  const [segQ, setSegQ] = React.useState("");
  React.useEffect(() => { setF({ platform: "all", campaign: "all", audience: "all" }); }, [campaign?.id]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "all")).toString();
  const state = useApi<Dash>(campaign ? withC(`/api/dashboard${qs ? `?${qs}` : ""}`) : null, { poll: 30000 });
  const filtered = f.platform !== "all" || f.campaign !== "all" || f.audience !== "all";
  if (!loading && !campaign) return (<><PageHeader title="Live dashboard" icon={Activity} accent={A} /><NoCampaign what="the dashboard" /></>);
  return (
    <>
      <PageHeader title="Live dashboard" icon={Activity} accent={A} description="The audit's stored results and facts in one place: the headline score, the funnel, the path flows, every campaign and every segment — cut by campaign, platform and audience."
        actions={<CampaignPicker campaigns={campaigns} campaign={campaign} />} />
      <Async state={state}>{(d) => {
        const cur = d.campaign.currency;
        const rows = [...d.campaigns].sort((a, b) => { const x = a[sort.key], y = b[sort.key]; return (typeof x === "number" || typeof y === "number" ? ((x as number) ?? -Infinity) - ((y as number) ?? -Infinity) : String(x ?? "").localeCompare(String(y ?? ""))) * sort.dir; });
        const th = (key: keyof Camp, label: string, right = true) => (<th className={cn("cursor-pointer select-none px-3 py-2 hover:text-foreground", right && "text-right")} onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : -1 }))}>{label}{sort.key === key ? (sort.dir === 1 ? " ↑" : " ↓") : ""}</th>);
        const segs = d.segments.filter((s) => !segQ.trim() || `${s.name} ${s.definition} ${s.destination} ${s.use_next}`.toLowerCase().includes(segQ.trim().toLowerCase()));
        const worst = d.funnel.stages.find((s) => s.stage === d.funnel.worst_stage);
        return (
          <div className="space-y-4">
            {/* filters */}
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3">
              <span className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"><Filter className="size-4" /> Filter</span>
              <Select aria-label="Platform" className="w-auto min-w-36" value={f.platform} onChange={(e) => setF((s) => ({ ...s, platform: e.target.value, campaign: "all" }))}><option value="all">All platforms</option>{d.filters.platforms.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</Select>
              <Select aria-label="Campaign" className="w-auto max-w-[280px] min-w-44" value={f.campaign} onChange={(e) => setF((s) => ({ ...s, campaign: e.target.value }))}><option value="all">All campaigns</option>{d.filters.campaigns.filter((c) => f.platform === "all" || c.platform === f.platform).map((c) => <option key={c.entity_key} value={c.entity_key}>{c.campaign}</option>)}</Select>
              <Select aria-label="Audience" className="w-auto min-w-36" value={f.audience} onChange={(e) => setF((s) => ({ ...s, audience: e.target.value }))}><option value="all">All audiences</option>{d.filters.audiences.map((a) => <option key={a} value={a}>{a.charAt(0).toUpperCase() + a.slice(1)}</option>)}</Select>
              {filtered && <Button size="sm" variant="ghost" onClick={() => setF({ platform: "all", campaign: "all", audience: "all" })}><X /> Clear</Button>}
              <span className="ml-auto text-xs text-muted-foreground">{d.campaign.start_date} to {d.campaign.end_date}{d.as_of ? ` · facts to ${d.as_of}` : ""}{d.campaign.is_demo ? " · demo data" : ""}</span>
            </div>
            {d.notes.length > 0 && (<div className="flex items-start gap-2.5 rounded-2xl border border-sky-500/25 bg-sky-500/5 p-3 text-sm"><Info className="mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-300" /><ul className="space-y-0.5">{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></div>)}
            {!d.has_facts && !filtered ? (
              <EmptyState icon={Activity} title="Nothing to show yet" body="The dashboard reads the audit's stored facts and results. Run the audit to fill it." action={<Button asChild variant="brand"><Link href="/builder"><Workflow /> Run the audit</Link></Button>} />
            ) : (<>
              {/* headline */}
              <div className="grid gap-3 lg:grid-cols-[minmax(0,330px)_1fr]">
                <Card className="glow-card"><CardContent className="flex items-center gap-4 p-5">
                  {d.score ? (<><ScoreRing value={d.score.value} display={d.score.display} /><div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Audit score</p><p className="mt-1 text-sm text-muted-foreground">Objective-weighted across {d.score.pillars.length} pillars. Each index is read against the brand&apos;s own six months and the category median.</p></div></>)
                    : (<div><p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Audit score</p><p className="mt-1 text-sm text-muted-foreground">{filtered ? "The headline score is for the whole account, so it is hidden while a filter is on." : "Appears once Measurement indices (S5) has run."}</p></div>)}
                </CardContent></Card>
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  <Tile icon={Coins} label="Spend" value={money(d.kpis.spend, cur, true)} sub={`${d.kpis.days} days with delivery`} color="var(--c1)" />
                  <Tile icon={Target} label={d.result.label} value={fmtInt(d.kpis.results)} sub="platform-reported" color="var(--c5)" />
                  <Tile icon={Gauge} label={d.result.cost} value={d.kpis.cpa == null ? "—" : money(d.kpis.cpa, cur)} sub={d.kpis.cpa == null ? "no results, so no cost per result" : `CPM ${d.kpis.cpm == null ? "—" : money(d.kpis.cpm, cur)}`} color="var(--c2)" />
                  <Tile icon={MousePointerClick} label="CTR" value={d.kpis.ctr == null ? "—" : `${d.kpis.ctr.toFixed(2)}%`} sub={d.kpis.sessions == null ? "GA4 not matched" : `${compact(d.kpis.sessions)} paid sessions`} color="var(--c3)" />
                </div>
              </div>
              {d.score && d.score.pillars.length > 0 && (
                <Card><CardContent className="grid gap-x-6 gap-y-2.5 p-5 sm:grid-cols-2 xl:grid-cols-3">{d.score.pillars.map((p) => (
                  <div key={p.pillar}><div className="mb-1 flex items-baseline justify-between text-xs"><span className="font-semibold">{p.label}</span><span className="tabular text-muted-foreground">{Math.round(p.score)}{p.weight != null ? ` · weight ${(p.weight * 100).toFixed(0)}%` : ""}</span></div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, p.score))}%`, background: p.score >= 67 ? "var(--c5)" : p.score >= 40 ? "var(--c4)" : "var(--c7)" }} /></div></div>))}</CardContent></Card>)}

              {/* trend + funnel */}
              <div className="grid gap-4 xl:grid-cols-5">
                <Card className="xl:col-span-3"><CardHeader><CardTitle className="flex items-center gap-2"><Activity className="size-5" style={{ color: A }} /> Spend and {d.result.label}, week by week</CardTitle><CardDescription>From the stored daily facts for this filter.</CardDescription></CardHeader>
                  <CardContent>{d.trend.length > 1 ? (<div className="h-64 w-full"><ResponsiveContainer width="100%" height="100%"><ComposedChart data={d.trend.map((t) => ({ ...t, w: t.week.slice(5) }))} margin={{ top: 8, right: 0, left: -4, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="w" tickLine={false} axisLine={false} fontSize={11} minTickGap={18} />
                    <YAxis yAxisId="l" tickLine={false} axisLine={false} fontSize={11} width={52} tickFormatter={(v) => compact(Number(v))} /><YAxis yAxisId="r" orientation="right" tickLine={false} axisLine={false} fontSize={11} width={44} tickFormatter={(v) => compact(Number(v))} />
                    <Tooltip content={({ active, payload }) => (!active || !payload?.length ? null : (() => { const p = payload[0].payload as Dash["trend"][number]; return (<div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur"><p className="mb-1 font-semibold">Week of {p.week}</p><p>Spend <b className="tabular">{money(p.spend, cur)}</b></p><p>{d.result.label} <b className="tabular">{fmtInt(p.results)}</b></p><p>{d.result.cost} <b className="tabular">{p.cpa == null ? "—" : money(p.cpa, cur)}</b></p></div>); })())} />
                    <Bar yAxisId="l" dataKey="spend" fill="var(--c1)" fillOpacity={0.75} radius={[5, 5, 0, 0]} maxBarSize={26} isAnimationActive={false} /><Line yAxisId="r" type="monotone" dataKey="results" stroke="var(--c5)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
                  </ComposedChart></ResponsiveContainer></div>) : <Empty>Not enough weeks of facts for a trend in this filter.</Empty>}
                    <p className="mt-2 flex gap-4 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: "var(--c1)" }} /> spend (left)</span><span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: "var(--c5)" }} /> {d.result.label} (right)</span></p></CardContent></Card>
                <Card className="xl:col-span-2"><CardHeader className="flex-row items-start justify-between gap-2 space-y-0"><div><CardTitle className="flex items-center gap-2"><Layers className="size-5" style={{ color: "var(--c2)" }} /> Funnel</CardTitle><CardDescription>{d.funnel.source === "stage" ? "From Audience & funnel (S7), with its benchmarks." : d.funnel.source === "facts" ? "Computed from the stored facts for this filter." : "Not available."}</CardDescription></div>
                  {d.funnel.depth && <Badge variant="outline">{d.funnel.depth === "user_level" ? "user level" : "aggregate"}</Badge>}</CardHeader>
                  <CardContent>{d.funnel.stages.length ? (<>
                    <Funnel relative="previous" steps={d.funnel.stages.map((s) => ({ label: s.label, value: s.value ?? 0 }))} />
                    {worst && <p className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/5 p-2.5 text-sm">Largest leak: <b>{worst.label}</b>{worst.rate_from_prev != null ? ` — ${fmt((Math.abs(worst.rate_from_prev) <= 1 ? worst.rate_from_prev * 100 : worst.rate_from_prev), 1)}% carried on from the stage before` : ""}{worst.gap_pts != null ? `, ${worst.gap_pts > 0 ? "+" : ""}${fmt(worst.gap_pts, 1)} points against the brand's own history` : ""}.</p>}
                    {d.funnel.note && <p className="mt-2 text-[11px] text-muted-foreground">{d.funnel.note}</p>}
                  </>) : <Empty>No funnel for this filter: GA4 is not connected or could not be matched to these campaigns.</Empty>}</CardContent></Card>
              </div>

              {/* paths */}
              <Card><CardHeader className="flex-row items-start justify-between gap-2 space-y-0"><div><CardTitle className="flex items-center gap-2"><GitFork className="size-5" style={{ color: "var(--c3)" }} /> Path flows</CardTitle><CardDescription>{d.paths.source === "bigquery" ? "Exact, from the GA4 BigQuery export." : d.paths.source === "reconstructed" ? "Reconstructed from GA4 aggregates — an approximation of the common routes, not a record of sessions." : "Where paid sessions went after landing."}</CardDescription></div>
                {d.paths.source !== "none" && <Badge variant={d.paths.source === "bigquery" ? "success" : "warning"}>{d.paths.source === "bigquery" ? "observed" : "reconstructed"}</Badge>}</CardHeader>
                <CardContent>{d.paths.nodes.length > 1 && d.paths.links.length > 0 ? (<>
                  <div className="h-[340px] w-full overflow-x-auto"><div className="h-full min-w-[640px]"><ResponsiveContainer width="100%" height="100%">
                    <Sankey data={{ nodes: d.paths.nodes, links: d.paths.links }} nodePadding={22} nodeWidth={12} margin={{ top: 10, right: 130, bottom: 10, left: 10 }} link={{ stroke: "var(--c3)", strokeOpacity: 0.28 }} node={<SankeyNode />}>
                      <Tooltip content={({ active, payload }) => (!active || !payload?.length ? null : <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur"><p className="font-semibold">{String(payload[0].name ?? "")}</p><p className="tabular">{fmtInt(Number(payload[0].value ?? 0))} sessions</p></div>)} />
                    </Sankey></ResponsiveContainer></div></div>
                  {(d.paths.filtered_note || d.paths.note) && <p className="mt-2 text-[11px] text-muted-foreground">{[d.paths.filtered_note, d.paths.note].filter(Boolean).join(" ")}</p>}
                </>) : <Empty>No path flows are stored for this audit. {d.paths.note || "They come from Audience & funnel (S7) once GA4 is connected."}</Empty>}</CardContent></Card>

              {/* campaign table */}
              <Card><CardHeader><CardTitle className="flex items-center gap-2"><Table2 className="size-5" style={{ color: "var(--m-keywords)" }} /> Campaigns</CardTitle><CardDescription>Facts from the audit window with the forensic verdict. Click a column to sort, a row to filter the dashboard to that campaign.</CardDescription></CardHeader>
                <CardContent>{rows.length ? (<div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[920px] text-sm">
                  <thead><tr className="border-b bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">{th("campaign", "Campaign", false)}{th("platform", "Platform", false)}{th("funnel_stage", "Stage", false)}{th("verdict", "Verdict", false)}{th("score", "Score")}{th("spend", "Spend")}{th("results", d.result.label)}{th("cpa", d.result.cost)}{th("ctr", "CTR")}{th("sessions", "Sessions")}</tr></thead>
                  <tbody>{rows.map((r) => (
                    <tr key={r.entity_key} className={cn("cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/50", f.campaign === r.entity_key && "bg-muted/60")} onClick={() => setF((s) => ({ ...s, campaign: s.campaign === r.entity_key ? "all" : r.entity_key }))}>
                      <td className="max-w-[320px] truncate px-3 py-2.5 font-medium" title={r.campaign}>{r.campaign}</td>
                      <td className="px-3 py-2.5"><span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: PCOL[r.platform] ?? "var(--c8)" }} />{PLAB[r.platform] ?? r.platform}</span></td>
                      <td className="px-3 py-2.5 capitalize text-muted-foreground">{r.funnel_stage || "—"}</td>
                      <td className="px-3 py-2.5">{r.verdict ? <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold" title={VERDICTS[r.verdict].what}><span className="size-2 rounded-full" style={{ background: VERDICTS[r.verdict].color }} />{VERDICTS[r.verdict].label}{r.confidence ? <span className="font-normal text-muted-foreground">· {r.confidence}</span> : null}</span> : <span className="text-muted-foreground">—</span>}</td>
                      <td className="px-3 py-2.5 text-right tabular">{r.score == null ? "—" : Math.round(r.score)}</td>
                      <td className="px-3 py-2.5 text-right tabular">{money(r.spend, cur)}</td><td className="px-3 py-2.5 text-right tabular">{fmtInt(r.results)}</td>
                      <td className="px-3 py-2.5 text-right tabular">{r.cpa == null ? "—" : money(r.cpa, cur)}</td><td className="px-3 py-2.5 text-right tabular">{r.ctr == null ? "—" : `${r.ctr.toFixed(2)}%`}</td><td className="px-3 py-2.5 text-right tabular">{r.sessions == null ? "—" : fmtInt(r.sessions)}</td>
                    </tr>))}</tbody></table></div>) : <Empty>No campaign matches this filter in the audit window.</Empty>}</CardContent></Card>

              {/* tiers + indices */}
              <div className="grid gap-4 xl:grid-cols-2">
                <Card><CardHeader><CardTitle className="flex items-center gap-2"><Users className="size-5" style={{ color: "var(--c6)" }} /> Intent tiers</CardTitle><CardDescription>How serious the paid traffic was. Cut-offs come from the brand&apos;s own distribution.</CardDescription></CardHeader>
                  <CardContent>{d.tiers.rows.length || d.tiers.overall ? (<div className="space-y-2.5">
                    {[...(d.tiers.overall ? [{ campaign: filtered ? "This filter" : "All paid traffic", platform: "", sessions: null as Num, ...(d.tiers.overall as { bounced: number; browsing: number; evaluating: number; high_intent: number }) }] : []), ...d.tiers.rows.slice(0, 12)].map((r, i) => (
                      <div key={i}><div className="mb-1 flex items-baseline justify-between gap-2 text-xs"><span className={cn("min-w-0 truncate", i === 0 && d.tiers.overall ? "font-semibold" : "text-muted-foreground")} title={r.campaign}>{r.campaign}</span><span className="shrink-0 tabular text-muted-foreground">{r.sessions != null ? `${compact(r.sessions)} sessions` : ""}</span></div>
                        <div className="flex h-3 overflow-hidden rounded-full bg-muted">{TK.map((k) => <div key={k} title={`${TIERS[k as Tier].label} ${r[k].toFixed(0)}%`} style={{ width: `${r[k]}%`, background: TIERS[k as Tier].color }} />)}</div></div>))}
                    <p className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] text-muted-foreground">{TK.map((k) => <span key={k} className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: TIERS[k as Tier].color }} />{TIERS[k as Tier].label}</span>)}</p>
                  </div>) : <Empty>Tiers appear once Audience &amp; funnel (S7) has run with GA4 connected.</Empty>}</CardContent></Card>
                <Card><CardHeader><CardTitle className="flex items-center gap-2"><Gauge className="size-5" style={{ color: "var(--c4)" }} /> Indices at account level</CardTitle><CardDescription>Every index, as registered. Hidden while a filter is on: an index is computed for the whole account.</CardDescription></CardHeader>
                  <CardContent>{d.indices.length ? (<ul className="grid gap-2 sm:grid-cols-2">{d.indices.map((x) => (
                    <li key={x.index_key} className="flex items-start gap-2.5 rounded-xl border p-2.5" title={x.reason_na ?? x.tells}><span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: STATUS[x.status] ?? STATUS.na }} />
                      <div className="min-w-0"><p className="truncate text-xs text-muted-foreground">{x.label}</p><p className="font-display text-sm font-bold tabular">{x.status === "na" && x.reason_na ? "not computed" : x.display}</p></div></li>))}</ul>)
                    : <Empty>{filtered ? "Clear the filter to see the account's indices." : "Indices appear once Measurement indices (S5) has run."}</Empty>}</CardContent></Card>
              </div>

              {/* segment explorer */}
              <Card><CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0"><div><CardTitle className="flex items-center gap-2"><Users className="size-5" style={{ color: A }} /> Segment explorer</CardTitle><CardDescription>The audiences to build next, with their sizes, where to build them and the exclusions that keep them apart.</CardDescription></div>
                <div className="relative w-full sm:w-64"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="pl-9" placeholder="Search segments" value={segQ} onChange={(e) => setSegQ(e.target.value)} /></div></CardHeader>
                <CardContent>{d.segments.length ? (segs.length ? (<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{segs.map((s) => (
                  <div key={s.key} className="rounded-xl border p-3.5"><div className="flex items-start justify-between gap-2"><p className="font-display text-sm font-bold">{s.name}</p><span className="shrink-0 text-right"><span className="block font-display text-sm font-bold tabular">{s.size == null ? "—" : compact(s.size)}</span>{s.size_basis === "modelled" && <span className="rounded-full border border-dashed px-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">modelled</span>}</span></div>
                    <p className="mt-1 text-xs text-muted-foreground">{s.definition}</p>
                    <p className="mt-2 text-xs"><b>Build in:</b> {s.destination || "—"}{s.recency_days != null ? ` · last ${s.recency_days} days` : ""}</p>
                    {s.use_next && <p className="mt-1 text-xs"><b>Use next:</b> {s.use_next}</p>}
                    {s.exclusions.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{s.exclusions.map((e, i) => <Badge key={i} variant="outline">{e}</Badge>)}</div>}
                  </div>))}</div>) : <Empty>No segment matches “{segQ}”.</Empty>) : <Empty>No segments are stored for this audit. They come from Audience &amp; funnel (S7).</Empty>}</CardContent></Card>
            </>)}
          </div>);
      }}</Async>
    </>
  );
}
