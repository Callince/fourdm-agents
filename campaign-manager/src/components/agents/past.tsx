"use client";
import * as React from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, BadgeCheck, CalendarDays, CircleSlash, Coins, Download, Eye, Flame, Lightbulb, MousePointerClick, Search, Sparkles, Target, TrendingDown, Users, Wrench, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chart, Donut, PALETTE } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn, compact, fmt, fmtInt, money, pct } from "@/lib/utils";

/* ───────────── helpers shared by the past / budget / benchmarks views ───────────── */
export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
export const rec = (v: unknown): Rec => (isRec(v) ? v : {});
export const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const s = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
export const PLATFORM: Record<string, string> = { meta: "Meta", google_ads: "Google Ads", google: "Google Ads", bing: "Microsoft Ads", linkedin: "LinkedIn", tiktok: "TikTok", dv360: "DV360" };
export const plat = (v: unknown) => PLATFORM[s(v).toLowerCase()] ?? s(v);
export const monthLabel = (m: unknown) => {
  const d = new Date(`${s(m)}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? s(m) : d.toLocaleString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
};

export function Kpi({ icon: Icon, label, value, sub, color = "var(--c1)" }: { icon: LucideIcon; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string }) {
  return (
    <div className="glow-card rounded-2xl border p-4" style={{ "--glow": color } as React.CSSProperties}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 65%, var(--c2)))` }}>
          <Icon className="size-[18px]" />
        </span>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      </div>
      <p className="mt-3 font-display text-2xl font-bold tabular leading-none">{value}</p>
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
      <CardContent>{children}</CardContent>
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
          <span>{t}</span>
        </li>
      ))}
    </ol>
  );
}

const BASIS_STYLE: Record<string, { variant: "success" | "info" | "warning" | "muted"; label: string; tip: string }> = {
  measured: { variant: "success", label: "Measured", tip: "Led by the brand's own measured history" },
  observed: { variant: "success", label: "Observed", tip: "From the brand's own measured history" },
  estimated: { variant: "info", label: "Estimated", tip: "A blend of thin own data, competitor observation and assumptions — a range, not a fact" },
  assumed: { variant: "warning", label: "Assumed", tip: "House planning assumption — replace with measured data" },
};
export function BasisBadge({ basis }: { basis: unknown }) {
  const b = BASIS_STYLE[s(basis)] ?? { variant: "muted" as const, label: s(basis) || "n/a", tip: "" };
  return <Badge variant={b.variant} title={b.tip}>{b.label}</Badge>;
}

/* ───────────── past campaigns ───────────── */
const VERDICTS = [
  { key: "continue", label: "Continue", icon: BadgeCheck, color: "var(--c5)", blurb: "At or below 85% of the median cost" },
  { key: "fix", label: "Fix", icon: Wrench, color: "var(--c4)", blurb: "Inside the band, or fatiguing" },
  { key: "drop", label: "Drop", icon: TrendingDown, color: "var(--c7)", blurb: "Past 140% of the median, or spend with no outcome" },
  { key: "insufficient", label: "No verdict", icon: CircleSlash, color: "var(--muted-foreground)", blurb: "Too little data, or no like-for-like peers" },
] as const;
const verdictBadge = (v: unknown) => {
  const k = s(v);
  return <Badge variant={k === "continue" ? "success" : k === "fix" ? "warning" : k === "drop" ? "danger" : "muted"}>{k === "insufficient" ? "No verdict" : k ? k[0].toUpperCase() + k.slice(1) : "—"}</Badge>;
};

function TrendTooltip({ active, payload, label, currency }: { active?: boolean; payload?: { name?: string; value?: unknown; color?: string; dataKey?: string }[]; label?: unknown; currency: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border bg-card/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <p className="mb-1 font-semibold">{s(label)}</p>
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto pl-3 font-semibold tabular">{p.dataKey === "leads" ? fmtInt(n(p.value)) : money(n(p.value), currency, p.dataKey === "spend")}</span>
        </div>
      ))}
    </div>
  );
}

