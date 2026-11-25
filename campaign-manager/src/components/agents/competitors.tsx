"use client";
import * as React from "react";
import { Activity, BadgeCheck, CalendarRange, Clapperboard, Eye, EyeOff, FlaskConical, Layers, Lightbulb, Megaphone, MessageSquareQuote, Radio, Scale, ShieldAlert, Swords, Table2, ThumbsDown, ThumbsUp, Timer, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Chart, Donut, PALETTE } from "@/components/ui/charts";
import { money } from "@/lib/utils";

/**
 * Agent 4 — Competitors. Every money figure on this view is a low–high range with its basis badge:
 * observed (printed by the source), estimated (method stated) or assumed (no own cost to anchor on).
 */

type R = Record<string, unknown>;
const rec = (v: unknown): R => (v && typeof v === "object" && !Array.isArray(v) ? (v as R) : {});
const arr = <X = R,>(v: unknown): X[] => (Array.isArray(v) ? (v.filter((x) => x != null) as X[]) : []);
const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);
const strs = (v: unknown) => arr<unknown>(v).map(s).filter(Boolean);
const pct = (v: unknown) => (n(v) == null ? "—" : `${Math.round(n(v)! * 100)}%`);
const int = (v: unknown) => (n(v) == null ? "—" : Math.round(n(v)!).toLocaleString("en-IN"));

