"use client";
import * as React from "react";
import { Building2, CalendarDays, Crown, Globe2, Layers, Lightbulb, MousePointerClick, Search, ShoppingBag, Sparkles, Target, TrendingUp, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { compact, fmt, fmtInt, pct } from "@/lib/utils";
import { BasisBadge, Gaps, Kpi, Num, NumH, PointList, Scroll, Section, arr, isRec, n, rec, s, strs, type Rec } from "./past";

const KIND: Record<string, { label: string; variant: "info" | "warning" | "brand" | "muted" }> = {
  competitor: { label: "Competitor", variant: "info" }, publisher: { label: "Publisher / aggregator", variant: "warning" }, marketplace: { label: "Marketplace", variant: "brand" },
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Brand and category intelligence: the brand, its category, the organic leaders and the size of the universe. */
export default function View({ output }: { output: Rec; campaignId: string }) {
  const o = rec(output);
  const u = rec(o.universe), cat = rec(o.category), site = rec(o.site), head = rec(o.headroom), brand = rec(o.brand);
  const leaders = arr(o.leaders), subcats = arr(cat.subcategories), types = arr(cat.search_types), season = arr(cat.seasonality), products = arr(o.products);
  const has = n(u.available_clicks) != null;
  const floor = isRec(u.gsc_floor) ? u.gsc_floor : null;
  const shareBars = [
    ...(n(u.brand_share) != null ? [{ label: "This brand", value: (n(u.brand_share) ?? 0) * 100, sub: "today" }] : []),
    ...(n(u.median_share) != null ? [{ label: "Category median", value: (n(u.median_share) ?? 0) * 100, sub: "of the leading domains" }] : []),
    ...(n(u.leader_share) != null ? [{ label: s(u.leader) || "Leader", value: (n(u.leader_share) ?? 0) * 100, sub: "leader" }] : []),
  ];
  const facts: [string, unknown][] = [["What it sells", brand.what_it_sells], ["To whom", brand.to_whom], ["Where", brand.where], ["Price position", brand.price_position], ["How it describes itself", brand.self_description]];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={n(site.pages_crawled) ? "success" : "danger"}>Site: {n(site.pages_crawled) ? `${fmtInt(n(site.pages_crawled))} pages read (${s(site.method)})` : "not read"}</Badge>
        <Badge variant={has ? "info" : "danger"}>Keyword set: {has ? s(u.source) : "not available"}</Badge>
        {has && <BasisBadge basis="estimated" />}
        {o.is_demo_data ? <Badge variant="info">Synthetic demo world</Badge> : null}
        <Badge variant={o.narrative_mode === "llm" ? "brand" : "muted"}>{o.narrative_mode === "llm" ? "Model reading" : "Computed reading"}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Search} label="Monthly searches" value={has ? compact(n(u.monthly_volume)) : "—"} sub={has ? `${fmtInt(n(u.keywords))} category keywords · estimate` : "No keyword-volume source"} color="var(--c1)" />
        <Kpi icon={MousePointerClick} label="Clicks available" value={has ? compact(n(u.available_clicks)) : "—"} sub={has ? `${pct(n(u.top10_capture), 0)} of searches click an organic top-10 result` : floor ? `Search Console floor: ${fmtInt(n(floor.monthly_clicks))} clicks a month` : "Not available"} color="var(--c2)" />
        <Kpi icon={Target} label="Brand share today" value={pct(n(u.brand_share), 2)} sub={n(u.brand_clicks) != null ? `≈ ${fmtInt(n(u.brand_clicks))} clicks a month (estimate)` : "Not available"} color="var(--c5)" />
        <Kpi icon={Crown} label="Leader" value={<span className="text-lg">{s(u.leader) || "—"}</span>} sub={n(u.leader_share) != null ? `${pct(n(u.leader_share))} of available clicks · median ${pct(n(u.median_share))}` : "Not available"} color="var(--c4)" />
      </div>

      {s(o.summary) && <Section title="Brand and category in one read" icon={Sparkles} color="var(--m-builder)"><p className="text-sm leading-relaxed">{s(o.summary)}</p></Section>}

      <div className="grid gap-5 lg:grid-cols-5">
        <Section className="lg:col-span-3" title="The brand" icon={Building2} color="var(--c3)" description={n(site.pages_crawled) ? `From ${fmtInt(n(site.pages_crawled))} pages of the brand site and the brief.` : "The site was not read — this rests on the brief."}>
          <dl className="space-y-2.5 text-sm">
            {facts.map(([k, v]) => <div key={k} className="grid gap-1 sm:grid-cols-[9.5rem_1fr]"><dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{k}</dt><dd className="min-w-0 break-words leading-relaxed">{s(v) || "not available"}</dd></div>)}
          </dl>
          {strs(o.audiences).length > 0 && <div className="mt-4"><p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Users className="size-4" style={{ color: "var(--c3)" }} />Audiences for organic search</p><PointList items={strs(o.audiences)} color="var(--c3)" empty="" /></div>}
        </Section>
        <Section className="lg:col-span-2" title="Site and products" icon={ShoppingBag} color="var(--c6)">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-muted/60 p-2"><p className="text-muted-foreground">Platform detected</p><p className="font-semibold">{s(site.cms_detected) || "not identified"}</p></div>
            <div className="rounded-lg bg-muted/60 p-2"><p className="text-muted-foreground">Platform in brief</p><p className="truncate font-semibold" title={s(site.cms_in_brief)}>{s(site.cms_in_brief) || "not stated"}</p></div>
            <div className="col-span-2 rounded-lg bg-muted/60 p-2"><p className="text-muted-foreground">Schema types found</p><p className="font-semibold">{strs(site.schema_types).join(", ") || "none found"}</p></div>
          </div>
          {products.length ? <div className="mt-3 space-y-1.5">{products.slice(0, 6).map((p, i) => <div key={i} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"><span className="min-w-0 truncate font-medium">{s(p.name)}</span><span className="shrink-0 tabular text-muted-foreground">{n(p.price) != null ? `${s(p.currency)} ${fmtInt(n(p.price))}` : "price not shown"}</span></div>)}</div> : <p className="mt-3 text-sm text-muted-foreground">No product was identified on the pages read.</p>}
        </Section>
      </div>

      {!has ? (
        <EmptyState icon={Globe2} title="The organic universe could not be sized" body={floor ? `No keyword-volume source was available. From Search Console alone: ${fmtInt(n(floor.queries))} non-brand queries bring about ${fmtInt(n(floor.monthly_clicks))} clicks a month — a floor on demand, not its size.` : "No keyword-volume source (DataForSEO / Ahrefs) and no Search Console data were available. Nothing is estimated in their place."} />
      ) : (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <Section title="Share of available clicks" icon={Target} color="var(--c5)" description={s(u.curve_basis) ? `CTR curve: ${s(u.curve_basis)}.` : undefined} right={<BasisBadge basis={u.basis} />}>
              <BarList items={shareBars} unit="%" color="var(--c5)" />
              <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl border p-3"><p className="text-muted-foreground">Headroom at the median share</p><p className="mt-1 font-display text-xl font-bold tabular">{n(head.to_median_clicks) != null ? `+${compact(n(head.to_median_clicks))}` : "—"}</p><p className="text-muted-foreground">clicks a month</p></div>
                <div className="rounded-xl border p-3"><p className="text-muted-foreground">Headroom at the leader&apos;s share</p><p className="mt-1 font-display text-xl font-bold tabular">{n(head.to_leader_clicks) != null ? `+${compact(n(head.to_leader_clicks))}` : "—"}</p><p className="text-muted-foreground">clicks a month</p></div>
              </div>
              {isRec(u.brand_clicks_observed) && <p className="mt-3 text-xs text-muted-foreground">Search Console shows {fmtInt(n(u.brand_clicks_observed.monthly_clicks))} clicks a month on {fmtInt(n(u.brand_clicks_observed.keywords_matched))} of these keywords (observed) — shown beside the estimate, not blended with it.</p>}
            </Section>
            <Section title="Seasonality of demand" icon={CalendarDays} color="var(--c4)" description={s(cat.seasonality_basis) ? `Basis: ${s(cat.seasonality_basis)}. 1.00 = an average month.` : "No seasonal index is available."}>
              {season.length ? <Chart spec={{ type: "bar", data: season.map((m) => ({ month: MONTHS[Number(s(m.month)) - 1] ?? s(m.month), index: n(m.index) ?? 0 })), x: "month", series: [{ key: "index", label: "Demand index", color: "var(--c4)" }], height: 230 }} /> : <p className="text-sm text-muted-foreground">Not available.</p>}
            </Section>
          </div>

          <Section title="Who leads the category in organic search" icon={Crown} color="var(--c4)" description="Publishers, aggregators and marketplaces are included — not only business competitors. Shares are estimates.">
            {leaders.length ? (
              <div className="grid gap-3 md:grid-cols-2">
                {leaders.map((l, i) => {
                  const k = KIND[s(l.kind)] ?? { label: s(l.kind), variant: "muted" as const };
                  return (
                    <div key={i} className="rounded-xl border p-3.5" style={{ borderLeft: `3px solid var(--c${(i % 8) + 1})` }}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0"><p className="truncate font-semibold">{s(l.name)}</p><p className="truncate font-mono text-[11px] text-muted-foreground">{s(l.domain)}</p></div>
                        <div className="shrink-0 text-right"><p className="font-display text-lg font-bold tabular leading-none">{pct(n(l.share))}</p><p className="text-[10px] text-muted-foreground">of available clicks</p></div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5"><Badge variant={k.variant}>{k.label}</Badge>{l.listed ? <Badge variant="outline">Listed in the brief</Badge> : <Badge variant="outline">Discovered</Badge>}<Badge variant="muted">Top 3: {fmtInt(n(l.top3))}</Badge><Badge variant="muted">Top 10: {fmtInt(n(l.top10))}</Badge></div>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">{strs(l.what_works).slice(0, 5).map((w, j) => <li key={j}>{w}</li>)}</ul>
                    </div>
                  );
                })}
              </div>
            ) : <p className="text-sm text-muted-foreground">The keyword source returned no rankings by domain, so leaders cannot be ranked.</p>}
          </Section>

          <div className="grid gap-5 lg:grid-cols-5">
            <Section className="lg:col-span-3" title="Sub-categories of demand" icon={Layers} color="var(--c6)" description="Where the category's searches sit, the brand's share and who leads each.">
              <Scroll>
                <Table>
                  <THead><TR><TH>Sub-category</TH><NumH>Searches / month</NumH><NumH>Share of demand</NumH><NumH>Brand share</NumH><TH>Leader</TH><NumH>Leader share</NumH></TR></THead>
                  <TBody>{subcats.map((c, i) => <TR key={i}><TD className="max-w-[14rem] truncate font-medium" title={s(c.cluster)}>{s(c.cluster)}<span className="ml-1 text-[11px] font-normal text-muted-foreground">· {fmtInt(n(c.keywords))} kw</span></TD><Num>{fmtInt(n(c.monthly_volume))}</Num><Num>{pct(n(c.share_of_universe), 0)}</Num><Num>{pct(n(c.brand_share), 2)}</Num><TD className="max-w-[9rem] truncate font-mono text-[11px]">{s(c.leader) || "—"}</TD><Num>{pct(n(c.leader_share))}</Num></TR>)}</TBody>
                </Table>
              </Scroll>
            </Section>
            <Section className="lg:col-span-2" title="How people search" icon={Search} color="var(--c1)" description="Share of category demand by type of search.">
              {types.length ? <BarList items={types.map((t) => ({ label: s(t.type), value: (n(t.share) ?? 0) * 100, sub: strs(t.examples).slice(0, 1).join("") }))} unit="%" color="var(--c1)" /> : <p className="text-sm text-muted-foreground">Not available.</p>}
            </Section>
          </div>
        </>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Category dynamics" icon={TrendingUp} color="var(--c2)"><PointList items={strs(cat.dynamics)} color="var(--c2)" empty="No category keyword set is available, so dynamics cannot be described." /></Section>
        <Section title="What works on the organic front" icon={Lightbulb} color="var(--c5)"><PointList items={strs(o.what_works)} color="var(--c5)" empty="Not available without the category leaders." /></Section>
      </div>

      {has && s(u.method) && <p className="rounded-xl border border-dashed p-3 text-xs leading-relaxed text-muted-foreground"><span className="font-semibold text-foreground">How the universe is computed. </span>{s(u.method)} Figures: {fmt(n(u.keywords))} keywords.</p>}
      <Gaps output={o} />
    </div>
  );
}
