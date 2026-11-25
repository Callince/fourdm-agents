"use client";
import * as React from "react";
import { BadgeCheck, CircleCheck, CircleX, Fingerprint, MessageSquareWarning, ScanSearch, ShieldCheck, Star, TriangleAlert, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActionsCard, CoverageCard, Empty, Kpi, Meter, NarrativeCard, Scroll, Section, StatusBadge, arr, n, num, rec, s, strs } from "./algorithms";

const SIG: [string, string, string][] = [["site_trust", "Site trust", "var(--c1)"], ["review_rating", "Review rating", "var(--c4)"], ["review_volume", "Review volume", "var(--c5)"], ["authority", "Authority", "var(--c6)"], ["brand_serp", "Brand SERP", "var(--c2)"], ["entity", "Entity", "var(--c3)"]];
const Icon = ({ status }: { status: unknown }) => (status === "pass" ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : status === "fail" ? <CircleX className="mt-0.5 size-4 shrink-0 text-rose-500" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />);
const KIND: Record<string, "success" | "danger" | "info" | "warning" | "muted"> = { own: "success", competitor: "danger", "review / forum": "warning", "social / reference": "info", other: "muted" };

/** Agent 16 — E-E-A-T, entity and brand reputation. A signal that could not be read shows "—", never a fail. */
export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const card = arr(o.scorecard), signals = arr(o.site_signals), entity = arr(o.entity), reviews = arr(o.reviews);
  const serp = rec(o.brand_serp), kws = arr(serp.keywords);
  const [k, setK] = React.useState(0);
  const me = card.find((c) => c.is_brand === true);
  const cur = kws[Math.min(k, kws.length - 1)];
  const g = reviews[0];
  const pass = signals.filter((x) => x.status === "pass").length;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi icon={Trophy} label="Trust & entity score" value={num(me?.score, 0)} sub={me ? `${num(me.signals_measured)} of ${num(me.signals_total)} signals measured` : "not measured"} color="var(--c1)" />
        <Kpi icon={ShieldCheck} label="Trust signals in place" value={signals.length ? `${pass} / ${signals.length}` : "—"} sub={signals.length ? `${num(o.crawl_pages)} pages read` : "site crawl has not run"} color="var(--c5)" />
        <Kpi icon={ScanSearch} label="Own results on the brand search" value={cur ? `${num(cur.own_top10)} / 10` : "—"} sub={cur ? `“${s(cur.keyword)}”${cur.owns_position_1 === true ? " · holds position 1" : " · not position 1"}` : "results page not read"} color="var(--c2)" />
        <Kpi icon={Star} label="Google reviews" value={g ? num(g.count) : "—"} sub={g ? `${num(g.rating, 1)}★ · competitor median ${num(g.median_competitor_count)}` : "not measured"} color="var(--c4)" />
      </div>
      <NarrativeCard o={o} color="var(--c1)" />
      {card.length > 0 && (
        <Section title="Trust and entity scorecard against competitors" description="Each signal is 0–100 where it could be measured. The score is the mean of the measured signals only — competitors rest on fewer signals, so compare signal by signal." icon={Trophy} color="var(--c1)">
          <Scroll><Table>
            <THead><TR><TH>Entity</TH><TH className="text-right">Score</TH><TH className="text-right">Measured</TH>{SIG.map(([key, l]) => <TH key={key}>{l}</TH>)}</TR></THead>
            <TBody>{card.map((c) => { const sg = rec(c.signals); return <TR key={s(c.entity)} className={cn(c.is_brand === true && "bg-primary/5")}><TD className={cn("font-medium", c.is_brand === true && "font-bold")}>{s(c.entity)}</TD><TD className="text-right font-display text-base font-bold tabular">{num(c.score, 0)}</TD><TD className="text-right text-xs tabular text-muted-foreground">{num(c.signals_measured)} / {num(c.signals_total)}</TD>{SIG.map(([key, , col]) => <TD key={key}><Meter value={sg[key]} color={col} /></TD>)}</TR>; })}</TBody>
          </Table></Scroll>
        </Section>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Trust signals on the site" description="Read from the crawl: URLs, titles, headings, markup and page text." icon={ShieldCheck} color="var(--c5)">
          {signals.length ? (
            <ul className="space-y-2.5">{signals.map((x) => <li key={s(x.signal)} className="flex gap-2.5 text-[13px]"><Icon status={x.status} /><span className="min-w-0"><b>{s(x.signal)}</b> <Badge variant={x.status === "pass" ? "success" : x.status === "fail" ? "danger" : "warning"}>{x.status === "pass" ? "In place" : x.status === "fail" ? "Missing" : "Partial"}</Badge><span className="block text-muted-foreground">{s(x.note)}</span>{strs(x.urls).slice(0, 2).map((u) => <span key={u} className="block truncate text-xs text-primary">{u}</span>)}</span></li>)}</ul>
          ) : <Empty>Not measured — the site crawl has not run. Nothing here is assumed; the plan lists these as checks for a person.</Empty>}
        </Section>
        <Section title="Entity consistency" description="Name, logo, profiles and sameAs links that let engines recognise the brand as one entity." icon={Fingerprint} color="var(--c3)">
          {entity.length ? (
            <ul className="space-y-2.5">{entity.map((x) => <li key={s(x.check)} className="flex gap-2.5 text-[13px]"><Icon status={x.status} /><span className="min-w-0"><b>{s(x.check)}</b> <StatusBadge status={x.status} /><span className="block text-muted-foreground">{s(x.note)}</span>{strs(x.profiles).length > 0 && <span className="mt-1 flex flex-wrap gap-1">{strs(x.profiles).map((u) => <span key={u} className="max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 text-[11px]">{u.replace(/^https?:\/\/(www\.)?/, "")}</span>)}</span>}</span></li>)}</ul>
          ) : <Empty>Not measured — the site crawl has not run.</Empty>}
        </Section>
      </div>
      <Section title="The brand results page" description="What a searcher sees for the brand name: who holds the first page, and anything negative." icon={ScanSearch} color="var(--c2)"
        right={kws.length > 1 ? <div className="flex flex-wrap gap-1">{kws.map((x, i) => <button key={s(x.keyword)} onClick={() => setK(i)} className={cn("rounded-lg px-2 py-1 text-xs font-semibold", i === k ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{s(x.keyword)}</button>)}</div> : undefined}>
        {cur ? (
          <>
            <div className="mb-3 flex flex-wrap gap-2 text-xs">
              <Badge variant={cur.owns_position_1 === true ? "success" : "danger"}>{cur.owns_position_1 === true ? "Brand holds position 1" : "Position 1 is not the brand's site"}</Badge>
              <Badge variant="outline">{num(cur.own_top10)} own · {num(cur.competitors_top10)} competitor result(s) in the top 10</Badge>
              <Badge variant={cur.knowledge_panel === true ? "success" : cur.knowledge_panel === false ? "warning" : "muted"}>Knowledge panel {cur.knowledge_panel === true ? "shown" : cur.knowledge_panel === false ? "not shown" : "not checked"}</Badge>
              <Badge variant={arr(cur.negative_results).length ? "danger" : "success"}>{arr(cur.negative_results).length} negative result(s)</Badge>
            </div>
            <ol className="space-y-1.5">{arr(cur.results).map((r, i) => <li key={i} className={cn("flex items-center gap-3 rounded-xl border px-3 py-2 text-[13px]", r.negative === true && "border-rose-400 bg-rose-500/8")}><span className="w-5 shrink-0 text-center font-bold tabular text-muted-foreground">{num(r.rank)}</span><span className="min-w-0 flex-1"><span className="block truncate font-medium">{s(r.title) || s(r.domain)}</span><span className="block truncate text-xs text-muted-foreground">{s(r.domain)}</span></span>{r.negative === true && <MessageSquareWarning className="size-4 shrink-0 text-rose-500" />}<Badge variant={KIND[s(r.kind)] ?? "muted"}>{s(r.kind)}</Badge></li>)}</ol>
          </>
        ) : <Empty>Not measured — no results page is stored for the brand name.</Empty>}
      </Section>
      <Section title="Reviews against competitors" description="Rating and number of reviews by platform." icon={Star} color="var(--c4)">
        {reviews.length ? reviews.map((r) => {
          const all = [{ entity: "The brand", rating: r.rating, count: r.count, brand: true }, ...arr(r.vs_competitors).map((c) => ({ entity: s(c.entity), rating: c.rating, count: c.count, brand: false }))].sort((a, b) => (n(b.count) ?? 0) - (n(a.count) ?? 0));
          const max = Math.max(1, ...all.map((x) => n(x.count) ?? 0));
          return (
            <div key={s(r.platform)}>
              <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground"><BadgeCheck className="size-4" />{s(r.platform)}{n(r.locations) != null && ` · ${num(r.locations)} brand location(s)`}</p>
              <ul className="space-y-1.5">{all.map((x) => <li key={x.entity} className="relative overflow-hidden rounded-lg"><div className="absolute inset-y-0 left-0 rounded-lg opacity-15" style={{ width: `${((n(x.count) ?? 0) / max) * 100}%`, background: x.brand ? "var(--c1)" : "var(--c4)" }} /><div className="relative flex items-center gap-3 px-2.5 py-1.5 text-sm"><span className={cn("min-w-0 flex-1 truncate", x.brand && "font-bold")}>{x.entity}</span><span className="flex items-center gap-1 tabular"><Star className="size-3.5 fill-amber-400 text-amber-400" />{num(x.rating, 1)}</span><span className="w-20 text-right font-semibold tabular">{num(x.count)} reviews</span></div></li>)}</ul>
            </div>
          );
        }) : <Empty>Not measured — no review data is stored (the Location SEO agent reads Google Maps ratings and review counts).</Empty>}
        {strs(o.not_measured).length > 0 && <p className="mt-3 text-xs text-muted-foreground"><b className="text-foreground">Not read:</b> {strs(o.not_measured).join(" · ")}.</p>}
      </Section>
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