function CampaignCard({ c, currency, color }: { c: Rec; currency: string; color: string }) {
  const [open, setOpen] = React.useState(false);
  const ratio = n(c.vs_median);
  return (
    <button type="button" onClick={() => setOpen((o) => !o)} className="w-full cursor-pointer rounded-xl border bg-card p-3 text-left transition-shadow hover:shadow-md" style={{ borderLeft: `3px solid ${color}` }}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold leading-snug">{s(c.campaign) || "(unnamed campaign)"}</p>
        {c.fatigue ? <Badge variant="warning" title="CTR falling while cost per outcome rises"><Flame />Fatigue</Badge> : null}
      </div>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{plat(c.platform)} · {s(c.medium)}</p>
      <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
        <div><p className="text-muted-foreground">Spend</p><p className="font-semibold tabular">{money(n(c.spend), currency, true)}</p></div>
        <div><p className="text-muted-foreground">Leads</p><p className="font-semibold tabular">{fmtInt(n(c.leads))}</p></div>
        <div><p className="text-muted-foreground">CPL</p><p className="font-semibold tabular">{money(n(c.cpl), currency)}</p></div>
      </div>
      {ratio != null && (
        <div className="mt-2">
          <div className="relative h-1.5 rounded-full bg-muted">
            <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, (ratio / 2.5) * 100)}%`, background: color }} />
            <div className="absolute -inset-y-0.5 w-px bg-foreground/60" style={{ left: "40%" }} title="Account median" />
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground tabular">{ratio.toFixed(2)}x the median · {s(c.judged_on).replace(/_/g, " ")}</p>
        </div>
      )}
      <p className={cn("mt-2 text-xs leading-relaxed text-muted-foreground", !open && "line-clamp-2")}>{s(c.reason)}{open && c.strategist_note ? <span className="mt-1 block text-foreground">{s(c.strategist_note)}</span> : null}</p>
    </button>
  );
}

export default function View({ output, campaignId }: { output: Record<string, unknown>; campaignId: string }) {
  const o = rec(output);
  const [q, setQ] = React.useState("");
  const [pf, setPf] = React.useState("all");
  if (!("has_data" in o)) return null;
  const currency = s(o.currency) || "INR";
  if (!o.has_data) {
    return (
      <EmptyState icon={CircleSlash} title="No past campaign data for this brand"
        body={s(o.message) || "Connect an ad account or upload an export — nothing here is estimated or filled in."} />
    );
  }
  const t = rec(o.totals), counts = rec(o.counts), win = rec(o.window), bench = rec(o.benchmarks), rules = rec(o.rules);
  const campaigns = arr(o.campaigns), byP = arr(o.by_platform), byM = arr(o.by_medium), monthly = arr(o.monthly), narratives = arr(o.narratives);
  const saved = arr(o.audiences_saved), dow = arr(o.day_of_week), final = arr(o.final_table), adsets = arr(o.adsets);
  const peak = rec(o.peak_month);
  const trunc = rec(o.truncated);
  const platforms = [...new Set(final.map((r) => s(r.platform)))];
  const ql = q.trim().toLowerCase();
  const rows = final.filter((r) => (pf === "all" || s(r.platform) === pf) && (!ql || [r.campaign, r.adset, r.narrative, r.medium, r.audience].some((x) => s(x).toLowerCase().includes(ql))));
  const ranked = narratives.filter((r) => n(r.cpl) != null && s(r.judged_on).startsWith("cost_per") && s(r.verdict) !== "insufficient").sort((a, b) => n(a.cpl)! - n(b.cpl)!);
  const worst = Math.max(1, ...ranked.map((r) => n(r.cpl)!));
  const dowMax = Math.max(1, ...dow.map((d) => n(d.cpl) ?? 0));
  const dowMin = Math.min(...dow.map((d) => n(d.cpl) ?? Infinity));

  return (
    <div className="space-y-5">
      <div className="mesh rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="brand"><Sparkles />Computed in pandas</Badge>
          <Badge variant="outline"><CalendarDays />{s(win.from)} → {s(win.to)} · {fmtInt(n(win.days))} days</Badge>
          <Badge variant="outline">{fmtInt(n(counts.platforms))} platforms · {fmtInt(n(counts.campaigns))} campaigns · {fmtInt(n(counts.adsets))} ad sets · {fmtInt(n(counts.narratives))} narratives</Badge>
          {o.is_demo_data ? <Badge variant="warning">Synthetic demo history</Badge> : null}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Kpi icon={Coins} label="Spend" value={money(n(t.spend), currency, true)} sub={`${fmtInt(n(counts.rows))} daily lines`} color="var(--c1)" />
          <Kpi icon={Target} label="Leads" value={fmtInt(n(t.leads))} sub={`Click → lead ${pct(n(t.cvr), 2)}`} color="var(--c5)" />
          <Kpi icon={BadgeCheck} label="CPL" value={money(n(t.cpl), currency)} sub={`Median ${money(n(bench.cost_per_outcome_median), currency)}`} color="var(--c2)" />
          <Kpi icon={MousePointerClick} label="CPC" value={money(n(t.cpc), currency)} sub={`${compact(n(t.clicks))} clicks`} color="var(--c3)" />
          <Kpi icon={Eye} label="CPM" value={money(n(t.cpm), currency)} sub={`${compact(n(t.impressions))} impressions`} color="var(--c6)" />
          <Kpi icon={Flame} label="CTR" value={pct(n(t.ctr), 2)} sub={peak.month ? `Peak month ${monthLabel(peak.month)}` : "No peak month detected"} color="var(--c4)" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-3" title="Spend and cost per lead by month" icon={CalendarDays} color="var(--c1)"
          description={peak.month ? `Peak: ${monthLabel(peak.month)} at ${n(peak.spend_vs_median)?.toFixed(1)}x the median month's spend${n(peak.cpm_vs_median) != null ? `, CPM ${n(peak.cpm_vs_median)!.toFixed(2)}x` : ""}.` : "Bars are spend, the line is CPL."}>
          {monthly.length ? (
            <div style={{ height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={monthly.map((m) => ({ ...m, label: monthLabel(m.month) }))} margin={{ top: 8, right: 0, left: -8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="past-spend" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--c1)" stopOpacity={0.95} /><stop offset="100%" stopColor="var(--c2)" stopOpacity={0.55} /></linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--grid)" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} minTickGap={8} />
                  <YAxis yAxisId="l" tickLine={false} axisLine={false} fontSize={11} width={48} tickFormatter={(v) => compact(Number(v))} />
                  <YAxis yAxisId="r" orientation="right" tickLine={false} axisLine={false} fontSize={11} width={44} tickFormatter={(v) => compact(Number(v))} />
                  <Tooltip content={<TrendTooltip currency={currency} />} />
                  <Bar yAxisId="l" dataKey="spend" name="Spend" fill="url(#past-spend)" radius={[6, 6, 0, 0]} maxBarSize={34} />
                  <Line yAxisId="r" type="monotone" dataKey="cpl" name="CPL" stroke="var(--c4)" strokeWidth={2.6} dot={{ r: 3, fill: "var(--c4)" }} connectNulls={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          ) : <p className="text-sm text-muted-foreground">No monthly data.</p>}
        </Section>
        <Section className="lg:col-span-2" title="Where the money went" icon={Coins} color="var(--c2)" description="Share of spend by platform.">
          <Donut data={byP.map((p) => ({ label: plat(p.platform), value: n(p.spend) ?? 0 }))} unit="₹" height={190} />
          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[11px]">
            {byP.slice(0, 3).map((p, i) => (
              <div key={s(p.platform)} className="rounded-lg border p-2">
                <p className="truncate font-semibold" style={{ color: PALETTE[i] }}>{plat(p.platform)}</p>
                <p className="tabular">CPL {money(n(p.cpl), currency)}</p>
                <p className="text-muted-foreground tabular">CPM {money(n(p.cpm), currency)}</p>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Section title="Mediums used" icon={Sparkles} color="var(--c3)" description="Spend by medium, with what each lead cost there.">
          <ul className="space-y-1.5">
            {byM.slice(0, 10).map((m, i) => (
              <li key={i} className="relative overflow-hidden rounded-lg">
                <div className="absolute inset-y-0 left-0 rounded-lg opacity-15" style={{ width: `${((n(m.spend) ?? 0) / Math.max(1, n(byM[0]?.spend) ?? 1)) * 100}%`, background: "var(--c3)" }} />
                <div className="relative flex items-center gap-3 px-2.5 py-1.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{plat(m.platform)} · {s(m.medium)}</span>
                    <span className="block truncate text-[11px] text-muted-foreground tabular">CPL {money(n(m.cpl), currency)} · CPC {money(n(m.cpc), currency)} · CPM {money(n(m.cpm), currency)} · CTR {pct(n(m.ctr), 2)}</span>
                  </span>
                  <span className="shrink-0 font-semibold tabular">{money(n(m.spend), currency, true)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Section>
        <Section title="Share of spend vs share of leads" icon={Target} color="var(--c5)" description="A medium whose lead share trails its spend share is paying more for less.">
          <Chart spec={{ type: "bar", unit: "%", x: "label", height: 280, data: byM.slice(0, 8).map((m) => ({ label: s(m.medium).replace(/\s*\(.*\)/, ""), spend: (n(m.spend_share) ?? 0) * 100, leads: (n(m.outcome_share) ?? 0) * 100 })), series: [{ key: "spend", label: "Share of spend", color: "var(--c1)" }, { key: "leads", label: "Share of leads", color: "var(--c5)" }] }} />
        </Section>
      </div>

      <Section title="Campaign verdict board" icon={BadgeCheck} color="var(--c5)"
        description={<>Verdicts are computed in code against the spend-weighted median cost per lead of <b className="tabular text-foreground">{money(n(bench.cost_per_outcome_median), currency)}</b>. No verdict under {pct(n(rules.min_spend_share), 0)} of spend, {fmtInt(n(rules.min_days))} days or {fmtInt(n(rules.min_clicks))} clicks. Tap a card for the full reason.</>}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {VERDICTS.map((v) => {
            const list = campaigns.filter((c) => s(c.verdict) === v.key);
            const spend = list.reduce((a, c) => a + (n(c.spend) ?? 0), 0);
            return (
              <div key={v.key} className="rounded-2xl p-3" style={{ background: `color-mix(in oklab, ${v.color} 7%, transparent)` }}>
                <div className="mb-3 flex items-center gap-2">
                  <span className="grid size-7 place-items-center rounded-lg text-white" style={{ background: v.color }}><v.icon className="size-4" /></span>
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold">{v.label} <span className="tabular text-muted-foreground">· {list.length}</span></p>
                    <p className="truncate text-[11px] text-muted-foreground">{money(spend, currency, true)} · {v.blurb}</p>
                  </div>
                </div>
                <div className="space-y-2">
                  {list.length ? list.map((c, i) => <CampaignCard key={i} c={c} currency={currency} color={v.color} />) : <p className="rounded-xl border border-dashed p-3 text-center text-xs text-muted-foreground">None</p>}
                </div>
              </div>
            );
          })}
        </div>
      </Section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-3" title="Narrative leaderboard" icon={Sparkles} color="var(--c2)" description="Creative themes on lead campaigns, cheapest lead first. Themes on reach campaigns are not ranked on CPL.">
          {ranked.length ? (
            <ol className="space-y-2">
              {ranked.slice(0, 12).map((r, i) => (
                <li key={i} className="relative overflow-hidden rounded-xl border p-2.5">
                  <div className="absolute inset-y-0 left-0 opacity-[0.13]" style={{ width: `${Math.max(3, (n(r.cpl)! / worst) * 100)}%`, background: i < 3 ? "var(--c5)" : s(r.verdict) === "drop" ? "var(--c7)" : "var(--c4)" }} />
                  <div className="relative flex items-center gap-3">
                    <span className={cn("grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold tabular", i < 3 ? "brand-gradient text-white" : "bg-muted text-muted-foreground")}>{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{s(r.narrative)}</p>
                      <p className="text-[11px] text-muted-foreground tabular">{plat(r.platform)} · {money(n(r.spend), currency, true)} · CTR {pct(n(r.ctr), 2)} · click → lead {pct(n(r.cvr), 2)}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-display text-sm font-bold tabular">{money(n(r.cpl), currency)}</p>
                      <div className="flex justify-end gap-1">{r.fatigue ? <Badge variant="warning"><Flame />Fatigue</Badge> : null}{verdictBadge(r.verdict)}</div>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-muted-foreground">The platforms returned no creative-level data that can be ranked on cost per lead.</p>}
        </Section>
        <div className="space-y-5 lg:col-span-2">
          <Section title="Audiences saved for the new plan" icon={Users} color="var(--c6)" description="Continue or fix verdicts, cheapest first.">
            {saved.length ? (
              <ul className="space-y-2">
                {saved.slice(0, 7).map((a, i) => (
                  <li key={i} className="rounded-xl border p-2.5">
                    <p className="line-clamp-2 text-xs font-medium leading-snug">{s(a.audience)}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground tabular">
                      <span>{plat(a.platform)}</span><span>CPL <b className="text-foreground">{money(n(a.cpl), currency)}</b></span><span>{fmtInt(n(a.leads))} leads</span>{verdictBadge(a.verdict)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">No audience cleared the bar — or the platforms did not return targeting descriptions.</p>}
          </Section>
          <Section title="Day of week" icon={CalendarDays} color="var(--c4)" description="Cost per lead by weekday.">
            {dow.length ? (
              <div className="flex h-28 items-end gap-1.5">
                {dow.map((d) => {
                  const v = n(d.cpl);
                  return (
                    <div key={s(d.day)} className="flex flex-1 flex-col items-center gap-1" title={`${s(d.day)}: CPL ${money(v, currency)}`}>
                      <span className="text-[10px] tabular text-muted-foreground">{v == null ? "—" : compact(v)}</span>
                      <div className="w-full rounded-t-md" style={{ height: `${v == null ? 2 : Math.max(6, (v / dowMax) * 72)}px`, background: v === dowMin ? "var(--c5)" : v === dowMax ? "var(--c7)" : "var(--c4)", opacity: v == null ? 0.3 : 0.85 }} />
                      <span className="text-[11px] font-semibold">{s(d.day)}</span>
                    </div>
                  );
                })}
              </div>
            ) : <p className="text-sm text-muted-foreground">No weekday data.</p>}
          </Section>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Section title="Learnings" icon={Lightbulb} color="var(--c1)"><PointList items={strs(o.learnings)} color="var(--c1)" empty="No learnings could be drawn from this data." /></Section>
        <Section title="Optimisations for the next campaign" icon={Wrench} color="var(--c5)"><PointList items={strs(o.optimisations)} color="var(--c5)" empty="No optimisations identified." /></Section>
      </div>

      {adsets.length > 0 && (
        <Section title="Ad-set mapping" icon={Users} color="var(--c6)" description="Budget, cost, outcome and the audience each ad set targeted — largest first.">
          <div className="overflow-x-auto scrollbar-thin">
            <Table className="min-w-[760px] text-sm">
              <THead><TR><TH>Ad set</TH><TH>Audience targeted</TH><TH className="text-right">Spend</TH><TH className="text-right">Leads</TH><TH className="text-right">CPL</TH><TH className="text-right">CTR</TH><TH>Verdict</TH></TR></THead>
              <TBody>
                {adsets.slice(0, 14).map((a, i) => (
                  <TR key={i}>
                    <TD><p className="font-medium">{s(a.adset)}</p><p className="text-[11px] text-muted-foreground">{plat(a.platform)} · {s(a.campaign)}</p></TD>
                    <TD className="max-w-[280px] text-xs text-muted-foreground">{s(a.audience) || "—"}</TD>
                    <TD className="text-right tabular">{money(n(a.spend), currency, true)}</TD>
                    <TD className="text-right tabular">{fmtInt(n(a.leads))}</TD>
                    <TD className="text-right font-semibold tabular">{money(n(a.cpl), currency)}</TD>
                    <TD className="text-right tabular">{pct(n(a.ctr), 2)}</TD>
                    <TD title={s(a.reason)}>{verdictBadge(a.verdict)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          {adsets.length > 14 && <p className="mt-2 text-xs text-muted-foreground">Showing 14 of {fmtInt(n(counts.adsets) ?? adsets.length)} ad sets.</p>}
        </Section>
      )}

      <Section title="Final table" icon={Search} color="var(--m-builder)"
        description="Platform → medium → campaign → ad set → narrative, with spend, cost and outcome."
        right={<a href={`/api/past/table?c=${encodeURIComponent(campaignId)}&format=csv`} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted"><Download className="size-3.5" />Full CSV</a>}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by campaign, ad set, narrative…" aria-label="Filter the final table"
              className="h-9 w-full rounded-lg border bg-background pl-8 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring/40" />
          </div>
          <div className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 scrollbar-thin">
            {["all", ...platforms].map((p) => (
              <button key={p} type="button" onClick={() => setPf(p)} className={cn("cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold", pf === p ? "bg-card shadow-sm" : "text-muted-foreground")}>{p === "all" ? "All" : plat(p)}</button>
            ))}
          </div>
        </div>
        <div className="max-h-[440px] overflow-auto rounded-xl border scrollbar-thin">
          <Table className="min-w-[980px] text-[13px]">
            <THead className="sticky top-0 z-10 bg-card"><TR><TH>Platform</TH><TH>Medium</TH><TH>Campaign</TH><TH>Ad set</TH><TH>Narrative</TH><TH className="text-right">Spend</TH><TH className="text-right">CPM</TH><TH className="text-right">CPC</TH><TH className="text-right">CPL</TH><TH className="text-right">Leads</TH></TR></THead>
            <TBody>
              {rows.map((r, i) => (
                <TR key={i}>
                  <TD className="whitespace-nowrap font-medium">{plat(r.platform)}</TD><TD className="whitespace-nowrap">{s(r.medium)}</TD><TD>{s(r.campaign)}</TD>
                  <TD title={s(r.audience)}>{s(r.adset) || "—"}</TD><TD>{s(r.narrative) || "—"}</TD>
                  <TD className="text-right tabular">{money(n(r.spend), currency)}</TD><TD className="text-right tabular">{money(n(r.cpm), currency)}</TD><TD className="text-right tabular">{money(n(r.cpc), currency)}</TD>
                  <TD className="text-right font-semibold tabular">{money(n(r.cpl), currency)}</TD><TD className="text-right tabular">{fmt(n(r.leads))}</TD>
                </TR>
              ))}
              {!rows.length && <TR><TD colSpan={10} className="py-8 text-center text-muted-foreground">No line matches this filter.</TD></TR>}
            </TBody>
          </Table>
        </div>
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          {isRec(trunc.final_table) ? <AlertTriangle className="size-3.5 text-amber-500" /> : null}
          Showing {fmtInt(rows.length)} of {fmtInt(n(o.final_table_rows) ?? final.length)} lines{isRec(trunc.final_table) ? " (largest by spend) — the CSV has every line" : ""}. A dash means the ratio has a zero denominator.
        </p>
      </Section>
    </div>
  );
}
