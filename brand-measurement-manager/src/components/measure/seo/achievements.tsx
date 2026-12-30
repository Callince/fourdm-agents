"use client";
import * as React from "react";
import { Bot, Eye, Flag, Link2, MousePointerClick, Search, Target, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Segmented } from "@/components/measure/perf/ui";
import type { SeoAchievements } from "./types";
import { KeywordStatusSection, NarrativesSection, ScoresSection } from "./depth";
import { ACCENT, Change, EstBadge, NotMeasured, Section, SigLine, Stat, Tile, cash, day, int, pathOf, pos, rate, span } from "./ui";
import { ink } from "@/lib/utils";
import type { MeasureState } from "@/lib/period";

type Metric = "clicks" | "impressions";
type Split = "all" | "non_brand" | "brand";

/** The hero strip and the results that follow: visibility, pages that won, the business outcome. */
export function AchievementsTab({ a, m, onOpenAi }: { a: SeoAchievements; m: MeasureState; onOpenAi?: () => void }) {
  const V = a.visibility, R = a.rankings, TV = a.traffic_value, AU = a.authority, mv = TV.media_value;
  const hasC = !!a.compare, hasB = !!a.baseline;
  const t = { hasCompare: hasC, hasBaseline: hasB };
  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-display text-lg font-bold">What organic search achieved, {span(a.period)}</h2>
        <p className="text-sm text-muted-foreground">
          {hasC ? <>Compared with {span(a.compare)}</> : <>No comparison period is selected</>}
          {hasB ? <> and with the pre-campaign baseline, {span(a.baseline)}.</> : <>. The brief has no start date, so there is no pre-campaign baseline.</>}
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-3">
        <Tile {...t} opens={{ m, k: "seo.nb_clicks" }} label="Non-brand clicks" value={V.non_brand?.clicks.vs_compare.now == null ? null : int(V.non_brand.clicks.vs_compare.now, true)} missing="Search Console has no rows for this period." two={V.non_brand?.clicks} icon={MousePointerClick} color="var(--c1)"
          sub={V.available ? <>People who did not search for the brand and still arrived.</> : <>Search Console has no rows for this period.</>} />
        <Tile {...t} opens={{ m, k: "seo.impr" }} label="Impressions" value={V.totals?.impressions.vs_compare.now == null ? null : int(V.totals.impressions.vs_compare.now, true)} missing="Search Console has no rows for this period." two={V.totals?.impressions} icon={Eye} color="var(--c2)"
          sub={V.source === "query_rows" ? <>{V.source_label}</> : undefined} />
        <Tile {...t} hasBaseline={false} opens={{ m, k: "seo.page1" }} label={R.implicit ? "Top queries on page one" : "Keywords on page one"} value={R.available && R.page_one.now != null ? int(R.page_one.now) : null} missing="No position reading in this period." cmp={R.available ? R.page_one : null} icon={Search} color="var(--c3)"
          sub={R.available ? <>{int(R.page_one.before)} at the start of the period, of {int(R.tracked)} {R.implicit ? "queries read" : "tracked"}.</> : <>No position reading in this period.</>} />
        <Tile {...t} opens={{ m, k: "seo.org_key" }} label="Organic key events" value={TV.organic?.key_events.vs_compare.now == null ? null : int(TV.organic.key_events.vs_compare.now, true)} missing="GA4 has no rows for this period." two={TV.organic?.key_events} icon={Target} color="var(--c4)"
          sub={TV.organic ? <>{int(TV.organic.leads.vs_compare.now)} of them leads.</> : <>GA4 has no rows for this period.</>} />
        <Tile {...t} hasBaseline={false} opens={{ m, k: "seo.media" }} label="Equivalent media value" value={mv.value == null ? null : cash(mv.value, mv.currency)} missing={mv.gap ?? undefined} cmp={mv.value == null ? undefined : { now: mv.value, before: mv.before, change: mv.change }} icon={Wallet} color="var(--c5)"
          basis="estimated" note={mv.note ?? mv.gap ?? undefined} range={mv.value != null ? `range ${cash(mv.low, mv.currency)} – ${cash(mv.high, mv.currency)}` : undefined}
          sub={mv.value == null ? <>{mv.gap ?? "Not available."}</> : undefined} />
        <Tile {...t} hasBaseline={false} opens={{ m, k: "seo.ref_domains" }} label="Referring domains gained" value={AU.available && AU.net != null ? `${AU.net > 0 ? "+" : ""}${int(AU.net)}` : null} missing={AU.gaps[0] ?? "No authority snapshots are stored."} cmp={AU.available ? AU.net_delta : undefined} icon={Link2} color="var(--c6)"
          basis={AU.available ? "estimated" : undefined} note="Counts from a third-party link index, between the snapshot at the start of the period and the one at its end."
          sub={AU.available ? <>{int(AU.ref_domains.before)} → {int(AU.ref_domains.now)} referring domains.</> : <>{AU.gaps[0] ?? "No authority snapshots are stored."}</>} />
      </div>

      <ScoresSection a={a} />
      <NarrativesSection a={a} />
      <KeywordStatusSection a={a} />
      <Trend a={a} />

      <div className="grid gap-4 lg:grid-cols-2">
        <PagesWon a={a} />
        <Outcome a={a} />
      </div>
      <AiStrip a={a} onOpenAi={onOpenAi} />
    </div>
  );
}

