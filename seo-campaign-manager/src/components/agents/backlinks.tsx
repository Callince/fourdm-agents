"use client";
import * as React from "react";
import { Anchor, Crosshair, GitCompareArrows, Link2, LinkIcon, Recycle, ShieldAlert, Target, TrendingUp, Unlink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart, Donut } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActionsCard, BasisBadge, CoverageCard, Empty, Kpi, NarrativeCard, Scroll, Section, arr, monthLabel, n, num, rec, s, share, strs } from "./algorithms";

/** Agent 8 — Backlinks and authority. Every count is from a third-party link index and is labelled as an estimate. */
export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const b = rec(o.brand), vel = rec(o.velocity);
  const comps = arr(o.competitors), targets = arr(o.targets), intersect = arr(o.intersect), patterns = arr(o.category_patterns), risks = arr(o.risks);
  const [prio, setPrio] = React.useState(0);
  const monthly = arr(b.new_lost_monthly), trend = arr(b.trend), reclaim = arr(b.reclaim), toxic = arr(b.toxic);
  const has = o.has_data === true || n(b.ref_domains) != null;
  const shownT = targets.filter((t) => !prio || n(t.priority) === prio);
  const cross = rec(o.cross_check);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <Kpi icon={Link2} label="Referring domains" value={num(b.ref_domains)} sub={has ? `${num(b.dr50_plus)} at DR 50+` : "no link source connected"} color="var(--c1)" />
        <Kpi icon={TrendingUp} label="Authority (DR)" value={num(b.dr)} sub={s(o.authority_source) ? `source: ${s(o.authority_source)}` : undefined} color="var(--c6)" />
        <Kpi icon={LinkIcon} label="Followed share" value={share(b.dofollow_share)} sub="of referring domains" color="var(--c5)" />
        <Kpi icon={Anchor} label="Links to deep pages" value={share(b.deep_link_share)} sub="not the home page" color="var(--c3)" />
        <Kpi icon={Target} label="Needed per month" value={num(vel.needed_per_month)} sub={n(vel.current_new_per_month) != null ? `now gaining ${num(vel.current_new_per_month, 1)}, losing ${num(vel.current_lost_per_month, 1)}` : "new referring domains"} color="var(--c2)" />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><BasisBadge basis={o.basis} /><span>Link counts and Domain Rating come from a link index — an estimate of the web&apos;s links, not a first-party measurement.</span>
        {n(cross.dataforseo_ref_domains) != null && <span className="rounded-lg bg-muted px-2 py-1">Ahrefs {num(cross.ahrefs_ref_domains)} · DataForSEO {num(cross.dataforseo_ref_domains)} referring domains — shown side by side, not averaged</span>}</div>
      <NarrativeCard o={o} color="var(--c1)" />
      {!has ? <Empty>No backlink data is stored for this brand. Connect Ahrefs or DataForSEO on the Connect page and run this agent again — nothing here is estimated in the meantime.</Empty> : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title="New and lost referring domains" description="By month, last 12 months." icon={Unlink} color="var(--c5)">
              <Chart spec={{ type: "bar", data: monthly.map((m) => ({ month: monthLabel(m.month), new: n(m.new) ?? 0, lost: n(m.lost) ?? 0 })), x: "month", series: [{ key: "new", label: "New", color: "var(--c5)" }, { key: "lost", label: "Lost", color: "var(--c7)" }], unit: "count", height: 220 }} />
            </Section>
            <Section title="Live referring domains over time" description="Running count at each month end." icon={TrendingUp} color="var(--c1)">
              <Chart spec={{ type: "area", data: trend.map((m) => ({ month: monthLabel(m.month), ref_domains: n(m.ref_domains) ?? 0 })), x: "month", series: [{ key: "ref_domains", label: "Referring domains" }], unit: "count", height: 220 }} />
            </Section>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Section title="Anchor mix" description="Share of referring domains by kind of anchor." icon={Anchor} color="var(--c4)">
              {arr(b.anchor_mix).length ? <Donut data={arr(b.anchor_mix).map((m) => ({ label: s(m.kind), value: n(m.ref_domains) ?? 0 }))} height={170} /> : <Empty>No anchors recorded.</Empty>}
            </Section>
            <Section title="Kinds of linking site" description="Recognised from the domain name." icon={Link2} color="var(--c3)">
              <BarList color="var(--c3)" items={arr(b.link_types).slice(0, 8).map((t) => ({ label: s(t.type), value: n(t.ref_domains) ?? 0, sub: n(t.median_dr) != null ? `median DR ${num(t.median_dr)}` : undefined }))} />
            </Section>
            <Section title="Authority spread" description="Referring domains by DR band." icon={TrendingUp} color="var(--c6)">
              <BarList color="var(--c6)" items={arr(b.dr_bands).map((t) => ({ label: s(t.band), value: n(t.ref_domains) ?? 0 }))} />
            </Section>
          </div>
        </>
      )}
      {comps.length > 0 && (
        <Section title="Competitors and the gap" description="Positive gap = the competitor has more referring domains than the brand." icon={GitCompareArrows} color="var(--c2)">
          <Scroll><Table>
            <THead><TR><TH>Domain</TH><TH className="text-right">Referring domains</TH><TH className="text-right">Authority</TH><TH className="text-right">Gap</TH><TH className="text-right">DR 50+</TH><TH className="text-right">Followed</TH><TH className="text-right">Deep links</TH></TR></THead>
            <TBody>
              {has && <TR className="bg-primary/5 font-semibold"><TD>The brand</TD><TD className="text-right tabular">{num(b.ref_domains)}</TD><TD className="text-right tabular">{num(b.dr)}</TD><TD className="text-right">—</TD><TD className="text-right tabular">{num(b.dr50_plus)}</TD><TD className="text-right tabular">{share(b.dofollow_share)}</TD><TD className="text-right tabular">{share(b.deep_link_share)}</TD></TR>}
              {comps.map((c) => <TR key={s(c.domain)}><TD><span className="font-medium">{s(c.name)}</span><span className="block text-xs text-muted-foreground">{s(c.domain)}{c.kind === "discovered" ? " · discovered" : ""}</span></TD><TD className="text-right tabular">{num(c.ref_domains)}</TD><TD className="text-right tabular">{num(c.dr)}</TD>
                <TD className={cn("text-right font-semibold tabular", (n(c.gap) ?? 0) > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400")}>{n(c.gap) == null ? "—" : `${n(c.gap)! > 0 ? "+" : ""}${num(c.gap)}`}</TD><TD className="text-right tabular">{num(c.dr50_plus)}</TD><TD className="text-right tabular">{share(c.dofollow_share)}</TD><TD className="text-right tabular">{share(c.deep_link_share)}</TD></TR>)}
            </TBody>
          </Table></Scroll>
          {s(vel.basis) && <p className="mt-3 rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground"><b className="text-foreground">Velocity:</b> {s(vel.basis)}</p>}
        </Section>
      )}
      {patterns.length > 0 && (
        <Section title="What kinds of sites link in this category" description="Average per competitor against the brand; how such a link is earned." icon={Crosshair} color="var(--c4)">
          <Scroll><Table>
            <THead><TR><TH>Kind of site</TH><TH className="text-right">Avg per competitor</TH><TH className="text-right">Brand</TH><TH>Gap</TH><TH>How it is earned</TH></TR></THead>
            <TBody>{patterns.map((p) => <TR key={s(p.type)}><TD className="font-medium capitalize">{s(p.type)}</TD><TD className="text-right tabular">{num(p.avg_per_competitor, 1)}</TD><TD className="text-right tabular">{num(p.brand_ref_domains)}</TD><TD>{p.under_represented === true ? <Badge variant="danger">Under-represented</Badge> : <Badge variant="success">In line</Badge>}</TD><TD className="min-w-[240px] text-[13px] text-muted-foreground">{s(p.method)}</TD></TR>)}</TBody>
          </Table></Scroll>
        </Section>
      )}
      {targets.length > 0 && (
        <Section title={`Target list (${num(o.targets_total ?? targets.length)} domains; ${num(o.intersect_total ?? intersect.length)} link to two or more competitors)`} description="Domains that link to competitors and not to the brand — relevance, authority, why and how." icon={Target} color="var(--c1)"
          right={<div className="flex gap-1">{[0, 1, 2, 3].map((p) => <button key={p} onClick={() => setPrio(p)} className={cn("rounded-lg px-2 py-1 text-xs font-semibold", prio === p ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{p ? `P${p}` : "All"}</button>)}</div>}>
          <Scroll className="max-h-[460px] overflow-y-auto"><Table>
            <THead><TR><TH>Domain</TH><TH className="text-right">DR</TH><TH>Kind</TH><TH>Relevance</TH><TH>Why</TH><TH>Method</TH><TH>Priority</TH></TR></THead>
            <TBody>{shownT.map((t) => <TR key={s(t.domain)}><TD className="font-medium">{s(t.domain)}</TD><TD className="text-right tabular">{num(t.dr)}</TD><TD className="capitalize">{s(t.type)}</TD><TD><Badge variant={t.relevance === "high" ? "success" : t.relevance === "medium" ? "info" : "muted"}>{s(t.relevance)}</Badge></TD>
              <TD className="min-w-[220px] text-[13px] text-muted-foreground">{s(t.why)}</TD><TD className="min-w-[220px] text-[13px]">{s(t.method)}</TD><TD><Badge variant={n(t.priority) === 1 ? "danger" : n(t.priority) === 2 ? "warning" : "muted"}>P{num(t.priority)}</Badge></TD></TR>)}</TBody>
          </Table></Scroll>
        </Section>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {reclaim.length > 0 && (
          <Section title={`Reclaimable links (${reclaim.length})`} description="Broken linked URLs and lost links from DR 30+ sites." icon={Recycle} color="var(--c5)">
            <ul className="max-h-80 space-y-2 overflow-y-auto pr-1 scrollbar-thin">{reclaim.map((r, i) => <li key={i} className="rounded-xl border p-2.5 text-[13px]"><div className="flex flex-wrap items-center gap-2"><b>{s(r.ref_domain)}</b><Badge variant="muted">DR {num(r.dr)}</Badge><Badge variant={r.kind === "lost link" ? "warning" : "danger"}>{s(r.kind)}</Badge></div><p className="mt-1 break-all text-muted-foreground">{s(r.target_url) || "(linked URL not recorded)"}</p><p className="mt-0.5">{s(r.fix)}</p></li>)}</ul>
          </Section>
        )}
        <Section title="Risks — flagged, never recommended" description="Paid links, exchanges and private networks are link spam under the engines' policies." icon={ShieldAlert} color="var(--c7)">
          <ul className="space-y-2 text-[13px]">
            {risks.map((r, i) => <li key={i} className="rounded-xl bg-rose-500/8 p-2.5"><span className="flex items-center gap-2 font-semibold">{s(r.risk)}<Badge variant={r.severity === "high" ? "danger" : "warning"}>{s(r.severity)}</Badge></span><span className="text-muted-foreground">{s(r.detail)}</span></li>)}
            {!risks.length && has && <li className="text-muted-foreground">No risk pattern was found in the stored profile.</li>}
            {strs(o.never).map((x, i) => <li key={`n${i}`} className="flex gap-2 text-muted-foreground"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-rose-500" />Never: {x}</li>)}
          </ul>
          {toxic.length > 0 && <p className="mt-3 text-xs text-muted-foreground">Low-quality referring domains: {toxic.slice(0, 6).map((t) => s(t.ref_domain)).join(", ")}{toxic.length > 6 ? ` and ${toxic.length - 6} more` : ""}.</p>}
        </Section>
      </div>
      {arr(o.roadmap).length > 0 && n(vel.needed_per_month) != null && (
        <Section title="Authority roadmap by month" icon={TrendingUp} color="var(--c2)" right={<BasisBadge basis="assumed" />}>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{arr(o.roadmap).map((r) => <div key={s(r.month)} className="rounded-xl border p-3"><p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{monthLabel(r.month)}</p><p className="mt-1 font-display text-lg font-bold tabular">+{num(r.new_ref_domains_target)} <span className="text-xs font-normal text-muted-foreground">referring domains</span></p><p className="mt-1 text-[13px] text-muted-foreground">{s(r.focus)}</p></div>)}</div>
        </Section>
      )}
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