function BasisBadge({ basis }: { basis: unknown }) {
  const b = s(basis) || "estimated";
  return <Badge variant={b === "observed" ? "success" : b === "assumed" ? "danger" : "warning"}>{b}</Badge>;
}
function Tile({ icon: Icon, label, value, sub, color, badge }: { icon: typeof Eye; label: string; value: React.ReactNode; sub?: React.ReactNode; color: string; badge?: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="size-[18px]" /></span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span className="truncate">{label}</span>{badge && <BasisBadge basis={badge} />}</p>
          <p className="font-display text-xl font-bold leading-tight tabular sm:text-2xl">{value}</p>
          {sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
/** A low–high range drawn as a floating bar on a shared scale — never a single point. */
function RangeBar({ low, high, max, color }: { low: number | null; high: number | null; max: number; color: string }) {
  if (low == null || high == null || max <= 0) return <div className="h-2.5 rounded-full bg-muted" />;
  const l = Math.max(0, (low / max) * 100), w = Math.max(1.5, ((high - low) / max) * 100);
  return (
    <div className="relative h-2.5 rounded-full bg-muted">
      <div className="absolute inset-y-0 rounded-full" style={{ left: `${l}%`, width: `${Math.min(100 - l, w)}%`, background: `linear-gradient(90deg, color-mix(in oklab, ${color} 45%, transparent), ${color})` }} />
    </div>
  );
}
const Dot = ({ color }: { color: string }) => <span className="mt-[7px] size-1.5 shrink-0 rounded-full" style={{ background: color }} />;
function List({ items, color }: { items: string[]; color: string }) {
  return <ul className="space-y-1.5">{items.map((t, i) => <li key={i} className="flex gap-2 text-[13px] leading-relaxed"><Dot color={color} /><span>{t}</span></li>)}</ul>;
}

export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const [allRows, setAllRows] = React.useState(false);
  const [showMethod, setShowMethod] = React.useState(false);
  const comps = arr(o.competitors);
  if (!Array.isArray(o.competitors) && !o.coverage) return null; // stub / failed run
  const cur = s(o.currency) || "INR";
  const totals = rec(o.totals), win = rec(o.window), cov = rec(o.coverage), est = rec(totals.est_monthly_spend), proxy = rec(o.proxy_rule), ins = rec(o.insights), vs = rec(o.vs_own);
  const byMedium = arr(o.by_medium), themes = arr(o.themes), timeline = arr(o.timeline), finalTable = arr(o.final_table), worked = arr(o.what_worked), dropped = arr(o.what_dropped), clusters = arr(o.narrative_clusters), formats = arr(o.formats);
  const gaps = strs(cov.gaps), sources = arr(cov.sources);
  const nAds = n(totals.ads) ?? 0;
  const longD = n(proxy.long_run_days) ?? 60, shortD = n(proxy.short_run_days) ?? 14;
  const rng = (lo: unknown, hi: unknown) => (n(lo) == null || n(hi) == null ? "—" : `${money(n(lo), cur, true)} – ${money(n(hi), cur, true)}`);
  const color = (i: number) => PALETTE[i % PALETTE.length];
  const maxAds = Math.max(1, ...comps.map((c) => n(c.ads_observed) ?? 0));
  const maxSpend = Math.max(0, ...comps.map((c) => n(rec(c.est_monthly_spend).high) ?? 0));
  const maxMed = Math.max(0, ...byMedium.map((m) => n(m.spend_high) ?? 0));
  const demo = o.is_demo_data === true;
  const anchors = new Set(byMedium.map((m) => s(m.cost_anchor)));

  return (
    <div className="space-y-4">
      {/* honesty banner */}
      <Card className="overflow-hidden">
        <div className="hero-gradient p-5 text-white sm:p-6">
          <p className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/75">
            <Swords className="size-4" /> Six months of competitor advertising
            {s(win.from) && <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] normal-case tracking-normal">{s(win.from)} → {s(win.to)}</span>}
            {demo && <span className="rounded-full bg-white/25 px-2 py-0.5 text-[10px] tracking-wide">Demo · synthetic ads</span>}
          </p>
          <p className="mt-2 max-w-4xl text-[15px] leading-relaxed">{s(o.summary) || "No summary was written."}</p>
          <div className="mt-4 grid gap-2 text-[12px] sm:grid-cols-3">
            <div className="rounded-xl bg-white/12 p-3"><p className="flex items-center gap-1.5 font-semibold"><Eye className="size-3.5" /> Observed</p><p className="mt-0.5 text-white/80">Ads, formats, dates, landing pages, copy — read from public ad libraries.</p></div>
            <div className="rounded-xl bg-white/12 p-3"><p className="flex items-center gap-1.5 font-semibold"><Scale className="size-3.5" /> Estimated</p><p className="mt-0.5 text-white/80">Spend, CPM, CPC — always a low–high range with the method stated.</p></div>
            <div className="rounded-xl bg-white/12 p-3"><p className="flex items-center gap-1.5 font-semibold"><EyeOff className="size-3.5" /> Not public</p><p className="mt-0.5 text-white/80">Competitor CPL, leads, sales, targeting, real campaign structure.</p></div>
          </div>
        </div>
      </Card>

      {nAds === 0 && (
        <Card className="border-amber-500/40 bg-amber-500/5"><CardContent className="flex gap-3 p-4 text-sm">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <div><p className="font-semibold">No competitor ads were observed.</p><p className="text-muted-foreground">Nothing is estimated or filled in. See “What was read” below for the reason per source.</p></div>
        </CardContent></Card>
      )}

      {/* KPI tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Tile icon={Megaphone} label="Ads observed" value={int(nAds)} sub={`${int(totals.competitors_with_ads)} of ${int(totals.competitors)} competitors`} color="var(--c1)" badge="observed" />
        <Tile icon={Radio} label="Live now" value={int(totals.active)} sub={nAds ? `${Math.round(((n(totals.active) ?? 0) / nAds) * 100)}% of observed` : undefined} color="var(--c5)" badge="observed" />
        <Tile icon={Layers} label="Mediums in use" value={int(totals.mediums)} sub={`${int(totals.platforms)} platform(s) with a public library`} color="var(--c3)" badge="observed" />
        <Tile icon={Timer} label="Median ad run" value={n(totals.median_days) != null ? `${int(totals.median_days)} d` : "—"} sub={`${int(totals.long_running)} kept ≥${longD} d`} color="var(--c6)" badge="observed" />
        <Tile icon={FlaskConical} label={`Ended inside ${shortD} d`} value={int(totals.short_lived)} sub="proxy for tested-and-dropped" color="var(--c7)" badge="observed" />
        <Tile icon={Wallet} label="Combined media / month" value={<span className="text-base sm:text-lg">{rng(est.low, est.high)}</span>} sub="range, not a measurement" color="var(--c4)" badge={s(est.basis) || "estimated"} />
      </div>

      {/* competitor comparison */}
      {comps.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Swords className="size-5 text-[var(--c1)]" /> Competitor comparison</CardTitle>
            <CardDescription>Bar = ads observed. The lighter track is the estimated monthly media range on one shared scale.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 lg:grid-cols-2">
            {comps.map((c, i) => {
              const ms = rec(c.est_monthly_spend), ads = n(c.ads_observed) ?? 0, fm = Object.entries(rec(c.formats)).map(([k, v]) => [k, n(v) ?? 0] as const);
              const ft = fm.reduce((a, [, v]) => a + v, 0) || 1;
              return (
                <div key={i} className="rounded-2xl border p-4" style={{ borderLeft: `4px solid ${color(i)}` }}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-display text-base font-semibold">{s(c.name)}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-semibold text-foreground tabular">{ads}</span> ads · <span className="tabular">{int(c.active_ads)}</span> live · median <span className="tabular">{int(c.median_days)}</span> d</p>
                  </div>
                  <div className="mt-2 h-2.5 rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${(ads / maxAds) * 100}%`, background: color(i) }} /></div>
                  <div className="mt-3 flex items-center justify-between gap-2 text-xs"><span className="text-muted-foreground">Media / month</span><span className="flex items-center gap-1.5 font-semibold tabular">{rng(ms.low, ms.high)} <BasisBadge basis={ms.basis} /></span></div>
                  <div className="mt-1"><RangeBar low={n(ms.low)} high={n(ms.high)} max={maxSpend} color={color(i)} /></div>
                  {fm.length > 0 && (
                    <div className="mt-3">
                      <div className="flex h-2 overflow-hidden rounded-full">{fm.map(([k, v], j) => <div key={k} title={`${k}: ${v}`} style={{ width: `${(v / ft) * 100}%`, background: PALETTE[(j + 2) % PALETTE.length] }} />)}</div>
                      <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">{fm.map(([k, v], j) => <span key={k} className="flex items-center gap-1"><span className="size-1.5 rounded-full" style={{ background: PALETTE[(j + 2) % PALETTE.length] }} />{k} {v}</span>)}</p>
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap gap-1">{strs(c.narratives).slice(0, 4).map((t) => <Badge key={t} variant="default">{t}</Badge>)}{strs(c.platforms_tagged).map((t) => <Badge key={t} variant="outline">tag: {t}</Badge>)}</div>
                  <ul className="mt-3 space-y-1">{strs(c.takeaways).slice(0, 4).map((t, k) => <li key={k} className="flex gap-2 text-[12.5px] leading-relaxed text-muted-foreground"><Dot color={color(i)} /><span>{t}</span></li>)}</ul>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {nAds > 0 && (
        <>
          {/* medium mix */}
          <div className="grid gap-4 lg:grid-cols-5">
            <Card className="lg:col-span-2"><CardHeader><CardTitle className="flex items-center gap-2"><Layers className="size-5 text-[var(--c3)]" /> Medium mix</CardTitle><CardDescription>Share of observed ads.</CardDescription></CardHeader>
              <CardContent><Donut data={byMedium.map((m) => ({ label: `${s(m.platform)} · ${s(m.medium)}`, value: n(m.ads) ?? 0 }))} unit="count" height={230} /></CardContent></Card>
            <Card className="lg:col-span-3"><CardHeader><CardTitle className="flex items-center gap-2"><Wallet className="size-5 text-[var(--c4)]" /> Media and cost by medium</CardTitle>
              <CardDescription>{anchors.has("own") ? "CPM / CPC anchored on your own measured cost ×0.7–1.4." : "You have no measured cost to anchor on — category assumptions are used."} Competitor CPL is not public.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {byMedium.map((m, i) => (
                  <div key={i}>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-sm">
                      <span className="font-medium">{s(m.platform)} · {s(m.medium)} <span className="text-xs font-normal text-muted-foreground">· {int(m.ads)} ads · {int(m.n_competitors)} competitor(s)</span></span>
                      <span className="flex items-center gap-1.5 text-xs font-semibold tabular">{rng(m.spend_low, m.spend_high)} <BasisBadge basis={m.basis} /></span>
                    </div>
                    <div className="mt-1"><RangeBar low={n(m.spend_low)} high={n(m.spend_high)} max={maxMed} color={color(i)} /></div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground">
                      {n(m.cpm_low) != null && <span>CPM {money(n(m.cpm_low), cur)}–{money(n(m.cpm_high), cur)}</span>}
                      {n(m.cpc_low) != null && <span>CPC {money(n(m.cpc_low), cur)}–{money(n(m.cpc_high), cur)}</span>}
                      <span>CPL not public</span><BasisBadge basis={m.cost_basis} />
                    </p>
                  </div>
                ))}
              </CardContent></Card>
          </div>

          {/* timeline */}
          <Card><CardHeader><CardTitle className="flex items-center gap-2"><CalendarRange className="size-5 text-[var(--c6)]" /> Activity timeline</CardTitle><CardDescription>Ads live in each month, by competitor (observed). First and last months are partial.</CardDescription></CardHeader>
            <CardContent><Chart spec={{ type: "stacked", data: timeline, x: "label", series: comps.map((c, i) => ({ key: s(c.name), label: s(c.name), color: color(i) })), unit: "count", height: 260 }} /></CardContent></Card>

          {/* narratives */}
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><MessageSquareQuote className="size-5 text-[var(--c2)]" /> Narrative themes</CardTitle>
              <CardDescription>Green = share of the theme's ads kept ≥{longD} days (proxy for “worked”). Red = share ended inside {shortD} days (proxy for “dropped”).</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              {strs(ins.narratives).length > 0 && <List items={strs(ins.narratives)} color="var(--c2)" />}
              <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
                {themes.slice(0, 12).map((t, i) => (
                  <div key={i}>
                    <div className="flex items-baseline justify-between gap-2 text-sm"><span className="truncate font-medium">{s(t.theme)}</span><span className="shrink-0 text-xs text-muted-foreground tabular">{int(t.ads)} ads · {pct(t.share)} · median {int(t.median_days)} d</span></div>
                    <div className="mt-1 flex h-2 overflow-hidden rounded-full bg-muted">
                      <div style={{ width: `${(n(t.long_run_rate) ?? 0) * 100}%`, background: "var(--c5)" }} />
                      <div className="ml-auto" style={{ width: `${(n(t.short_run_rate) ?? 0) * 100}%`, background: "var(--c7)" }} />
                    </div>
                    <p className="mt-1 truncate text-[11px] text-muted-foreground">“{s(t.example) || "—"}” · {strs(t.competitors).join(", ")}</p>
                  </div>
                ))}
              </div>
              {clusters.length > 0 && <div><p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Message clusters · TF-IDF + k-means over the ad copy</p>
                <div className="flex flex-wrap gap-1.5">{clusters.slice(0, 8).map((k, i) => <span key={i} className="rounded-lg border px-2 py-1 text-[11px]"><span className="font-semibold" style={{ color: color(i) }}>{s(k.label)}</span> <span className="text-muted-foreground">· {int(k.ads)} ads · {int(k.median_days)} d</span></span>)}</div></div>}
              {formats.length > 0 && <div><p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Clapperboard className="size-3.5" /> Creative formats</p>
                <div className="flex flex-wrap gap-1.5">{formats.map((f, i) => <Badge key={i} variant="default">{s(f.format)} · {pct(f.share)} · median {int(f.median_days)} d</Badge>)}</div></div>}
            </CardContent>
          </Card>

          {/* worked / dropped */}
          <div className="grid gap-4 lg:grid-cols-2">
            {[{ title: "Kept longest — proxy for what worked", icon: ThumbsUp, rows: worked, tint: "var(--c5)", notes: strs(ins.what_worked), empty: `No ad ran ≥${longD} days in the window.` },
              { title: "Ended fastest — proxy for what did not", icon: ThumbsDown, rows: dropped, tint: "var(--c7)", notes: strs(ins.what_did_not), empty: `No ad ended inside ${shortD} days.` }].map((g) => (
              <Card key={g.title} className="glow-card" style={{ "--glow": g.tint } as React.CSSProperties}>
                <CardHeader><CardTitle className="flex items-center gap-2"><g.icon className="size-5" style={{ color: g.tint }} /> {g.title}</CardTitle><CardDescription>Longevity is a proxy. Results are not public.</CardDescription></CardHeader>
                <CardContent className="space-y-2">
                  {g.notes.length > 0 && <List items={g.notes} color={g.tint} />}
                  {g.rows.length ? g.rows.slice(0, 6).map((w, i) => (
                    <div key={i} className="flex items-start gap-3 rounded-xl border p-3">
                      <span className="grid h-9 min-w-11 shrink-0 place-items-center rounded-lg px-1.5 text-xs font-bold text-white tabular" style={{ background: g.tint }}>{int(w.days)} d</span>
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{s(w.headline) || s(w.body) || "(no copy published)"}</p>
                        <p className="truncate text-[11px] text-muted-foreground">{s(w.competitor)} · {s(w.platform)} · {s(w.medium)} · {s(w.format)} · {s(w.theme)}{w.active === true ? " · still live" : ""}</p></div>
                    </div>
                  )) : <p className="text-sm text-muted-foreground">{g.empty}</p>}
                </CardContent>
              </Card>
            ))}
          </div>

          {/* the final table */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Table2 className="size-5 text-[var(--m-builder)]" /> Platform → medium → campaign → ad set → narrative</CardTitle>
              <CardDescription>Campaigns and ad sets are not public: rows group each competitor's ads by landing page, theme and format (inferred). Spend is a range.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="scrollbar-thin -mx-1 overflow-x-auto">
                <Table className="min-w-[980px] text-[12.5px]">
                  <THead><TR><TH>Competitor</TH><TH>Platform · medium</TH><TH>Campaign <Badge variant="muted">inferred</Badge></TH><TH>Ad set <Badge variant="muted">inferred</Badge></TH><TH>Narrative</TH><TH className="text-right">Media in window</TH><TH>Cost</TH><TH>Outcome (proxy)</TH></TR></THead>
                  <TBody>
                    {(allRows ? finalTable : finalTable.slice(0, 12)).map((r, i) => (
                      <TR key={i}>
                        <TD className="font-medium">{s(r.competitor)}</TD>
                        <TD className="whitespace-nowrap">{s(r.platform)} · {s(r.medium)}</TD>
                        <TD className="max-w-56">{s(r.campaign)}</TD>
                        <TD className="max-w-44 text-muted-foreground">{s(r.adset)}</TD>
                        <TD className="max-w-56">“{s(r.narrative)}”</TD>
                        <TD className="whitespace-nowrap text-right tabular"><span className="font-semibold">{rng(r.spend_low, r.spend_high)}</span><br /><BasisBadge basis={r.basis} /></TD>
                        <TD className="max-w-64 text-[11.5px] text-muted-foreground">{s(r.cost_note)}</TD>
                        <TD className="max-w-64 text-[11.5px] text-muted-foreground">{s(r.outcome_note)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
              {finalTable.length > 12 && <div className="mt-3 flex justify-center"><Button variant="outline" size="sm" onClick={() => setAllRows((v) => !v)}>{allRows ? "Show fewer rows" : `Show all ${finalTable.length} rows`}</Button></div>}
            </CardContent>
          </Card>
        </>
      )}

      {/* learnings + own record */}
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3"><CardHeader><CardTitle className="flex items-center gap-2"><Lightbulb className="size-5 text-[var(--c4)]" /> Learnings</CardTitle>{s(o.learnings_basis) && <CardDescription>{s(o.learnings_basis)}</CardDescription>}</CardHeader>
          <CardContent>{strs(o.learnings).length ? <List items={strs(o.learnings)} color="var(--c4)" /> : <p className="text-sm text-muted-foreground">Nothing to learn from yet — no ads were observed.</p>}</CardContent></Card>
        <Card className="lg:col-span-2"><CardHeader><CardTitle className="flex items-center gap-2"><Activity className="size-5 text-[var(--c5)]" /> Against your own record</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-[13px]">
            {vs.has_own_data === true ? (
              <>
                <p>Your connected history: <span className="font-semibold">{strs(vs.own_platforms).join(", ") || "—"}</span>{n(vs.own_monthly_spend) != null && <> · <span className="font-semibold tabular">{money(n(vs.own_monthly_spend), cur, true)}</span> a month <Badge variant="success">measured</Badge></>}</p>
                {strs(vs.competitor_only_platforms).length > 0 && <p className="rounded-lg bg-amber-500/10 px-3 py-2">Competitors are on <span className="font-semibold">{strs(vs.competitor_only_platforms).join(", ")}</span>, where you have no recorded spend.</p>}
                {strs(vs.own_only_platforms).length > 0 && <p className="text-muted-foreground">You buy {strs(vs.own_only_platforms).join(", ")}, which have no public ad library — competitor absence there is unknown, not confirmed.</p>}
                {strs(ins.white_space).length > 0 && <List items={strs(ins.white_space)} color="var(--c5)" />}
              </>
            ) : <p className="text-muted-foreground">No ad-account history is stored for this brand, so competitor costs could not be anchored on your own CPM / CPC. Category assumptions were used and are labelled <Badge variant="danger">assumed</Badge>.</p>}
          </CardContent></Card>
      </div>

      {/* coverage + method */}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><BadgeCheck className="size-5 text-[var(--c3)]" /> What was read — and what was not</CardTitle></CardHeader>
        <CardContent className="grid gap-5 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sources</p>
            {sources.length ? <ul className="space-y-1.5">{sources.map((x, i) => (
              <li key={i} className="flex items-start justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
                <span className="min-w-0"><span className="font-semibold">{s(x.competitor)}</span> · {s(x.source)}<span className="block truncate text-[11px] text-muted-foreground">{s(x.method)}{s(x.note) ? ` — ${s(x.note)}` : ""}</span></span>
                <Badge variant={(n(x.ads) ?? 0) > 0 ? "success" : "muted"}>{int(x.ads)} ads</Badge>
              </li>))}</ul> : <p className="text-sm text-muted-foreground">No source returned anything.</p>}
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Not obtained</p>
            {gaps.length ? <List items={gaps} color="#f59e0b" /> : <p className="text-sm text-muted-foreground">No gap was recorded.</p>}
          </div>
          {strs(o.assumptions).length > 0 && (
            <div className="lg:col-span-2">
              <Button variant="ghost" size="sm" onClick={() => setShowMethod((v) => !v)}>{showMethod ? "Hide" : "Show"} how the estimates are made</Button>
              {showMethod && <div className="mt-2 rounded-xl border bg-muted/40 p-4"><List items={strs(o.assumptions)} color="var(--c4)" /></div>}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
