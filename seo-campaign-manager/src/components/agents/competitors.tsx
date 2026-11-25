"use client";
import * as React from "react";
import { Crosshair, Crown, Flag, GitCompareArrows, Grid3x3, LineChart, PieChart, Rocket, Swords, Table2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart, Heatmap, PALETTE } from "@/components/ui/charts";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { compact, fmtInt } from "@/lib/utils";
import { Basis, Gaps, Kpi, Note, Section, arr, n, pathOf, rec, s, share, strs, type Rec } from "@/app/(app)/keywords/kit";

/** Agent 4 — competitive intelligence: share of voice, cluster ownership, overlap, gaps, what worked. */
export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const sov = rec(output.sov), gap = rec(output.keyword_gap), charts = rec(output.charts), names = rec(output.names);
  const overall = arr(sov.overall), ownership = arr(output.cluster_ownership), trend = arr(sov.trend), competitors = arr(output.competitors);
  const missing = arr(gap.missing), weak = arr(gap.weak), unique = arr(gap.unique), counts = rec(gap.counts);
  const worked = arr(output.what_worked), finalTable = arr(output.final_table), byLoc = arr(sov.by_location), overlap = arr(charts.overlap), heat = rec(charts.heatmap);
  const nm = (d: unknown) => s(names[s(d)]) || s(d);
  const brand = overall.find((o) => o.is_brand === true);
  const brandDomain = s(brand?.domain);

  if (!overall.length) {
    return (
      <div className="space-y-4">
        <EmptyState icon={Swords} title="Share of voice could not be computed" body="No ranked-keyword data for the brand and its competitors is stored. This needs a DataForSEO or Ahrefs key on the Connect page — Search Console only shows the brand's own queries. Nothing is estimated in its place." />
        {competitors.length > 0 && (
          <Section title="Competitors in the brief" icon={Users}>
            <div className="flex flex-wrap gap-2">{competitors.map((c) => <Badge key={s(c.domain) || s(c.name)} variant="outline">{s(c.name)}{s(c.domain) ? ` · ${s(c.domain)}` : ""} — not measured</Badge>)}</div>
          </Section>
        )}
        <Gaps coverage={output.coverage} />
      </div>
    );
  }
  const rank = brand ? overall.indexOf(brand) + 1 : null;
  const led = ownership.filter((o) => s(o.owner) === brandDomain).length, open = ownership.filter((o) => o.open === true).length;
  const trendSeries = [...(brand ? [brand] : []), ...overall.filter((o) => o.is_brand !== true).slice(0, 4)].map((o, i) => ({ key: s(o.domain), label: nm(o.domain), color: PALETTE[i % PALETTE.length] }));
  const brandBv = arr(rec(sov.brand_vs_nonbrand).brand).find((x) => x.is_brand === true), nonBv = arr(rec(sov.brand_vs_nonbrand).non_brand).find((x) => x.is_brand === true);

  return (
    <div className="space-y-5">
      <Note>
        {s(output.estimate_note) || "Competitor figures are third-party estimates."} Shares are among the brand and the competitors named in the brief only — no other site is counted or analysed. Share of voice = Σ (search volume × click-through rate of the position held) per domain ÷ the total over {fmtInt(n(sov.universe_keywords))} keywords.
        {" "}Click-through curve: <Basis basis={s(sov.ctr_basis)} /> {s(sov.ctr_note)}
      </Note>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={PieChart} color="var(--c1)" label="Brand share of voice" value={share(brand?.sov)} sub={rank ? `rank ${rank} of ${overall.length} domains · estimate` : "estimate"} />
        <Kpi icon={Crown} color="var(--c4)" label="Leader" value={<span className="text-xl">{nm(overall[0]?.domain)}</span>} sub={`${share(overall[0]?.sov)} share of voice`} />
        <Kpi icon={Flag} color="var(--c5)" label="Clusters led" value={`${led} of ${ownership.length}`} sub={`${open} with no clear leader`} />
        <Kpi icon={Crosshair} color="var(--c7)" label="Keywords missing" value={fmtInt(n(counts.missing) ?? missing.length)} sub={`${fmtInt(n(counts.weak) ?? weak.length)} weak · ${fmtInt(n(counts.unique) ?? unique.length)} unique to the brand`} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Share of voice" icon={PieChart} description="Share of estimated organic clicks across the category keyword universe.">
          <Chart spec={{ type: "hbar", data: overall.map((o) => ({ label: nm(o.domain).slice(0, 18), sov: (n(o.sov) ?? 0) * 100 })), x: "label", series: [{ key: "sov", label: "Share of voice" }], unit: "%", height: Math.max(180, overall.length * 34) }} />
          <p className="mt-3 text-[13px] text-muted-foreground">Brand keywords: the brand holds <b className="tabular text-foreground">{share(brandBv?.sov)}</b>. Non-brand keywords: <b className="tabular text-foreground">{share(nonBv?.sov)}</b>.</p>
        </Section>
        <Section title="Trend" icon={LineChart} color="var(--c3)" description={s(sov.trend_basis) === "traffic_history" ? "Share of the tools' estimated organic traffic, by month." : s(sov.trend_basis) === "none" ? "" : "Share of voice by monthly ranking snapshot."}>
          {trend.length >= 2
            ? <Chart spec={{ type: "line", data: trend.map((t) => Object.fromEntries([["month", s(t.month)], ...trendSeries.map((x) => [x.key, (n(t[x.key]) ?? 0) * 100])])), x: "month", series: trendSeries, unit: "%", height: 260 }} />
            : <EmptyState icon={LineChart} title="No trend yet" body="Only one dated ranking snapshot is stored. The trend builds with each run of this agent." />}
        </Section>
      </div>

      <Section title="Cluster ownership" icon={Grid3x3} color="var(--c6)" description="Share of voice (%) of each domain in each cluster. A cluster whose leader holds under 35% is open — nobody leads it.">
        {arr(heat.data).length ? <Heatmap data={arr(heat.data)} rows={strs(heat.rows).slice(0, 16)} cols={strs(heat.cols)} rowKey="row" colKey="col" valueKey="value" /> : null}
        <Table className="mt-4">
          <THead><TR><TH>Cluster</TH><TH className="text-right">Est. searches</TH><TH>Owner</TH><TH className="text-right">Leader&apos;s share</TH><TH className="text-right">Brand share</TH></TR></THead>
          <TBody>
            {ownership.slice(0, 14).map((o) => (
              <TR key={s(o.cluster)}>
                <TD className="font-medium">{s(o.cluster)}</TD><TD className="text-right tabular">{compact(n(o.volume))}</TD>
                <TD>{o.open === true ? <Badge variant="warning">Open — nobody leads</Badge> : s(o.owner) === brandDomain ? <Badge variant="success">{nm(o.owner)}</Badge> : <Badge variant="outline">{nm(o.owner)}</Badge>}</TD>
                <TD className="text-right tabular">{share(o.leader_sov)}</TD><TD className="text-right tabular font-semibold">{share(o.brand_sov)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Keyword overlap" icon={GitCompareArrows} color="var(--c2)" description="Keywords shared with the brand, ranked by the competitor only, and by the brand only.">
          {overlap.length ? <Chart spec={{ type: "stacked", data: overlap.map((o) => ({ ...o, label: s(o.name).slice(0, 14) })), x: "label", height: 260,
            series: [{ key: "shared", label: "Shared", color: "var(--c6)" }, { key: "only_competitor", label: "Competitor only", color: "var(--c7)" }, { key: "only_brand", label: "Brand only", color: "var(--c5)" }] }} /> : <p className="text-sm text-muted-foreground">No overlap data.</p>}
        </Section>
        <Section title="By location" icon={Flag} color="var(--c8)" description="Share of voice on keywords that name a city from the brief.">
          {byLoc.length ? (
            <Table>
              <THead><TR><TH>Location</TH><TH className="text-right">Keywords</TH><TH>Leader</TH><TH className="text-right">Brand share</TH></TR></THead>
              <TBody>{byLoc.map((l) => <TR key={s(l.location)}><TD className="font-medium">{s(l.location)}</TD><TD className="text-right tabular">{fmtInt(n(l.keywords))}</TD><TD>{nm(l.leader)}</TD><TD className="text-right tabular font-semibold">{share(l.brand_sov)}</TD></TR>)}</TBody>
            </Table>
          ) : <p className="text-sm text-muted-foreground">No keyword in the universe names a city from the brief.</p>}
        </Section>
      </div>

      <Section title="Gaps of the brand" icon={Crosshair} color="var(--c7)" description="Missing: a competitor is in the top 20 and the brand does not rank. Weak: the brand ranks at least three places lower. Unique: only the brand ranks.">
        <Tabs defaultValue="missing">
          <TabsList><TabsTrigger value="missing">Missing · {fmtInt(n(counts.missing) ?? missing.length)}</TabsTrigger><TabsTrigger value="weak">Weak · {fmtInt(n(counts.weak) ?? weak.length)}</TabsTrigger><TabsTrigger value="unique">Unique · {fmtInt(n(counts.unique) ?? unique.length)}</TabsTrigger></TabsList>
          <TabsContent value="missing"><GapTable rows={missing} nm={nm} kind="missing" /></TabsContent>
          <TabsContent value="weak"><GapTable rows={weak} nm={nm} kind="weak" /></TabsContent>
          <TabsContent value="unique"><GapTable rows={unique} nm={nm} kind="unique" /></TabsContent>
        </Tabs>
      </Section>

      <Section title="Each competitor" icon={Users} color="var(--c1)" description="Strengths, and gaps — a gap of a competitor is an opening for the brand. Traffic is a third-party estimate.">
        <div className="grid gap-3 md:grid-cols-2">
          {competitors.map((c, i) => (
            <div key={s(c.domain)} className="rounded-2xl border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="size-2.5 rounded-full" style={{ background: PALETTE[(i + 1) % PALETTE.length] }} />
                <p className="font-display font-semibold">{s(c.name)}</p>
                <Badge variant={s(c.kind) === "discovered" ? "info" : "muted"}>{s(c.kind) === "discovered" ? "Discovered — not in the brief" : "Listed"}</Badge>
                <span className="ml-auto text-sm font-bold tabular">{share(c.sov)}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular">{s(c.domain)} · ~{compact(n(c.est_traffic))} est. clicks/mo · {fmtInt(n(c.keywords_top3))} top 3 · {fmtInt(n(c.keywords_top10))} top 10</p>
              {strs(c.clusters_owned).length > 0 && <div className="mt-2 flex flex-wrap gap-1">{strs(c.clusters_owned).slice(0, 5).map((x) => <Badge key={x} variant="outline">owns {x}</Badge>)}</div>}
              <ul className="mt-2 space-y-1 text-[13px]">
                {strs(c.strengths).slice(0, 3).map((x, j) => <li key={`s${j}`} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-500" />{x}</li>)}
                {strs(c.gaps).slice(0, 3).map((x, j) => <li key={`g${j}`} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-rose-500" />{x}</li>)}
              </ul>
              {s(c.opening) && <p className="mt-2 text-[13px] text-muted-foreground">{s(c.opening)}</p>}
            </div>
          ))}
        </div>
      </Section>

      {worked.length > 0 && (
        <Section title="What worked for them" icon={Rocket} color="var(--c5)" description="Competitor pages whose estimated clicks grew most between the earlier snapshot and the latest.">
          <Table>
            <THead><TR><TH>Domain</TH><TH>Page</TH><TH>Type</TH><TH className="text-right">Est. clicks before → now</TH><TH className="min-w-[240px]">Likely reason</TH></TR></THead>
            <TBody>{worked.slice(0, 10).map((w, i) => <TR key={i}><TD className="font-medium">{nm(w.domain)}</TD><TD className="max-w-[220px] truncate text-xs" title={s(w.url)}>{pathOf(s(w.url))}</TD><TD><Badge variant="outline">{s(w.page_type)}</Badge></TD><TD className="whitespace-nowrap text-right tabular">{fmtInt(n(w.est_clicks_before))} → <b>{fmtInt(n(w.est_clicks_now))}</b></TD><TD className="text-[13px]">{s(w.why)}</TD></TR>)}</TBody>
          </Table>
        </Section>
      )}

      {finalTable.length > 0 && (
        <Section title="Final table" icon={Table2} color="var(--c6)" description="Competitor – cluster – keywords owned – share of voice – estimated traffic – strengths – gaps.">
          <Table>
            <THead><TR><TH>Competitor</TH><TH>Cluster</TH><TH className="text-right">Top 3</TH><TH className="text-right">SOV</TH><TH className="text-right">Est. traffic</TH><TH className="min-w-[200px]">Strengths</TH><TH className="min-w-[200px]">Gaps</TH></TR></THead>
            <TBody>{finalTable.slice(0, 20).map((r, i) => <TR key={i}><TD className="font-medium">{s(r.competitor)}</TD><TD>{s(r.cluster)}</TD><TD className="text-right tabular">{fmtInt(n(r.keywords_owned))}</TD><TD className="text-right tabular">{share(r.sov)}</TD><TD className="text-right tabular">{compact(n(r.est_traffic))}</TD><TD className="text-xs text-muted-foreground">{s(r.strengths)}</TD><TD className="text-xs text-muted-foreground">{s(r.gaps)}</TD></TR>)}</TBody>
          </Table>
        </Section>
      )}
      <Gaps coverage={output.coverage} />
    </div>
  );
}

function GapTable({ rows, nm, kind }: { rows: Rec[]; nm: (d: unknown) => string; kind: "missing" | "weak" | "unique" }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">None.</p>;
  return (
    <Table>
      <THead><TR><TH>Keyword</TH><TH>Cluster</TH><TH className="text-right">Est. searches</TH>{kind !== "missing" && <TH className="text-right">Brand</TH>}{kind !== "unique" && <><TH>Best competitor</TH><TH className="text-right">Position</TH></>}{kind === "weak" && <TH className="text-right">Est. clicks gap</TH>}</TR></THead>
      <TBody>
        {rows.slice(0, 15).map((r) => (
          <TR key={s(r.keyword)}>
            <TD className="font-medium">{s(r.keyword)}</TD><TD className="text-xs text-muted-foreground">{s(r.cluster)}</TD><TD className="text-right tabular">{compact(n(r.volume))}</TD>
            {kind === "weak" && <TD className="text-right tabular">{n(r.brand_position) ?? "—"}</TD>}{kind === "unique" && <TD className="text-right tabular">{n(r.position) ?? "—"}</TD>}
            {kind !== "unique" && <><TD>{nm(r.best_competitor)}</TD><TD className="text-right tabular">{n(r.position) ?? "—"}</TD></>}
            {kind === "weak" && <TD className="text-right tabular font-semibold">{fmtInt(n(r.est_clicks_gap))}</TD>}
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