function Trend({ a }: { a: SeoAchievements }) {
  const V = a.visibility;
  const [metric, setMetric] = React.useState<Metric>("clicks");
  const [split, setSplit] = React.useState<Split>("all");
  if (!V.available || !V.totals) return <Section title="Visibility trend"><NotMeasured>{V.gaps[0] ?? "Search Console has no rows for this period."}</NotMeasured></Section>;
  const m: Metric = split === "all" ? metric : "clicks";
  const key = split === "all" ? m : `${split}_clicks`;
  const hasCmp = V.series.some((s) => s.cmp_clicks != null);
  const data = V.series.map((s) => {
    const r = s as unknown as Record<string, number | null>;
    return { label: day(s.date, false), now: r[key], ...(hasCmp ? { prev: r[`cmp_${key}`] } : {}) };
  });
  const sig = split === "all" ? V.significance[m] : split === "brand" ? V.significance.brand_clicks : V.significance.non_brand_clicks;
  const block = split === "all" ? V.totals : split === "brand" ? V.brand! : V.non_brand!;
  return (
    <Section title="Visibility trend" description={<>{V.source_label}. {V.source === "site_totals" ? "The grain Google measures at." : ""}</>}
      right={<div className="flex flex-wrap gap-2">
        <Segmented label="Segment" value={split} onChange={setSplit} options={[{ key: "all", label: "All" }, { key: "non_brand", label: "Non-brand" }, { key: "brand", label: "Brand" }]} />
        {split === "all" && <Segmented label="Metric" value={metric} onChange={setMetric} options={[{ key: "clicks", label: "Clicks" }, { key: "impressions", label: "Impressions" }]} />}
      </div>}>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Clicks" value={int(block.clicks.vs_compare.now, true)} sub={<Change d={block.clicks.vs_compare} label="vs comparison" />} />
        <Stat label="Impressions" value={int(block.impressions.vs_compare.now, true)} sub={<Change d={block.impressions.vs_compare} label="vs comparison" />} />
        <Stat label="CTR" value={rate(block.ctr.vs_compare.now, 2)} sub={<Change d={block.ctr.vs_compare} label="vs comparison" />} />
        {split === "all"
          ? <Stat label="Average position" value={pos(V.totals.position.vs_compare.now)} sub={<span>{pos(V.totals.position.vs_compare.before)} in the comparison period</span>} />
          : <Stat label="Share of organic clicks" value={rate((split === "brand" ? V.brand : V.non_brand)?.share_of_clicks)} />}
      </div>
      <Chart spec={{ type: "area", data, x: "label", height: 260, series: [{ key: "now", label: "This period", color: ACCENT }, ...(hasCmp ? [{ key: "prev", label: "Comparison period", color: "var(--c8)" }] : [])] }} />
      <div className="mt-3 space-y-2">
        <SigLine s={sig} what={split === "all" ? (m === "clicks" ? "Clicks" : "Impressions") : split === "brand" ? "Brand clicks" : "Non-brand clicks"} />
        <p className="text-xs text-muted-foreground">
          {split === "brand" ? V.reading?.brand : split === "non_brand" ? V.reading?.non_brand : "Average position is an average over the searches where the site was shown, not a rank for every searcher."}{" "}
          {V.yoy ? <>Against the same dates last year, clicks changed by <Change d={V.yoy.clicks} />.</> : V.seasonality_note}
        </p>
      </div>
      {(V.by_device.length > 0 || V.by_country.length > 1) && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {[["By device", V.by_device] as const, ["By country", V.by_country.slice(0, 5)] as const].filter(([, rows]) => rows.length > 0).map(([title, rows]) => (
            <div key={title}>
              <p className="mb-1 text-xs font-semibold text-muted-foreground">{title} <span className="font-normal">· from query rows, so it undercounts</span></p>
              <ul className="space-y-1 text-sm">{rows.map((r) => (
                <li key={r.key} className="flex items-center justify-between gap-3"><span className="truncate capitalize">{r.key}</span><span className="flex items-center gap-3 tabular"><span>{int(r.clicks.now, true)} clicks</span><Change d={r.clicks} /></span></li>
              ))}</ul>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function PagesWon({ a }: { a: SeoAchievements }) {
  const P = a.pages;
  const gainers = P.gainers.filter((p) => (p.gain ?? 0) > 0).slice(0, 8);
  return (
    <Section title="Pages that won" description={P.reference ? `Clicks gained against the ${P.reference}` : "Clicks per page in the period"}>
      {!P.available ? <NotMeasured>{P.gaps[0] ?? "No page-level rows for this period."}</NotMeasured> : (
        <>
          {gainers.length === 0 ? <NotMeasured>No page gained clicks against the comparison period.</NotMeasured> : (
            <div className="-mx-2 overflow-x-auto"><Table>
              <THead><TR><TH>Page</TH><TH className="text-right">Clicks</TH><TH className="text-right">Gained</TH><TH className="text-right">Change</TH></TR></THead>
              <TBody>{gainers.map((p) => (
                <TR key={p.page}><TD className="max-w-[220px] truncate font-medium" title={p.page}>{pathOf(p.page)}</TD><TD className="text-right tabular">{int(p.clicks.now)}</TD>
                  <TD className="text-right font-semibold tabular text-emerald-600 dark:text-emerald-400">+{int(p.gain)}</TD><TD className="text-right"><Change d={p.clicks} /></TD></TR>
              ))}</TBody>
            </Table></div>
          )}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Stat label="New pages with a first click" value={int(P.new_pages.length)} sub={P.new_pages[0] ? <span className="block truncate" title={P.new_pages[0].page}>{pathOf(P.new_pages[0].page)} · {day(P.new_pages[0].first_click, false)}</span> : <span>none in this period</span>} />
            <Stat label="Pages newly on page one" value={int(P.newly_page_one_total ?? P.newly_page_one.length)} sub={P.newly_page_one[0] ? <span className="block truncate">“{P.newly_page_one[0].query}” at {pos(P.newly_page_one[0].position_now)}</span> : <span>by Search Console average position</span>} />
          </div>
        </>
      )}
    </Section>
  );
}

function Outcome({ a }: { a: SeoAchievements }) {
  const T = a.traffic_value, O = T.organic, S = T.share, mv = T.media_value;
  return (
    <Section title="Business outcome" description="What organic sessions did on the site (GA4)">
      {!O ? <NotMeasured>{T.gaps[0] ?? "GA4 has no rows for this period."}</NotMeasured> : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Stat label="Organic sessions" value={int(O.sessions.vs_compare.now, true)} sub={<Change d={O.sessions.vs_compare} label="vs comparison" />} />
            <Stat label="Key events" value={int(O.key_events.vs_compare.now, true)} sub={<Change d={O.key_events.vs_compare} label="vs comparison" />} />
            {(O.revenue.vs_compare.now ?? 0) > 0
              ? <Stat label="Revenue" value={cash(O.revenue.vs_compare.now, a.currency)} sub={<Change d={O.revenue.vs_compare} label="vs comparison" />} />
              : <Stat label="Leads" value={int(O.leads.vs_compare.now, true)} sub={<Change d={O.leads.vs_compare} label="vs comparison" />} />}
            <Stat label="Engaged-session rate" value={rate(O.engaged_rate.vs_compare.now)} />
            <Stat label="Organic share of sessions" value={rate(S?.sessions.vs_compare.now)} sub={S ? <span>{rate(S.sessions.vs_compare.before)} in the comparison period</span> : undefined} />
            <Stat label="Organic share of key events" value={rate(S?.key_events.vs_compare.now)} sub={S ? <span>{rate(S.key_events.vs_compare.before)} in the comparison period</span> : undefined} />
          </div>
          <div className="mt-3"><SigLine s={T.significance.key_events} what="Key events" /></div>
        </>
      )}
      <div className="mt-4 rounded-xl border p-3">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">Equivalent media value <EstBadge basis="estimated" note={mv.range_note} />
          <span className="ink font-display text-lg tabular" style={ink(ACCENT)}>{cash(mv.value, mv.currency, false)}</span>
          {mv.value != null && <span className="text-xs font-normal text-muted-foreground tabular">range {cash(mv.low, mv.currency, false)} – {cash(mv.high, mv.currency, false)}</span>}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{mv.value != null ? mv.note : mv.gap}</p>
        {mv.top.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs">{mv.top.slice(0, 4).map((q) => (
            <li key={q.query} className="flex items-center justify-between gap-3"><span className="truncate" title={`“${q.query}” · ${int(q.clicks)} clicks`}>“{q.query}” <span className="text-muted-foreground">· {int(q.clicks)} clicks at {cash(q.cpc, mv.currency, false)} ({q.match === "exact" ? "its own CPC" : q.match === "nearest" ? `CPC of “${q.matched_term}”` : "an average CPC"})</span></span><span className="shrink-0 font-semibold tabular">{cash(q.value, mv.currency)}</span></li>
          ))}</ul>
        )}
      </div>
    </Section>
  );
}

function AiStrip({ a, onOpenAi }: { a: SeoAchievements; onOpenAi?: () => void }) {
  const AI = a.ai, M = a.milestones;
  const top = [...M.items].sort((x, y) => y.weight - x.weight || x.date.localeCompare(y.date)).slice(0, 4).sort((x, y) => x.date.localeCompare(y.date));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title={<span className="flex items-center gap-2"><Bot className="size-4" /> Presence in AI answers</span>} description="How often the engines mention the brand or cite its site when asked the buyer questions">
        {!AI.available || !AI.overall ? <NotMeasured>{AI.gaps[0] ?? "Not measured yet."}</NotMeasured> : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Answers that mention the brand" value={rate(AI.overall.mention_rate, 0)} sub={<span>{int(AI.overall.mentions)} of {int(AI.overall.n)} answers</span>} />
              <Stat label="Answers that cite the site" value={rate(AI.overall.citation_rate, 0)} sub={<span>{int(AI.overall.cited)} of {int(AI.overall.n)} answers</span>} />
            </div>
            <ul className="mt-3 space-y-1.5 text-sm">{AI.engines.map((e) => (
              <li key={e.engine} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5"><span className="font-medium">{e.label}</span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular"><span>mentioned in {rate(e.mention_rate, 0)}</span><span>cited in {rate(e.citation_rate, 0)}</span><span>n = {e.n}</span><Badge variant={e.verdict === "up" ? "success" : "muted"}>{e.verdict}</Badge></span></li>
            ))}</ul>
            <p className="mt-2 text-xs text-muted-foreground">Rates from {AI.runs.length} {AI.runs.length === 1 ? "run" : "runs"} ({AI.runs.map((r) => day(r, false)).join(", ")}). Small samples: read them as indicative.{AI.sov?.brand_sov != null && <> Share of voice against the named competitors: {rate(AI.sov.brand_sov, 0)}{AI.sov.leader ? ` (leader: ${AI.sov.leader})` : ""}.</>}</p>
            {onOpenAi && <button type="button" onClick={onOpenAi} className="mt-2 text-xs font-semibold underline underline-offset-2">Open the full AI answers report</button>}
          </>
        )}
      </Section>
      <Section title={<span className="flex items-center gap-2"><Flag className="size-4" /> Milestones</span>} description="Firsts, records and thresholds the data shows">
        {top.length === 0 ? <NotMeasured>{M.gaps[0] ?? "No milestone fell inside this period."}</NotMeasured> : (
          <ol className="space-y-2.5">{top.map((x) => (
            <li key={x.date + x.title} className="flex gap-3"><span className="mt-0.5 w-14 shrink-0 text-xs font-semibold tabular text-muted-foreground">{day(x.date, false)}</span>
              <span className="min-w-0"><span className="block text-sm font-medium">{x.title}</span><span className="block text-xs text-muted-foreground">{x.detail}</span></span></li>
          ))}</ol>
        )}
        {M.items.length > top.length && <p className="mt-3 text-xs text-muted-foreground">{M.items.length - top.length} more on the Work &amp; milestones tab.</p>}
      </Section>
    </div>
  );
}
